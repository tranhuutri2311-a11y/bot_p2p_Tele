/**
 * TradingView WebSocket client for real-time OHLCV bars.
 */

const TV_WS_URL = 'wss://data.tradingview.com/socket.io/websocket';

function frame(method, params) {
  const payload = JSON.stringify({ m: method, p: params });
  return `~m~${payload.length}~m~${payload}`;
}

export function parseFrames(raw) {
  const frames = [];
  let idx = 0;
  while (idx < raw.length) {
    if (!raw.startsWith('~m~', idx)) break;
    const lenStart = idx + 3;
    const lenEnd = raw.indexOf('~m~', lenStart);
    if (lenEnd === -1) break;
    const len = Number(raw.slice(lenStart, lenEnd));
    const bodyStart = lenEnd + 3;
    const body = raw.slice(bodyStart, bodyStart + len);
    frames.push(body);
    idx = bodyStart + len;
  }
  return frames;
}

function toBar(v) {
  return { time: v[0], open: v[1], high: v[2], low: v[3], close: v[4] };
}

export class TvFeed {
  constructor({ symbol = 'OANDA:XAUUSD', timeframe = '1', historyBars = 2000, onWarmup, onBarClose, onBarUpdate, onError }) {
    this.symbol = symbol;
    this.timeframe = timeframe;
    this.historyBars = historyBars;
    this.onWarmup = onWarmup;
    this.onBarClose = onBarClose;
    this.onBarUpdate = onBarUpdate;
    this.onError = onError ?? ((err) => console.error('[TvFeed]', err));

    this.ws = null;
    this.stopped = false;
    this.warmedUp = false;
    this.currentBar = null;
    this.lastClosedTime = 0;
    this.retryMs = 2000;
    this.reconnectTimer = null;
  }

  start() {
    this.stopped = false;
    this._connect();
  }

  stop() {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  _connect() {
    if (this.stopped) return;
    const session = `cs_${Math.random().toString(36).slice(2, 10)}`;
    const ws = new WebSocket(TV_WS_URL, { headers: { Origin: 'https://www.tradingview.com' } });
    this.ws = ws;

    ws.onopen = () => {
      this.retryMs = 2000;
      ws.send(frame('set_auth_token', ['unauthorized_user_token']));
      ws.send(frame('chart_create_session', [session, '']));
      ws.send(frame('resolve_symbol', [session, 'sds_sym_1', `=${JSON.stringify({ symbol: this.symbol, adjustment: 'splits' })}`]));
      ws.send(frame('create_series', [session, 'sds_1', 's1', 'sds_sym_1', this.timeframe, this.historyBars, '']));
    };

    ws.onmessage = (evt) => {
      const raw = String(evt.data);
      for (const body of parseFrames(raw)) {
        if (body.startsWith('~h~')) {
          ws.send(`~m~${body.length}~m~${body}`);
          continue;
        }
        let msg;
        try {
          msg = JSON.parse(body);
        } catch {
          continue;
        }
        this._handleMessage(msg);
      }
    };

    ws.onerror = (err) => {
      this.onError(err?.message || 'WebSocket error');
    };

    ws.onclose = () => {
      this.ws = null;
      if (this.stopped) return;
      this.reconnectTimer = setTimeout(() => this._connect(), this.retryMs);
      this.retryMs = Math.min(this.retryMs * 2, 30000);
    };
  }

  _handleMessage(msg) {
    if (msg.m === 'symbol_error' || msg.m === 'series_error') {
      this.onError(`TradingView ${msg.m}: ${JSON.stringify(msg.p)}`);
      return;
    }

    if (msg.m === 'timescale_update') {
      const series = msg.p?.[1]?.sds_1?.s;
      if (!Array.isArray(series) || series.length < 2) return;
      const bars = series.map((item) => toBar(item.v)).sort((a, b) => a.time - b.time);

      if (!this.warmedUp) {
        const closed = bars.slice(0, -1);
        this.lastClosedTime = closed.at(-1).time;
        this.currentBar = bars.at(-1);
        this.warmedUp = true;
        this.onWarmup?.(closed);
      } else {
        // After reconnect: close any missed bars sequentially, then sync currentBar
        for (const b of bars.slice(0, -1)) {
          if (b.time > this.lastClosedTime) {
            this.lastClosedTime = b.time;
            this.onBarClose?.(b);
          }
        }
        this.currentBar = bars.at(-1);
      }
      return;
    }

    if (msg.m === 'du') {
      const updates = msg.p?.[1]?.sds_1?.s;
      if (!Array.isArray(updates) || !this.warmedUp) return;

      for (const item of updates) {
        const bar = toBar(item.v);
        if (!this.currentBar) {
          this.currentBar = bar;
          continue;
        }
        if (bar.time > this.currentBar.time) {
          if (this.currentBar.time > this.lastClosedTime) {
            this.lastClosedTime = this.currentBar.time;
            this.onBarClose?.(this.currentBar);
          }
          this.currentBar = bar;
          this.onBarUpdate?.(this.currentBar);
        } else if (bar.time === this.currentBar.time) {
          this.currentBar = bar;
          this.onBarUpdate?.(this.currentBar);
        }
      }
    }
  }
}
