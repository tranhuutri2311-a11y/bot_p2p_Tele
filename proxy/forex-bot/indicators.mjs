/**
 * Pine Script v6 compatible technical indicators.
 */

export function smaSeries(values, length) {
  const out = new Array(values.length).fill(NaN);
  let sum = 0;
  let validCount = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!Number.isFinite(v)) {
      sum = 0;
      validCount = 0;
      continue;
    }
    sum += v;
    validCount++;
    if (validCount > length) {
      sum -= values[i - length];
      validCount = length;
    }
    if (validCount === length) {
      out[i] = sum / length;
    }
  }
  return out;
}

function expSeries(values, length, alpha) {
  const out = new Array(values.length).fill(NaN);
  let sum = 0;
  let count = 0;
  let prev = NaN;

  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!Number.isFinite(v)) continue;

    if (Number.isNaN(prev)) {
      sum += v;
      count++;
      if (count === length) {
        prev = sum / length;
        out[i] = prev;
      }
    } else {
      prev = alpha * v + (1 - alpha) * prev;
      out[i] = prev;
    }
  }
  return out;
}

export function emaSeries(values, length) {
  return expSeries(values, length, 2 / (length + 1));
}

export function rmaSeries(values, length) {
  return expSeries(values, length, 1 / length);
}

export function rsiSeries(closes, length) {
  const gains = new Array(closes.length).fill(NaN);
  const losses = new Array(closes.length).fill(NaN);
  for (let i = 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    gains[i] = diff > 0 ? diff : 0;
    losses[i] = diff < 0 ? -diff : 0;
  }
  const avgGain = rmaSeries(gains, length);
  const avgLoss = rmaSeries(losses, length);

  return closes.map((_, i) => {
    const g = avgGain[i];
    const l = avgLoss[i];
    if (!Number.isFinite(g) || !Number.isFinite(l)) return NaN;
    if (l === 0) return 100;
    if (g === 0) return 0;
    const rs = g / l;
    return 100 - 100 / (1 + rs);
  });
}

export function stochKSeries(bars, length, smooth) {
  const raw = bars.map((_, i) => {
    if (i < length - 1) return NaN;
    let hi = -Infinity;
    let lo = Infinity;
    for (let j = i - length + 1; j <= i; j++) {
      if (bars[j].high > hi) hi = bars[j].high;
      if (bars[j].low < lo) lo = bars[j].low;
    }
    return hi === lo ? 50 : ((bars[i].close - lo) / (hi - lo)) * 100;
  });
  return smaSeries(raw, smooth);
}

export function atrSeries(bars, length) {
  const tr = bars.map((b, i) => {
    if (i === 0) return b.high - b.low;
    const prevClose = bars[i - 1].close;
    return Math.max(
      b.high - b.low,
      Math.abs(b.high - prevClose),
      Math.abs(b.low - prevClose),
    );
  });
  return rmaSeries(tr, length);
}

export function calcIndicators(bars, cfg) {
  const closes = bars.map((b) => b.close);
  const e1 = emaSeries(closes, cfg.len1);
  const e2 = emaSeries(closes, cfg.len2);
  const e3 = emaSeries(closes, cfg.len3);

  const fast = emaSeries(closes, cfg.mFast);
  const slow = emaSeries(closes, cfg.mSlow);
  const macdLine = closes.map((_, i) =>
    Number.isFinite(fast[i]) && Number.isFinite(slow[i]) ? fast[i] - slow[i] : NaN,
  );
  const macdSig = emaSeries(macdLine, cfg.mSig);
  const macdHist = macdLine.map((m, i) =>
    Number.isFinite(m) && Number.isFinite(macdSig[i]) ? m - macdSig[i] : NaN,
  );

  const rsi = rsiSeries(closes, cfg.rsiLen);
  const stK = stochKSeries(bars, cfg.stLen, cfg.stSmooth);
  const atr = atrSeries(bars, cfg.atrLen);

  return bars.map((_, i) => ({
    e1: e1[i],
    e2: e2[i],
    e3: e3[i],
    macdLine: macdLine[i],
    macdHist: macdHist[i],
    rsi: rsi[i],
    stK: stK[i],
    atr: atr[i],
  }));
}
