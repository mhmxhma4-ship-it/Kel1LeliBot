
export type Candle = {
  datetime: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
};

export type TradeSignal = "BUY" | "SELL" | "WAIT";

export type StrategyResult = {
  signal: TradeSignal;
  action: TradeSignal;
  price: number;
  confidence: number;
  stopLoss: number | null;
  takeProfit1: number | null;
  takeProfit2: number | null;
  /** Backward compatibility: takeProfit eshte i njejte me TP2. */
  takeProfit: number | null;
  riskReward: number;
  rsi: number | null;
  ema9: number | null;
  ema21: number | null;
  ema200: number | null;
  atr: number | null;
  reason: string;
  timestamp: string;
  signalAt: (index: number) => TradeSignal;
};

const isValidNumber = (value: number) => Number.isFinite(value);

function roundPrice(value: number): number {
  return Number(value.toFixed(2));
}

function roundIndicator(value: number | null): number | null {
  return value !== null && Number.isFinite(value)
    ? Number(value.toFixed(2))
    : null;
}

export function calculateEMA(
  values: number[],
  period: number
): (number | null)[] {
  const result: (number | null)[] = Array(values.length).fill(null);

  if (
    !Number.isInteger(period) ||
    period < 1 ||
    values.length < period ||
    values.some((value) => !isValidNumber(value))
  ) {
    return result;
  }

  const multiplier = 2 / (period + 1);
  let sum = 0;

  for (let i = 0; i < period; i++) {
    sum += values[i];
  }

  let previousEMA = sum / period;
  result[period - 1] = previousEMA;

  for (let i = period; i < values.length; i++) {
    previousEMA =
      values[i] * multiplier + previousEMA * (1 - multiplier);
    result[i] = previousEMA;
  }

  return result;
}

export function calculateRSISeries(
  values: number[],
  period = 14
): (number | null)[] {
  const result: (number | null)[] = Array(values.length).fill(null);

  if (
    !Number.isInteger(period) ||
    period < 1 ||
    values.length <= period ||
    values.some((value) => !isValidNumber(value))
  ) {
    return result;
  }

  let averageGain = 0;
  let averageLoss = 0;

  for (let i = 1; i <= period; i++) {
    const change = values[i] - values[i - 1];
    averageGain += Math.max(change, 0);
    averageLoss += Math.max(-change, 0);
  }

  averageGain /= period;
  averageLoss /= period;

  const getRSI = (gain: number, loss: number): number => {
    if (gain === 0 && loss === 0) return 50;
    if (loss === 0) return 100;
    if (gain === 0) return 0;

    const rs = gain / loss;
    return 100 - 100 / (1 + rs);
  };

  result[period] = getRSI(averageGain, averageLoss);

  for (let i = period + 1; i < values.length; i++) {
    const change = values[i] - values[i - 1];

    averageGain =
      (averageGain * (period - 1) + Math.max(change, 0)) / period;

    averageLoss =
      (averageLoss * (period - 1) + Math.max(-change, 0)) / period;

    result[i] = getRSI(averageGain, averageLoss);
  }

  return result;
}

export function calculateATR(
  candles: Candle[],
  period = 14
): (number | null)[] {
  const result: (number | null)[] = Array(candles.length).fill(null);

  if (
    !Number.isInteger(period) ||
    period < 1 ||
    candles.length < period ||
    candles.some(
      (candle) =>
        !Number.isFinite(candle.high) ||
        !Number.isFinite(candle.low) ||
        !Number.isFinite(candle.close)
    )
  ) {
    return result;
  }

  const trueRanges = candles.map((candle, index) => {
    const previousClose =
      index > 0 ? candles[index - 1].close : candle.close;

    return Math.max(
      candle.high - candle.low,
      Math.abs(candle.high - previousClose),
      Math.abs(candle.low - previousClose)
    );
  });

  let atr = 0;

  for (let i = 0; i < period; i++) {
    atr += trueRanges[i];
  }

  atr /= period;
  result[period - 1] = atr;

  for (let i = period; i < candles.length; i++) {
    atr = (atr * (period - 1) + trueRanges[i]) / period;
    result[i] = atr;
  }

  return result;
}

