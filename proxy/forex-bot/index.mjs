import { SignalV30Engine } from './strategy.mjs';
import { TvFeed } from './tv-feed.mjs';
import { TelegramNotifier } from './telegram.mjs';

let state = {
  enabled: false,
  symbol: null,
  timeframe: null,
  lastBarTime: null,
  lastPrice: null,
  activePos: 0,
  lastError: null,
};

export function getForexStatus() {
  return { ...state };
}

function numEnv(name, fallback) {
  const v = process.env[name];
  if (v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function startForexBot() {
  const botToken = process.env.FOREX_BOT_TOKEN;
  const chatId = process.env.FOREX_CHAT_ID;
  if (!botToken || !chatId) {
    console.log('[ForexBot] Disabled (set FOREX_BOT_TOKEN & FOREX_CHAT_ID to enable)');
    return null;
  }

  const symbol = process.env.FOREX_SYMBOL || 'OANDA:XAUUSD';
  const timeframe = process.env.FOREX_TIMEFRAME || '1';
  const timeframeLabel = timeframe === '1' ? '1m' : timeframe === '60' ? '1h' : `${timeframe}m`;
  const symbolName = symbol.includes(':') ? symbol.split(':')[1] : symbol;
  const priceDecimals = numEnv('FOREX_PRICE_DECIMALS', 2);

  const engine = new SignalV30Engine({
    symbolName,
    timeframeLabel,
    priceDecimals,
    slMult: numEnv('FOREX_SL_MULT', 2.0),
    minAtr: numEnv('FOREX_MIN_ATR', 2.0),
    rr: numEnv('FOREX_RR', 5.0),
    tp1Pct: numEnv('FOREX_TP1_PCT', 30.0),
    entryMode: process.env.FOREX_ENTRY_MODE || 'Xu hướng mới hình thành',
    filterMode: process.env.FOREX_FILTER_MODE || 'RSI',
  });

  const notifier = new TelegramNotifier({ botToken, chatId, priceDecimals });

  let sendQueue = Promise.resolve();
  const dispatchEvents = (events) => {
    for (const ev of events) {
      sendQueue = sendQueue
        .then(() => notifier.sendEvent(ev))
        .catch((err) => {
          state.lastError = err?.message || String(err);
          console.error('[ForexBot] Telegram send failed:', state.lastError);
        });
    }
  };

  state = { ...state, enabled: true, symbol, timeframe };

  const feed = new TvFeed({
    symbol,
    timeframe,
    onWarmup: (closedBars) => {
      engine.warmup(closedBars);
      const last = closedBars.at(-1);
      if (last) {
        state.lastBarTime = last.time;
        state.lastPrice = last.close;
      }
      state.activePos = engine.pos;
      console.log(`[ForexBot] Warmed up ${closedBars.length} bars for ${symbol} (${timeframeLabel}), activePos=${engine.pos}`);
    },
    onBarClose: (bar) => {
      state.lastBarTime = bar.time;
      state.lastPrice = bar.close;
      const events = engine.onBarClose(bar);
      state.activePos = engine.pos;
      dispatchEvents(events);
    },
    onBarUpdate: (bar) => {
      state.lastPrice = bar.close;
      const events = engine.onBarUpdate(bar);
      state.activePos = engine.pos;
      dispatchEvents(events);
    },
    onError: (err) => {
      state.lastError = String(err);
      console.error('[ForexBot] Feed error:', state.lastError);
    },
  });

  feed.start();
  console.log(`[ForexBot] Started for ${symbol} (${timeframeLabel})`);
  return feed;
}
