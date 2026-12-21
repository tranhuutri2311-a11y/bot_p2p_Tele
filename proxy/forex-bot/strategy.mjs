import { calcIndicators } from './indicators.mjs';

export const DEFAULT_CONFIG = {
  exchange: '',
  symbolName: 'XAUUSD',
  timeframeLabel: '1m',
  priceDecimals: 2,
  len1: 3,
  len2: 7,
  len3: 14,
  mFast: 8,
  mSlow: 17,
  mSig: 9,
  entryMode: 'Xu hướng mới hình thành',
  filterMode: 'RSI',
  rsiLen: 14,
  rsiBuyLo: 45,
  rsiBuyHi: 70,
  rsiSellLo: 30,
  rsiSellHi: 55,
  stLen: 14,
  stSmooth: 3,
  stBuyBelow: 80,
  stSellAbove: 20,
  atrLen: 14,
  slMode: 'Theo ATR',
  slFixed: 11.0,
  slMult: 2.0,
  minAtr: 2.0,
  rr: 5.0,
  tp1Pct: 30.0,
  beOn: false,
  maxBarsHistory: 400,
};

export function formatEntryTime(unixSec) {
  if (!Number.isFinite(unixSec)) return '';
  const d = new Date((unixSec + 7 * 3600) * 1000);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${hh}:${mm} ${dd}/${mo} (UTC+7)`;
}

export function formatSignalMessage(event, priceDecimals = 2) {
  const side = event.dir === 1 ? 'Buy' : 'Sell';
  const ex = event.exchange ? ` - ${event.exchange}` : '';
  const header = `${side} ${event.symbolName} (${event.timeframeLabel})${ex}`;
  const px = (v) => Number(v).toFixed(priceDecimals);

  switch (event.type) {
    case 'ENTRY': {
      const timeLine = event.showEntryTime && event.time ? `\nTime ${formatEntryTime(event.time)}` : '';
      return `${header}\nEntry ${px(event.entryP)}\nSL ${px(event.slP)}\nTP1 ${px(event.tp1P)}\nTP2 ${px(event.tp2P)}${timeLine}`;
    }
    case 'TP1':
      return `${header}\nTP1 hit`;
    case 'TP2':
      return `${header}\nTP2 hit`;
    case 'SL':
      return `${header}\nSL hit`;
    case 'SL_AFTER_TP1':
      return `${header}\nSL hit after TP1`;
    case 'BE_AFTER_TP1':
      return `${header}\nBE hit after TP1`;
    default:
      return header;
  }
}

export class SignalV30Engine {
  constructor(overrides = {}) {
    this.cfg = { ...DEFAULT_CONFIG, ...overrides };
    this.bars = [];
    this.pos = 0;
    this.entryP = NaN;
    this.slP = NaN;
    this.tp1P = NaN;
    this.tp2P = NaN;
    this.entryBarTime = NaN;
    this.tp1Hit = false;
    this.tp1BarTime = NaN;
    this.closedBarTime = NaN;
    this.tradeSeq = 0;
    this.activeTradeId = null;
  }

  warmup(closedBars) {
    for (const bar of closedBars) {
      this._step(bar, true, true);
    }
  }

  onBarUpdate(liveBar) {
    return this._step(liveBar, false, false);
  }

  onBarClose(closedBar) {
    return this._step(closedBar, true, false);
  }

  _upsertBar(bar) {
    const last = this.bars.at(-1);
    if (last && last.time === bar.time) {
      this.bars[this.bars.length - 1] = bar;
    } else {
      this.bars.push(bar);
      if (this.bars.length > this.cfg.maxBarsHistory) {
        this.bars.shift();
      }
    }
  }

  _step(bar, isClosed, silent) {
    this._upsertBar(bar);
    const events = [];

    // 1. Manage open position on bars after entry bar (matches Pine v33: pos != 0 and bar_index > entryBar)
    if (this.pos !== 0 && bar.time > this.entryBarTime) {
      const dirNow = this.pos;
      const tradeId = this.activeTradeId;
      const beActive = this.cfg.beOn && this.tp1Hit && bar.time > this.tp1BarTime;
      const slEff = beActive ? this.entryP : this.slP;
      const chartSL = dirNow === 1 ? bar.low <= slEff : bar.high >= slEff;
      const chartTP1 = dirNow === 1 ? bar.high >= this.tp1P : bar.low <= this.tp1P;
      const chartTP2 = dirNow === 1 ? bar.high >= this.tp2P : bar.low <= this.tp2P;

      let outcome = 0;
      let tradeClosed = false;
      let tp1JustHit = false;

      // Priority: SL first if both SL and TP hit in same candle
      if (chartSL) {
        outcome = this.tp1Hit ? (beActive ? 5 : 4) : 1;
        tradeClosed = true;
      } else if (chartTP2) {
        if (!this.tp1Hit) {
          tp1JustHit = true;
          this.tp1BarTime = bar.time;
        }
        this.tp1Hit = true;
        outcome = 2;
        tradeClosed = true;
      } else if (chartTP1 && !this.tp1Hit) {
        this.tp1Hit = true;
        this.tp1BarTime = bar.time;
        tp1JustHit = true;
      }

      const entrySnapshot = {
        type: 'ENTRY',
        tradeId,
        dir: dirNow,
        entryP: this.entryP,
        slP: this.slP,
        tp1P: this.tp1P,
        tp2P: this.tp2P,
        time: this.entryBarTime,
        exchange: this.cfg.exchange,
        symbolName: this.cfg.symbolName,
        timeframeLabel: this.cfg.timeframeLabel,
      };

      if (tp1JustHit && !silent) {
        events.push({
          type: 'TP1',
          tradeId,
          dir: dirNow,
          price: this.tp1P,
          time: bar.time,
          exchange: this.cfg.exchange,
          symbolName: this.cfg.symbolName,
          timeframeLabel: this.cfg.timeframeLabel,
          entrySnapshot,
        });
      }

      if (tradeClosed) {
        this.pos = 0;
        this.closedBarTime = bar.time;
        this.activeTradeId = null;

        if (!silent) {
          events.push({
            type: outcome === 2 ? 'TP2' : outcome === 5 ? 'BE_AFTER_TP1' : outcome === 4 ? 'SL_AFTER_TP1' : 'SL',
            tradeId,
            dir: dirNow,
            price: outcome === 2 ? this.tp2P : outcome === 5 ? this.entryP : this.slP,
            time: bar.time,
            exchange: this.cfg.exchange,
            symbolName: this.cfg.symbolName,
            timeframeLabel: this.cfg.timeframeLabel,
            entrySnapshot,
          });
        }
      }
    }

    // 2. Check new entry only on confirmed bar close
    const closedNow = this.closedBarTime === bar.time;
    if (!isClosed || this.pos !== 0 || closedNow || this.bars.length < 3) {
      return events;
    }

    const ind = calcIndicators(this.bars, this.cfg);
    const i = ind.length - 1;
    const cur = ind[i];
    const prev = ind[i - 1];
    const curBar = this.bars[i];
    const prevBar = this.bars[i - 1];

    if (!Number.isFinite(cur.e3) || !Number.isFinite(cur.atr) || !Number.isFinite(cur.macdLine)) {
      return events;
    }

    const upAlign = cur.e1 > cur.e2 && cur.e2 > cur.e3 && cur.macdLine > 0;
    const prevUpAlign = prev.e1 > prev.e2 && prev.e2 > prev.e3 && prev.macdLine > 0;
    const downAlign = cur.e1 < cur.e2 && cur.e2 < cur.e3 && cur.macdLine < 0;
    const prevDownAlign = prev.e1 < prev.e2 && prev.e2 < prev.e3 && prev.macdLine < 0;

    const filtBuy =
      this.cfg.filterMode === 'RSI'
        ? cur.rsi >= this.cfg.rsiBuyLo && cur.rsi <= this.cfg.rsiBuyHi
        : this.cfg.filterMode === 'Stochastic'
          ? cur.stK < this.cfg.stBuyBelow
          : true;

    const filtSell =
      this.cfg.filterMode === 'RSI'
        ? cur.rsi >= this.cfg.rsiSellLo && cur.rsi <= this.cfg.rsiSellHi
        : this.cfg.filterMode === 'Stochastic'
          ? cur.stK > this.cfg.stSellAbove
          : true;

    const atrOK = this.cfg.minAtr <= 0 || cur.atr >= this.cfg.minAtr;

    const pbBuy =
      cur.e1 > cur.e2 &&
      cur.e2 > cur.e3 &&
      prevBar.close < prev.e1 &&
      curBar.close > cur.e1 &&
      cur.macdHist > prev.macdHist;

    const pbSell =
      cur.e1 < cur.e2 &&
      cur.e2 < cur.e3 &&
      prevBar.close > prev.e1 &&
      curBar.close < cur.e1 &&
      cur.macdHist < prev.macdHist;

    const rawBuy = this.cfg.entryMode === 'Pullback về EMA9' ? pbBuy : upAlign && !prevUpAlign;
    const rawSell = this.cfg.entryMode === 'Pullback về EMA9' ? pbSell : downAlign && !prevDownAlign;

    const buySig = rawBuy && filtBuy && atrOK;
    const sellSig = rawSell && filtSell && atrOK;

    if (!buySig && !sellSig) return events;

    const rsk = this.cfg.slMode === 'Cố định USD' ? this.cfg.slFixed : this.cfg.slMult * cur.atr;
    this.pos = buySig ? 1 : -1;
    this.entryP = curBar.close;
    this.slP = this.pos === 1 ? this.entryP - rsk : this.entryP + rsk;
    this.tp2P = this.pos === 1 ? this.entryP + this.cfg.rr * rsk : this.entryP - this.cfg.rr * rsk;
    this.tp1P = this.entryP + ((this.tp2P - this.entryP) * this.cfg.tp1Pct) / 100.0;
    this.entryBarTime = curBar.time;
    this.tp1Hit = false;
    this.tp1BarTime = NaN;
    this.activeTradeId = ++this.tradeSeq;

    if (!silent) {
      events.push({
        type: 'ENTRY',
        tradeId: this.activeTradeId,
        dir: this.pos,
        entryP: this.entryP,
        slP: this.slP,
        tp1P: this.tp1P,
        tp2P: this.tp2P,
        time: curBar.time,
        exchange: this.cfg.exchange,
        symbolName: this.cfg.symbolName,
        timeframeLabel: this.cfg.timeframeLabel,
      });
    }

    return events;
  }
}