export function parseCandles(values: unknown): Candle[] {
  if (!Array.isArray(values)) {
    throw new Error(
      "Te dhenat e qirinjve nga Twelve Data nuk jane valide."
    );
  }

  const candles: Candle[] = [];

  for (const item of values) {
    if (!item || typeof item !== "object") continue;

    const row = item as Record<string, unknown>;
    const datetime = String(row.datetime ?? "");
    const open = Number(row.open);
    const high = Number(row.high);
    const low = Number(row.low);
    const close = Number(row.close);

    const valid =
      datetime.length > 0 &&
      Number.isFinite(Date.parse(datetime)) &&
      Number.isFinite(open) &&
      Number.isFinite(high) &&
      Number.isFinite(low) &&
      Number.isFinite(close) &&
      open > 0 &&
      high > 0 &&
      low > 0 &&
      close > 0 &&
      high >= low &&
      high >= open &&
      high >= close &&
      low <= open &&
      low <= close;

    if (!valid) continue;

    const volume = Number(row.volume);

    candles.push({
      datetime,
      open,
      high,
      low,
      close,
      ...(Number.isFinite(volume) && volume >= 0 ? { volume } : {}),
    });
  }

  candles.sort(
    (a, b) => Date.parse(a.datetime) - Date.parse(b.datetime)
  );

  const uniqueCandles: Candle[] = [];
  const seen = new Set<string>();

  for (const candle of candles) {
    if (seen.has(candle.datetime)) continue;

    seen.add(candle.datetime);
    uniqueCandles.push(candle);
  }

  return uniqueCandles;
}

