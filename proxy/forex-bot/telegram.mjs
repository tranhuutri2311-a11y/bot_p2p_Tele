import { formatSignalMessage } from './strategy.mjs';

export class TelegramNotifier {
  constructor({ botToken, chatId, priceDecimals = 2 }) {
    this.botToken = botToken;
    this.chatId = chatId;
    this.priceDecimals = priceDecimals;
    this.tradeMessageIds = new Map();
  }

  _key(event) {
    return `${event.timeframeLabel || ''}:${event.tradeId}`;
  }

  async sendEvent(event) {
    const text = formatSignalMessage(event, this.priceDecimals);
    const payload = {
      chat_id: this.chatId,
      text,
    };

    const key = this._key(event);
    if (event.type !== 'ENTRY') {
      const replyId = this.tradeMessageIds.get(key);
      if (replyId) payload.reply_to_message_id = replyId;
    }

    const res = await fetch(`https://api.telegram.org/bot${this.botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10000),
    });

    const data = await res.json();
    if (!res.ok || !data.ok) {
      throw new Error(`Telegram API error: ${JSON.stringify(data)}`);
    }

    if (event.type === 'ENTRY') {
      this.tradeMessageIds.set(key, data.result.message_id);
      if (this.tradeMessageIds.size > 150) {
        const oldestKey = this.tradeMessageIds.keys().next().value;
        this.tradeMessageIds.delete(oldestKey);
      }
    } else if (event.type !== 'TP1') {
      this.tradeMessageIds.delete(key);
    }

    return data.result;
  }
}
