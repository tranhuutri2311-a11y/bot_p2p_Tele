import { SignalV30Engine } from './strategy.mjs';
import { TvFeed } from './tv-feed.mjs';
import { TelegramNotifier } from './telegram.mjs';

let state = {
  enabled: false,
  streams: [],
  lastError: null,
};

export function getForexStatus() {
  return {
    enabled: state.enabled,
    streams: state.streams.map((s) => ({
      chatId: s.chatId,
      symbol: s.symbol,
      timeframes: { ...s.timeframes },
    })),
    lastError: state.lastError,
  };
}

function numEnv(name, fallback) {
  const v = process.env[name];
  if (v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function boolEnv(name, fallback) {
  const v = process.env[name];
  if (v === undefined || v === '') return fallback;
  return v === 'true' || v === '1';
}

function formatTfLabel(tf) {
  if (tf === '60') return '1h';
  if (tf === '240') return '4h';
  if (tf === 'D' || tf === '1D') return '1D';
  return `${tf}m`;
}

function normalizeTimeframeEntry(tfItem, streamDefaults) {
  if (typeof tfItem === 'string' || typeof tfItem === 'number') {
    return { ...streamDefaults, tf: String(tfItem).trim() };
  }
  return {
    ...streamDefaults,
    ...tfItem,
    tf: String(tfItem.tf || tfItem.timeframe || '1').trim(),
  };
}

export function resolveStreamsConfig(env = process.env) {
  const defaultBotToken = env.FOREX_BOT_TOKEN;
  const defaultBeOn = env.FOREX_BE_ON === 'true' || env.FOREX_BE_ON === '1';

  if (env.FOREX_STREAMS) {
    const parsed = JSON.parse(env.FOREX_STREAMS);
    if (!Array.isArray(parsed)) throw new Error('FOREX_STREAMS must be a JSON array');
    return parsed.map((item) => {
      const streamDefaults = {
        priceDecimals: item.priceDecimals ?? numEnv('FOREX_PRICE_DECIMALS', 2),
        slMult: item.slMult ?? numEnv('FOREX_SL_MULT', 2.0),
        minAtr: item.minAtr ?? numEnv('FOREX_MIN_ATR', 2.0),
        rr: item.rr ?? numEnv('FOREX_RR', 5.0),
        tp1Pct: item.tp1Pct ?? numEnv('FOREX_TP1_PCT', 30.0),
        beOn: item.beOn ?? defaultBeOn,
        entryMode: item.entryMode || env.FOREX_ENTRY_MODE || 'Xu hướng mới hình thành',
        filterMode: item.filterMode || env.FOREX_FILTER_MODE || 'RSI',
      };
      const rawTfs = Array.isArray(item.timeframes)
        ? item.timeframes
        : String(item.timeframes || '1').split(',');

      return {
        botToken: item.botToken || defaultBotToken,
        chatId: String(item.chatId),
        symbol: item.symbol || 'OANDA:XAUUSD',
        priceDecimals: streamDefaults.priceDecimals,
        timeframes: rawTfs
          .map((t) => normalizeTimeframeEntry(t, streamDefaults))
          .filter((t) => t.tf),
      };
    });
  }

  if (!defaultBotToken || !env.FOREX_CHAT_ID) return [];
  const rawTfs = env.FOREX_TIMEFRAMES || env.FOREX_TIMEFRAME || '1,5,15';
  const streamDefaults = {
    priceDecimals: numEnv('FOREX_PRICE_DECIMALS', 2),
    slMult: numEnv('FOREX_SL_MULT', 2.0),
    minAtr: numEnv('FOREX_MIN_ATR', 2.0),
    rr: numEnv('FOREX_RR', 5.0),
    tp1Pct: numEnv('FOREX_TP1_PCT', 30.0),
    beOn: boolEnv('FOREX_BE_ON', false),
    entryMode: env.FOREX_ENTRY_MODE || 'Xu hướng mới hình thành',
    filterMode: env.FOREX_FILTER_MODE || 'RSI',
  };
  return [
    {
      botToken: defaultBotToken,
      chatId: String(env.FOREX_CHAT_ID),
      symbol: env.FOREX_SYMBOL || 'OANDA:XAUUSD',
      priceDecimals: streamDefaults.priceDecimals,
      timeframes: rawTfs
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((tf) => ({ ...streamDefaults, tf })),
    },
  ];
}

export function startForexBot() {
  let streamsCfg;
  try {
    streamsCfg = resolveStreamsConfig();
  } catch (err) {
    state.lastError = `Invalid FOREX_STREAMS: ${err.message}`;
    console.error('[ForexBot]', state.lastError);
    return [];
  }

  const validStreams = streamsCfg.filter((s) => s.botToken && s.chatId);
  if (validStreams.length === 0) {
    console.log('[ForexBot] Disabled (set FOREX_BOT_TOKEN & FOREX_CHAT_ID or FOREX_STREAMS to enable)');
    return [];
  }

  state = { enabled: true, streams: [], lastError: null };
  const feeds = [];

  for (const cfg of validStreams) {
    const [exchange, symbolName] = cfg.symbol.includes(':') ? cfg.symbol.split(':') : ['', cfg.symbol];
    const notifier = new TelegramNotifier({
      botToken: cfg.botToken,
      chatId: cfg.chatId,
      priceDecimals: cfg.priceDecimals,
    });

    let sendQueue = Promise.resolve();
    const dispatchEvents = (events) => {
      for (const ev of events) {
        sendQueue = sendQueue
          .then(() => notifier.sendEvent(ev))
          .catch((err) => {
            state.lastError = `[${cfg.symbol}] ${err?.message || String(err)}`;
            console.error('[ForexBot] Telegram send failed:', state.lastError);
          });
      }
    };

    const streamState = { chatId: cfg.chatId, symbol: cfg.symbol, timeframes: {} };
    state.streams.push(streamState);

    for (const tfCfg of cfg.timeframes) {
      const tf = tfCfg.tf;
      const tfLabel = formatTfLabel(tf);
      const tfState = { lastBarTime: null, lastPrice: null, activePos: 0 };
      streamState.timeframes[tfLabel] = tfState;

      const engine = new SignalV30Engine({
        exchange,
        symbolName,
        timeframeLabel: tfLabel,
        priceDecimals: tfCfg.priceDecimals,
        slMult: tfCfg.slMult,
        minAtr: tfCfg.minAtr,
        rr: tfCfg.rr,
        tp1Pct: tfCfg.tp1Pct,
        beOn: tfCfg.beOn,
        entryMode: tfCfg.entryMode,
        filterMode: tfCfg.filterMode,
      });

      const feed = new TvFeed({
        symbol: cfg.symbol,
        timeframe: tf,
        onWarmup: (closedBars) => {
          engine.warmup(closedBars);
          const last = closedBars.at(-1);
          if (last) {
            tfState.lastBarTime = last.time;
            tfState.lastPrice = last.close;
          }
          tfState.activePos = engine.pos;
          console.log(`[ForexBot] Warmed up ${closedBars.length} bars for ${cfg.symbol} (${tfLabel}) -> ${cfg.chatId}, activePos=${engine.pos}`);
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
          state.lastError = `[${cfg.symbol} ${tfLabel}] ${String(err)}`;
          console.error(`[ForexBot][${cfg.symbol} ${tfLabel}] Feed error:`, err);
        },
      });

      feed.start();
      feeds.push(feed);
      console.log(`[ForexBot] Started ${cfg.symbol} (${tfLabel}) -> ${cfg.chatId}`);
    }
  }

  return feeds;
}