export function analyzeCandles(candles: Candle[]): StrategyResult {
  if (candles.length < 220) {
    throw new Error(
      `Nuk ka mjaft qirinj per strategjine. U moren ${candles.length}; duhen te pakten 220.`
    );
  }

  const closes = candles.map((candle) => candle.close);

  const ema9Series = calculateEMA(closes, 9);
  const ema21Series = calculateEMA(closes, 21);
  const ema50Series = calculateEMA(closes, 50);
  const ema12Series = calculateEMA(closes, 12);
  const ema26Series = calculateEMA(closes, 26);
  const ema200Series = calculateEMA(closes, 200);
  const rsiSeries = calculateRSISeries(closes, 14);
  const atrSeries = calculateATR(candles, 14);

  const macdSeries: (number | null)[] = closes.map((_, index) => {
    const fast = ema12Series[index];
    const slow = ema26Series[index];

    return fast !== null && slow !== null ? fast - slow : null;
  });

  const validMacd = macdSeries.filter(
    (value): value is number => value !== null
  );

  const macdSignalValues = calculateEMA(validMacd, 9);
  const macdSignalSeries: (number | null)[] = Array(candles.length).fill(null);

  let validIndex = 0;

  for (let i = 0; i < macdSeries.length; i++) {
    if (macdSeries[i] === null) continue;

    macdSignalSeries[i] = macdSignalValues[validIndex];
    validIndex++;
  }

  function getAverageRange(
    index: number,
    period: number
  ): number | null {
    if (index - period + 1 < 0) return null;

    let total = 0;

    for (let i = index - period + 1; i <= index; i++) {
      total += candles[i].high - candles[i].low;
    }

    return total / period;
  }

  function signalAt(index: number): TradeSignal {
    if (!Number.isInteger(index) || index < 205 || index >= candles.length) {
      return "WAIT";
    }

    const candle = candles[index];
    const previousCandle = candles[index - 1];
    const ema9 = ema9Series[index];
    const ema21 = ema21Series[index];
    const ema50 = ema50Series[index];
    const atr = atrSeries[index];

    if (ema9 === null || ema21 === null || ema50 === null || atr === null || atr <= 0) {
      return "WAIT";
    }

    const rsi = rsiSeries[index];
    const macd = macdSeries[index];
    const macdSignal = macdSignalSeries[index];

    if (rsi === null || macd === null || macdSignal === null) {
      return "WAIT";
    }

    // M5 trigger: momentum votes plus RSI/MACD confirmation.
    const buyVotes = [
      ema9 > ema21,
      candle.close > ema50,
      candle.close > previousCandle.close,
    ].filter(Boolean).length;

    const sellVotes = [
      ema9 < ema21,
      candle.close < ema50,
      candle.close < previousCandle.close,
    ].filter(Boolean).length;

    const bullishMomentum = rsi >= 52 && macd > macdSignal;
    const bearishMomentum = rsi <= 48 && macd < macdSignal;

    if (buyVotes >= 2 && buyVotes > sellVotes && bullishMomentum) {
      return "BUY";
    }
    if (sellVotes >= 2 && sellVotes > buyVotes && bearishMomentum) {
      return "SELL";
    }

    return "WAIT";
  }

  const lastIndex = candles.length - 1;
  const lastCandle = candles[lastIndex];

  const ema9 = ema9Series[lastIndex];
  const ema21 = ema21Series[lastIndex];
  const ema200 = ema200Series[lastIndex];
  const rsi = rsiSeries[lastIndex];
  const atr = atrSeries[lastIndex];

  const signal = signalAt(lastIndex);

  let confidence = 0;
  let reason = "WAIT: Tregu nuk ka ende drejtim te qarte ne M5.";

  if (signal !== "WAIT") {
    const previousCandle = candles[lastIndex - 1];
    const ema50 = ema50Series[lastIndex];

    const votes = signal === "BUY"
      ? [
          ema9 !== null && ema21 !== null && ema9 > ema21,
          ema50 !== null && lastCandle.close > ema50,
          lastCandle.close > previousCandle.close,
        ]
      : [
          ema9 !== null && ema21 !== null && ema9 < ema21,
          ema50 !== null && lastCandle.close < ema50,
          lastCandle.close < previousCandle.close,
        ];

    const voteCount = votes.filter(Boolean).length;
    const momentumConfirmed = signal === "BUY"
      ? (rsi ?? 0) >= 52
      : (rsi ?? 100) <= 48;
    confidence = Math.min(90, 55 + voteCount * 5 + (momentumConfirmed ? 10 : 0));
    reason =
      `${signal}: M5 konfirmon ${voteCount}/3 kushte momentum, RSI ${roundIndicator(rsi) ?? "N/A"} dhe MACD ne drejtimin e sinjalit.`;
  }

  // Hyrja merret nga mbyllja e qiririt te fundit.
  // Rreziku fillestar = 1.5 x ATR.
  // TP1 = 1R, TP2 = 2R.
  const stopDistance =
    atr !== null && atr > 0 ? atr * 1.5 : null;

  const entryPrice = lastCandle.close;
  let stopLoss: number | null = null;
  let takeProfit1: number | null = null;
  let takeProfit2: number | null = null;

  if (signal !== "WAIT" && stopDistance !== null) {
    const direction = signal === "BUY" ? 1 : -1;

    stopLoss = roundPrice(entryPrice - direction * stopDistance);
    takeProfit1 = roundPrice(entryPrice + direction * stopDistance);
    takeProfit2 = roundPrice(entryPrice + direction * stopDistance * 2);
  }

  return {
    signal,
    action: signal,
    price: roundPrice(entryPrice),
    confidence,
    stopLoss,
    takeProfit1,
    takeProfit2,
    // Mban kompatibilitet me kodin e vjeter qe lexon takeProfit.
    takeProfit: takeProfit2,
    riskReward:
      stopLoss !== null && takeProfit2 !== null ? 2 : 0,
    rsi: roundIndicator(rsi),
    ema9: roundIndicator(ema9),
    ema21: roundIndicator(ema21),
    ema200: roundIndicator(ema200),
    atr: roundIndicator(atr),
    reason:
      signal === "WAIT"
        ? reason
        : `${reason} TP1 = 1R, TP2 = 2R, SL = 1.5 x ATR.`,
    timestamp: lastCandle.datetime,
    signalAt,
  };
}


export type HybridStrategyInput = { M1: Candle[]; M5: Candle[]; M15: Candle[]; H1: Candle[] };

