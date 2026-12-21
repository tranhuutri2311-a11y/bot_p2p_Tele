import test from 'node:test';
import assert from 'node:assert/strict';
import { calcIndicators } from '../indicators.mjs';
import { SignalV30Engine, formatSignalMessage } from '../strategy.mjs';
import { TelegramNotifier } from '../telegram.mjs';
import { resolveStreamsConfig } from '../index.mjs';

test('calcIndicators computes EMA, MACD, RSI, ATR matching Pine Script lengths', () => {
  // 40 rising bars then a dip
  const bars = Array.from({ length: 40 }, (_, i) => ({
    time: 1000 + i * 60,
    open: 3600 + i * 0.5,
    high: 3602 + i * 0.5,
    low: 3599 + i * 0.5,
    close: 3601 + i * 0.5,
  }));

  const ind = calcIndicators(bars, {
    len1: 3, len2: 7, len3: 14,
    mFast: 8, mSlow: 17, mSig: 9,
    rsiLen: 14, stLen: 14, stSmooth: 3, atrLen: 14,
  });

  const last = ind.at(-1);
  assert.ok(last.e1 > last.e2 && last.e2 > last.e3, 'EMA3 > EMA7 > EMA14 in uptrend');
  assert.ok(last.macdLine > 0, 'MACD > 0 in uptrend');
  assert.ok(last.rsi > 50, 'RSI > 50 in uptrend');
  assert.ok(Math.abs(last.atr - 3.0) < 0.1, `ATR should be ~3.0, got ${last.atr}`);
});

test('SignalV30Engine triggers BUY entry on new uptrend, then TP1 hit, then SL after TP1', () => {
  const engine = new SignalV30Engine({
    slMult: 2.0,
    minAtr: 2.0,
    rr: 5.0,
    tp1Pct: 30.0,
  });

  // Build 30 flat/downtrend bars so upAlign is false, ATR >= 2
  const warmupBars = Array.from({ length: 30 }, (_, i) => ({
    time: 1000 + i * 60,
    open: 3700 - i * 0.5,
    high: 3702 - i * 0.5,
    low: 3698 - i * 0.5,
    close: 3699.5 - i * 0.5,
  }));
  engine.warmup(warmupBars);

  // Push strong bullish bars until BUY triggers (RSI in 45..70, upAlign flips true)
  let entryEvent = null;
  let t = 1000 + 30 * 60;
  for (let i = 0; i < 15; i++) {
    const base = 3685 + i * 2.2;
    const events = engine.onBarClose({
      time: t + i * 60,
      open: base,
      high: base + 2.5,
      low: base - 1.5,
      close: base + 2.0,
    });
    const found = events.find((e) => e.type === 'ENTRY');
    if (found) {
      entryEvent = found;
      break;
    }
  }

  assert.ok(entryEvent, 'Should trigger BUY ENTRY');
  assert.equal(entryEvent.dir, 1);
  assert.ok(entryEvent.tp1P > entryEvent.entryP);
  assert.ok(entryEvent.tp2P > entryEvent.tp1P);
  assert.ok(entryEvent.slP < entryEvent.entryP);

  // Verify TP1 is 30% of distance from entry to TP2
  const ratio = (entryEvent.tp1P - entryEvent.entryP) / (entryEvent.tp2P - entryEvent.entryP);
  assert.ok(Math.abs(ratio - 0.3) < 1e-6);

  // Next bar live tick hits TP1
  const tp1Events = engine.onBarUpdate({
    time: entryEvent.time + 60,
    open: entryEvent.entryP,
    high: entryEvent.tp1P + 0.1,
    low: entryEvent.entryP - 0.1,
    close: entryEvent.tp1P,
  });
  assert.equal(tp1Events.length, 1);
  assert.equal(tp1Events[0].type, 'TP1');
  assert.equal(tp1Events[0].tradeId, entryEvent.tradeId);

  // Subsequent tick on same bar hits SL -> SL_AFTER_TP1
  const slEvents = engine.onBarUpdate({
    time: entryEvent.time + 60,
    open: entryEvent.entryP,
    high: entryEvent.tp1P + 0.1,
    low: entryEvent.slP - 0.1,
    close: entryEvent.slP,
  });
  assert.equal(slEvents.length, 1);
  assert.equal(slEvents[0].type, 'SL_AFTER_TP1');
  assert.equal(slEvents[0].tradeId, entryEvent.tradeId);
});

