import { SignalV30Engine } from './strategy.mjs';
import { TvFeed } from './tv-feed.mjs';
import { TelegramNotifier } from './telegram.mjs';

let state = {
  enabled: false,
  symbol: null,
  timeframes: {},
  lastError: null,
};

export function getForexStatus() {
  return { ...state, timeframes: { ...state.timeframes } };
}

function numEnv(name, fallback) {
  const v = process.env[name];
  if (v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function formatTfLabel(tf) {
  if (tf === '60') return '1h';
  if (tf === '240') return '4h';
  if (tf === 'D' || tf === '1D') return '1D';
  return `${tf}m`;
}

export function startForexBot() {
  const botToken = process.env.FOREX_BOT_TOKEN;
  const chatId = process.env.FOREX_CHAT_ID;
  if (!botToken || !chatId) {
    console.log('[ForexBot] Disabled (set FOREX_BOT_TOKEN & FOREX_CHAT_ID to enable)');
    return null;
  }

  const symbol = process.env.FOREX_SYMBOL || 'OANDA:XAUUSD';
  const rawTfs = process.env.FOREX_TIMEFRAMES || process.env.FOREX_TIMEFRAME || '1,5,15';
  const timeframes = rawTfs
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const symbolName = symbol.includes(':') ? symbol.split(':')[1] : symbol;
  const priceDecimals = numEnv('FOREX_PRICE_DECIMALS', 2);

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

  state = { enabled: true, symbol, timeframes: {}, lastError: null };
  const feeds = [];

  for (const tf of timeframes) {
    const tfLabel = formatTfLabel(tf);
    const tfState = { lastBarTime: null, lastPrice: null, activePos: 0 };
    state.timeframes[tfLabel] = tfState;

    const engine = new SignalV30Engine({
      symbolName,
      timeframeLabel: tfLabel,
      priceDecimals,
      slMult: numEnv('FOREX_SL_MULT', 2.0),
      minAtr: numEnv('FOREX_MIN_ATR', 2.0),
      rr: numEnv('FOREX_RR', 5.0),
      tp1Pct: numEnv('FOREX_TP1_PCT', 30.0),
      entryMode: process.env.FOREX_ENTRY_MODE || 'Xu hướng mới hình thành',
      filterMode: process.env.FOREX_FILTER_MODE || 'RSI',
    });

    const feed = new TvFeed({
      symbol,
      timeframe: tf,
      onWarmup: (closedBars) => {
        engine.warmup(closedBars);
        const last = closedBars.at(-1);
        if (last) {
          tfState.lastBarTime = last.time;
          tfState.lastPrice = last.close;
        }
        tfState.activePos = engine.pos;
        console.log(`[ForexBot] Warmed up ${closedBars.length} bars for ${symbol} (${tfLabel}), activePos=${engine.pos}`);
      },
      onBarClose: (bar) => {
        tfState.lastBarTime = bar.time;
        tfState.lastPrice = bar.close;
        const events = engine.onBarClose(bar);
        tfState.activePos = engine.pos;
        dispatchEvents(events);
      },
      onBarUpdate: (bar) => {
        tfState.lastPrice = bar.close;
        const events = engine.onBarUpdate(bar);
        tfState.activePos = engine.pos;
        dispatchEvents(events);
      },
      onError: (err) => {
        state.lastError = `[${tfLabel}] ${String(err)}`;
        console.error(`[ForexBot][${tfLabel}] Feed error:`, err);
      },
    });

    feed.start();
    feeds.push(feed);
    console.log(`[ForexBot] Started for ${symbol} (${tfLabel})`);
  }

  return feeds;
}
