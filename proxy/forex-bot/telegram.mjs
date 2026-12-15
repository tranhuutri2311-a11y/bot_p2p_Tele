import { formatSignalMessage } from './strategy.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class TelegramNotifier {
  constructor({ botToken, chatId, priceDecimals = 2, fetchImpl = fetch, retryDelaysMs = [1000, 2000] }) {
    this.botToken = botToken;
    this.chatId = chatId;
    this.priceDecimals = priceDecimals;
    this.fetchImpl = fetchImpl;
    this.retryDelaysMs = retryDelaysMs;
    this.tradeMessageIds = new Map();
  }

  _key(event) {
    return `${event.timeframeLabel || ''}:${event.tradeId}`;
  }

  async _postMessage(payload) {
    let lastErr;
    for (let attempt = 0; attempt <= this.retryDelaysMs.length; attempt++) {
      try {
        const res = await this.fetchImpl(`https://api.telegram.org/bot${this.botToken}/sendMessage`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(10000),
        });
        const data = await res.json();
        if (res.ok && data.ok) return data.result;
        lastErr = new Error(`Telegram API error: ${JSON.stringify(data)}`);
        if (res.status >= 400 && res.status < 500 && res.status !== 429) throw lastErr;
      } catch (err) {
        lastErr = err;
      }
      if (attempt < this.retryDelaysMs.length) {
        await sleep(this.retryDelaysMs[attempt]);
      }
    }
    throw lastErr;
  }

  async sendEvent(event) {
    const key = this._key(event);

    if (event.type !== 'ENTRY' && !this.tradeMessageIds.has(key) && event.entrySnapshot) {
      const entryText = formatSignalMessage({ ...event.entrySnapshot, showEntryTime: true }, this.priceDecimals);
      const entryRes = await this._postMessage({ chat_id: this.chatId, text: entryText });
      this.tradeMessageIds.set(key, entryRes.message_id);
    }

    const text = formatSignalMessage(event, this.priceDecimals);
    const payload = {
      chat_id: this.chatId,
      text,
    };

    if (event.type !== 'ENTRY') {
      const replyId = this.tradeMessageIds.get(key);
      if (replyId) payload.reply_to_message_id = replyId;
    }

    const result = await this._postMessage(payload);

    if (event.type === 'ENTRY') {
      this.tradeMessageIds.set(key, result.message_id);
      if (this.tradeMessageIds.size > 150) {
        const oldestKey = this.tradeMessageIds.keys().next().value;
        this.tradeMessageIds.delete(oldestKey);
      }
    } else if (event.type !== 'TP1') {
      this.tradeMessageIds.delete(key);
    }

    return result;
  }
}