test('formatSignalMessage matches Telegram screenshot format', () => {
  const entryMsg = formatSignalMessage({
    type: 'ENTRY',
    dir: 1,
    exchange: 'OANDA',
    symbolName: 'XAUUSD',
    timeframeLabel: '1m',
    entryP: 3777.5,
    slP: 3772.13,
    tp1P: 3785.57,
    tp2P: 3804.39,
  });
  assert.equal(
    entryMsg,
    'Buy XAUUSD (1m) - OANDA\nEntry 3777.50\nSL 3772.13\nTP1 3785.57\nTP2 3804.39',
  );

  assert.equal(
    formatSignalMessage({ type: 'ENTRY', dir: 1, exchange: 'BINANCE', symbolName: 'BTCUSDT', timeframeLabel: '5m', entryP: 45000, slP: 44800, tp1P: 45300, tp2P: 46000 }),
    'Buy BTCUSDT (5m) - BINANCE\nEntry 45000.00\nSL 44800.00\nTP1 45300.00\nTP2 46000.00',
  );
  assert.equal(
    formatSignalMessage({ type: 'TP1', dir: 1, exchange: 'OANDA', symbolName: 'XAUUSD', timeframeLabel: '1m' }),
    'Buy XAUUSD (1m) - OANDA\nTP1 hit',
  );
  assert.equal(
    formatSignalMessage({ type: 'SL_AFTER_TP1', dir: 1, symbolName: 'XAUUSD', timeframeLabel: '1m' }),
    'Buy XAUUSD (1m)\nSL hit after TP1',
  );
  assert.equal(
    formatSignalMessage({ type: 'SL', dir: -1, symbolName: 'XAUUSD', timeframeLabel: '1m' }),
    'Sell XAUUSD (1m)\nSL hit',
  );
  assert.equal(
    formatSignalMessage({ type: 'TP2', dir: 1, symbolName: 'XAUUSD', timeframeLabel: '1m' }),
    'Buy XAUUSD (1m)\nTP2 hit',
  );
  assert.equal(
    formatSignalMessage({ type: 'TP1', dir: 1, symbolName: 'XAUUSD', timeframeLabel: '15m' }),
    'Buy XAUUSD (15m)\nTP1 hit',
  );
});

test('TelegramNotifier isolates tradeId keys across timeframes', () => {
  const notifier = new TelegramNotifier({ botToken: 't', chatId: 'c' });
  const k1 = notifier._key({ tradeId: 1, timeframeLabel: '1m' });
  const k5 = notifier._key({ tradeId: 1, timeframeLabel: '5m' });
  const k15 = notifier._key({ tradeId: 1, timeframeLabel: '15m' });
  assert.notEqual(k1, k5);
  assert.notEqual(k5, k15);
});

test('resolveStreamsConfig parses FOREX_STREAMS JSON array with defaults and per-tf overrides', () => {
  const streams = resolveStreamsConfig({
    FOREX_BOT_TOKEN: 'tok123',
    FOREX_STREAMS: JSON.stringify([
      { chatId: '-1006022766906', symbol: 'OANDA:XAUUSD', timeframes: ['1', '5', '15'], priceDecimals: 2 },
      {
        chatId: '-1005610220646',
        symbol: 'BINANCE:BTCUSDT.P',
        timeframes: [{ tf: '5', slMult: 2.5, beOn: true, filterMode: 'Stochastic' }],
        priceDecimals: 2,
      },
    ]),
  });

  assert.equal(streams.length, 2);
  assert.equal(streams[0].botToken, 'tok123');
  assert.deepEqual(streams[0].timeframes.map((t) => t.tf), ['1', '5', '15']);
  assert.equal(streams[1].symbol, 'BINANCE:BTCUSDT.P');
  assert.equal(streams[1].timeframes[0].tf, '5');
  assert.equal(streams[1].timeframes[0].slMult, 2.5);
  assert.equal(streams[1].timeframes[0].beOn, true);
  assert.equal(streams[1].timeframes[0].filterMode, 'Stochastic');
});