/** H1 direction + M15 confirmation + M5 pullback/breakout + M1 momentum. */
export function analyzeHybridStrategy(input: HybridStrategyInput): StrategyResult {
  for (const frame of ["M1", "M5", "M15", "H1"] as const) {
    if (!Array.isArray(input[frame]) || input[frame].length < 220) {
      throw new Error(`${frame}: Nevojiten 220 qirinj te mbyllur; u moren ${input[frame]?.length ?? 0}.`);
    }
  }
  const ind = (items: Candle[]) => {
    const c = items.map(x => x.close);
    return { e9: calculateEMA(c,9), e21: calculateEMA(c,21), e50: calculateEMA(c,50),
      e200: calculateEMA(c,200), rsi: calculateRSISeries(c,14), atr: calculateATR(items,14) };
  };
  const m1=input.M1, m5=input.M5, m15=input.M15, h1=input.H1;
  const a1=ind(m1), a5=ind(m5), a15=ind(m15), ah=ind(h1);
  const n1=m1.length-1, n5=m5.length-1, n15=m15.length-1, nh=h1.length-1;
  const c1=m1[n1], c5=m5[n5], c15=m15[n15], ch=h1[nh];
  const [h9,h21,h200]=[ah.e9[nh],ah.e21[nh],ah.e200[nh]];
  const [p9,p21,p50]=[a15.e9[n15],a15.e21[n15],a15.e50[n15]];
  const [m9,m21,atr]=[a5.e9[n5],a5.e21[n5],a5.atr[n5]];
  const [s9,s21,rsi1]=[a1.e9[n1],a1.e21[n1],a1.rsi[n1]];
  if ([h9,h21,h200,p9,p21,p50,m9,m21,atr,s9,s21,rsi1].some(v=>v==null || !Number.isFinite(v)) || !atr || atr<=0)
    throw new Error("Indikatoret MT5 nuk jane te plote.");
  const h1Dir: 1|-1|0 = ch.close>h200! && h9!>h21! ? 1 : ch.close<h200! && h9!<h21! ? -1 : 0;
  const m15Buy=c15.close>p50! && p9!>p21!, m15Sell=c15.close<p50! && p9!<p21!;
  const prior=m5.slice(Math.max(0,n5-12),n5);
  const priorHigh=Math.max(...prior.map(x=>x.high)), priorLow=Math.min(...prior.map(x=>x.low));
  const body=Math.abs(c5.close-c5.open);
  const touchedBuy=m5.slice(Math.max(0,n5-4),n5).some(x=>x.low<=m21!+atr*0.2);
  const touchedSell=m5.slice(Math.max(0,n5-4),n5).some(x=>x.high>=m21!-atr*0.2);
  const buyPull=touchedBuy && c5.close>m9! && c5.close>c5.open;
  const sellPull=touchedSell && c5.close<m9! && c5.close<c5.open;
  const buyBreak=c5.close>priorHigh && c5.close>m9! && c5.close>m21! && body>=atr*0.25;
  const sellBreak=c5.close<priorLow && c5.close<m9! && c5.close<m21! && body>=atr*0.25;
  const m1Buy=c1.close>s9! && s9!>s21! && rsi1!>=50 && rsi1!<=75;
  const m1Sell=c1.close<s9! && s9!<s21! && rsi1!<=50 && rsi1!>=25;
  let signal: TradeSignal="WAIT", confidence=0, setup="WAIT: Nuk ka ende setup te vlefshem.";
  if(h1Dir===1 && m15Buy && m1Buy && (buyPull||buyBreak)){
    signal="BUY"; setup=buyBreak?"Breakout bullish M5":"Pullback bullish M5"; confidence=buyBreak?87:85;
  } else if(h1Dir===-1 && m15Sell && m1Sell && (sellPull||sellBreak)){
    signal="SELL"; setup=sellBreak?"Breakout bearish M5":"Pullback bearish M5"; confidence=sellBreak?87:85;
  } else if(h1Dir===0) setup="WAIT: H1 nuk ka drejtim te qarte.";
  else if(h1Dir===1 && !m15Buy) setup="WAIT: M15 nuk konfirmon trendin bullish te H1.";
  else if(h1Dir===-1 && !m15Sell) setup="WAIT: M15 nuk konfirmon trendin bearish te H1.";
  else if(h1Dir===1 && !m1Buy) setup="WAIT: M1 nuk konfirmon momentumin BUY.";
  else if(h1Dir===-1 && !m1Sell) setup="WAIT: M1 nuk konfirmon momentumin SELL.";
  const distance=atr*1.5, direction=signal==="BUY"?1:signal==="SELL"?-1:0, entry=c5.close;
  const sl=direction?roundPrice(entry-direction*distance):null;
  const tp1=direction?roundPrice(entry+direction*distance):null;
  const tp2=direction?roundPrice(entry+direction*distance*2):null;
  return {signal,action:signal,price:roundPrice(entry),confidence,stopLoss:sl,takeProfit1:tp1,takeProfit2:tp2,
    takeProfit:tp2,riskReward:direction?2:0,rsi:roundIndicator(a5.rsi[n5]),ema9:roundIndicator(m9),
    ema21:roundIndicator(m21),ema200:roundIndicator(a5.e200[n5]),atr:roundIndicator(atr),
    reason:signal==="WAIT"?setup:`${signal}: ${setup}; H1 drejtimi, M15 konfirmimi, M5 setup dhe M1 momentum. SL=1.5 ATR, TP1=1R, TP2=2R.`,
    timestamp:c5.datetime,signalAt:(_index:number)=>signal};
}