test('SignalV30Engine with beOn=true moves SL to entry only on bars after TP1 bar', () => {
  const engine = new SignalV30Engine({
    slMult: 2.0,
    minAtr: 2.0,
    rr: 1.5,
    tp1Pct: 20.0,
    beOn: true,
  });

  const warmupBars = Array.from({ length: 30 }, (_, i) => ({
    time: 1000 + i * 60,
    open: 3700 - i * 0.5,
    high: 3702 - i * 0.5,
    low: 3698 - i * 0.5,
    close: 3699.5 - i * 0.5,
  }));
  engine.warmup(warmupBars);

  let entryEvent = null;
  const t = 1000 + 30 * 60;
  for (let i = 0; i < 15; i++) {
    const base = 3685 + i * 2.2;
    const events = engine.onBarClose({
      time: t + i * 60,
      open: base,
      high: base + 2.5,
      low: base - 1.5,
      close: base + 2.0,
    });
    const found = events.find((e) => e.type === 'ENTRY');
    if (found) {
      entryEvent = found;
      break;
    }
  }
  assert.ok(entryEvent);

  // Bar after entry hits TP1, then pulls back to entryP on SAME bar -> should NOT trigger BE on same bar
  const tp1BarTime = entryEvent.time + 60;
  const ev1 = engine.onBarUpdate({
    time: tp1BarTime,
    open: entryEvent.entryP,
    high: entryEvent.tp1P + 0.1,
    low: entryEvent.entryP,
    close: entryEvent.tp1P,
  });
  assert.equal(ev1[0]?.type, 'TP1');

  const evSameBarPullback = engine.onBarUpdate({
    time: tp1BarTime,
    open: entryEvent.entryP,
    high: entryEvent.tp1P + 0.1,
    low: entryEvent.entryP - 0.1,
    close: entryEvent.entryP,
  });
  assert.equal(evSameBarPullback.length, 0);

  // Next bar pulls back to entryP -> triggers BE_AFTER_TP1
  const evNextBar = engine.onBarUpdate({
    time: tp1BarTime + 60,
    open: entryEvent.entryP + 0.5,
    high: entryEvent.entryP + 0.5,
    low: entryEvent.entryP - 0.1,
    close: entryEvent.entryP,
  });
  assert.equal(evNextBar[0]?.type, 'BE_AFTER_TP1');
  assert.equal(
    formatSignalMessage(evNextBar[0]),
    'Buy XAUUSD (1m)\nBE hit after TP1',
  );
});

test('TelegramNotifier retries on transient fetch error and resends missing ENTRY before reply', async () => {
  const sent = [];
  let calls = 0;
  const mockFetch = async (_url, opts) => {
    calls++;
    if (calls === 1) throw new Error('fetch failed');
    const body = JSON.parse(opts.body);
    sent.push(body);
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: true, result: { message_id: 100 + sent.length } }),
    };
  };

  const notifier = new TelegramNotifier({
    botToken: 't',
    chatId: 'c',
    fetchImpl: mockFetch,
    retryDelaysMs: [1, 1],
  });

  await notifier.sendEvent({
    type: 'TP1',
    tradeId: 1,
    dir: 1,
    exchange: 'BINANCE',
    symbolName: 'BTCUSDT',
    timeframeLabel: '5m',
    entrySnapshot: {
      type: 'ENTRY',
      tradeId: 1,
      dir: 1,
      exchange: 'BINANCE',
      symbolName: 'BTCUSDT',
      timeframeLabel: '5m',
      entryP: 44318.25,
      slP: 43971.43,
      tp1P: 44838.48,
      tp2P: 46052.35,
      time: 1797324000,
    },
  });

  assert.equal(sent.length, 2);
  assert.match(sent[0].text, /^Buy BTCUSDT \(5m\) - BINANCE\nEntry 44318\.25/);
  assert.match(sent[0].text, /\nTime \d{2}:\d{2} \d{2}\/\d{2} \(UTC\+7\)$/);
  assert.equal(sent[1].text, 'Buy BTCUSDT (5m) - BINANCE\nTP1 hit');
  assert.equal(sent[1].reply_to_message_id, 101);
});
