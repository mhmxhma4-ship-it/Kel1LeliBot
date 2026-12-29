
import { analyzeSMC } from "@/lib/smc";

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
  ema50: number | null;
  ema200: number | null;
  atr: number | null;
  reason: string;
  timestamp: string;
  signalAt: (index: number) => TradeSignal;
  marketContext?: {
    structure: "BULLISH" | "BEARISH" | "RANGE";
    recentBullishSweep: boolean;
    recentBearishSweep: boolean;
    recentBullishBreak: boolean;
    recentBearishBreak: boolean;
    bullishFvgActive: boolean;
    bearishFvgActive: boolean;
    bullishOrderBlockActive: boolean;
    bearishOrderBlockActive: boolean;
    session: "LONDON" | "NEW_YORK" | "ASIA" | "OFF_HOURS";
    h4Trend: "BULLISH" | "BEARISH" | "NEUTRAL";
    volumePressure: "BUYERS" | "SELLERS" | "BALANCED" | "UNAVAILABLE";
    relativeVolume: number | null;
    volatilityRatio: number | null;
    momentumScore: number;
    noTradeZone: boolean;
  };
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
  if (candles.length < 50) {
    throw new Error(
      `Nuk ka mjaft qirinj per strategjine. U moren ${candles.length}; duhen te pakten 50.`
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
    if (!Number.isInteger(index) || index < 49 || index >= candles.length) {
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
    ema50: roundIndicator(ema50Series[lastIndex]),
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


export type HybridStrategyInput = {
  M1: Candle[];
  M5: Candle[];
  M15: Candle[];
  H1: Candle[];
  H4?: Candle[];
  livePrice?: number;
};

/** MADARA MICRO-SCALP GOLD: M1 trigger with M5 direction confirmation. */
export function analyzeHybridStrategy(input: HybridStrategyInput): StrategyResult {
  for (const frame of ["M1", "M5"] as const) {
    const candles = input[frame];
    if (!Array.isArray(candles) || candles.length < 60) {
      throw new Error(frame + ": Nevojiten te pakten 60 qirinj te mbyllur; u moren " + (candles?.length ?? 0) + ".");
    }
  }

  const m1 = input.M1, m5 = input.M5;
  const n1 = m1.length - 1, n5 = m5.length - 1;
  const c1 = m1[n1], p1 = m1[n1 - 1], c5 = m5[n5], p5 = m5[n5 - 1];
  const closes1 = m1.map((c) => c.close), closes5 = m5.map((c) => c.close);
  const e9_1 = calculateEMA(closes1, 9), e21_1 = calculateEMA(closes1, 21);
  const e9_5 = calculateEMA(closes5, 9), e21_5 = calculateEMA(closes5, 21), e50_5 = calculateEMA(closes5, 50);
  const rsi1 = calculateRSISeries(closes1, 14), rsi5 = calculateRSISeries(closes5, 14);
  const atr1 = calculateATR(m1, 14), atr5 = calculateATR(m5, 14);
  const fast = e9_1[n1], slow = e21_1[n1], fast5 = e9_5[n5], slow5 = e21_5[n5], trend50 = e50_5[n5];
  const momentum = rsi1[n1], priorMomentum = rsi1[n1 - 1], m5Momentum = rsi5[n5];
  const volatility = atr1[n1], m5Volatility = atr5[n5];

  if ([fast, slow, fast5, slow5, trend50, momentum, priorMomentum, m5Momentum, volatility, m5Volatility]
    .some((v) => v == null || !Number.isFinite(v)) || !volatility || volatility <= 0 || !m5Volatility || m5Volatility <= 0) {
    throw new Error("Indikatoret M1/M5 nuk jane te plote.");
  }

  const quote = Number(input.livePrice);
  const hasQuote = Number.isFinite(quote) && quote > 0;
  const entry = hasQuote ? quote : c1.close;

  // Higher timeframes no longer block a valid short M1/M5 scalp setup.
  const bullishM5 = fast5! > slow5! && (c5.close >= trend50! || c5.close > p5.close) && m5Momentum! >= 48;
  const bearishM5 = fast5! < slow5! && (c5.close <= trend50! || c5.close < p5.close) && m5Momentum! <= 52;
  const touchedBuy = m1.slice(Math.max(0, n1 - 3), n1).some(
    (c) => c.low <= slow! + volatility! * 0.25 && c.high >= fast! - volatility! * 0.20
  );
  const touchedSell = m1.slice(Math.max(0, n1 - 3), n1).some(
    (c) => c.high >= slow! - volatility! * 0.25 && c.low <= fast! + volatility! * 0.20
  );
  const bullishCandle = c1.close > c1.open || c1.close > p1.close;
  const bearishCandle = c1.close < c1.open || c1.close < p1.close;
  const buyMomentum = momentum! >= 49 && momentum! > priorMomentum!;
  const sellMomentum = momentum! <= 51 && momentum! < priorMomentum!;
  const buyTrigger = bullishM5 && fast! >= slow! && c1.close > fast! && bullishCandle && buyMomentum && (touchedBuy || c1.close > p1.high);
  const sellTrigger = bearishM5 && fast! <= slow! && c1.close < fast! && bearishCandle && sellMomentum && (touchedSell || c1.close < p1.low);

  const candleRange = c1.high - c1.low;
  const normalRange = candleRange <= volatility! * 2.2;
  const notChasingBuy = !hasQuote || (quote >= c1.close && quote - c1.close <= volatility! * 0.45);
  const notChasingSell = !hasQuote || (quote <= c1.close && c1.close - quote <= volatility! * 0.45);
  const recentAtr = atr1.slice(Math.max(0, n1 - 20), n1).filter((v): v is number => v !== null && Number.isFinite(v) && v > 0);
  const averageAtr = recentAtr.length ? recentAtr.reduce((sum, v) => sum + v, 0) / recentAtr.length : volatility!;
  const volatilityRatio = averageAtr > 0 ? volatility! / averageAtr : 1;
  const tooQuiet = volatility! < m5Volatility! * 0.025;
  const volatilityBlocked = volatilityRatio > 2.8 || tooQuiet;

  let signal: TradeSignal = "WAIT";
  let confidence = 0;
  let reason = "WAIT: Po pritet nje levizje e vogel me konfirmim M1 dhe drejtim M5.";
  if (!volatilityBlocked && normalRange && buyTrigger && notChasingBuy && !sellTrigger) {
    signal = "BUY";
    confidence = Math.min(88, 62 + (touchedBuy ? 6 : 0) + (momentum! >= 54 ? 5 : 0) + (m5Momentum! >= 55 ? 5 : 0) + (fast5! > slow5! && c5.close > trend50! ? 4 : 0));
    reason = "BUY MICRO-SCALP: M5 bullish, M1 rikthim mbi EMA9/21 dhe RSI ne rritje (" + roundIndicator(momentum) + ").";
  } else if (!volatilityBlocked && normalRange && sellTrigger && notChasingSell && !buyTrigger) {
    signal = "SELL";
    confidence = Math.min(88, 62 + (touchedSell ? 6 : 0) + (momentum! <= 46 ? 5 : 0) + (m5Momentum! <= 45 ? 5 : 0) + (fast5! < slow5! && c5.close < trend50! ? 4 : 0));
    reason = "SELL MICRO-SCALP: M5 bearish, M1 rikthim nen EMA9/21 dhe RSI ne renie (" + roundIndicator(momentum) + ").";
  } else if (volatilityBlocked) {
    reason = "WAIT: Volatiliteti M1 nuk eshte i pershtatshem per scalp.";
  } else if (!normalRange) {
    reason = "WAIT: Qiriu M1 eshte shume i madh; shmanget hyrja pas levizjes.";
  } else if ((buyTrigger && !notChasingBuy) || (sellTrigger && !notChasingSell)) {
    reason = "WAIT: Cmimi eshte larguar nga hyrja; nuk ndiqet sinjali me vonese.";
  }

  // Compact ATR targets. Broker spread, commission and minimum-stop rules
  // must still be checked by the execution layer before an order is sent.
  const direction = signal === "BUY" ? 1 : signal === "SELL" ? -1 : 0;
  const stopDistance = Math.max(volatility! * 0.85, 0.02);
  const target1Distance = Math.max(volatility! * 0.55, 0.02);
  const target2Distance = Math.max(volatility! * 0.90, 0.03);
  const stopLoss = direction ? roundPrice(entry - direction * stopDistance) : null;
  const takeProfit1 = direction ? roundPrice(entry + direction * target1Distance) : null;
  const takeProfit2 = direction ? roundPrice(entry + direction * target2Distance) : null;

  const smc = analyzeSMC(m5.map((c) => ({ time: Date.parse(c.datetime), open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume })));
  const lastTime = Date.parse(c5.datetime), cutoff = lastTime - 6 * 5 * 60 * 1000;
  const recentEvents = smc.events.filter((event) => event.candleTime >= cutoff && event.candleTime <= lastTime);
  const recentBullishSweep = recentEvents.some((e) => e.type === "LIQUIDITY_SWEEP_LOW");
  const recentBearishSweep = recentEvents.some((e) => e.type === "LIQUIDITY_SWEEP_HIGH");
  const recentBullishBreak = recentEvents.some((e) => (e.type === "BOS" || e.type === "CHOCH") && e.direction === "BULLISH");
  const recentBearishBreak = recentEvents.some((e) => (e.type === "BOS" || e.type === "CHOCH") && e.direction === "BEARISH");
  const bullishFvgActive = smc.fairValueGaps.some((z) => z.type === "BULLISH_FVG" && !z.mitigated && c5.close >= z.low && c5.close <= z.high + m5Volatility! * 0.5);
  const bearishFvgActive = smc.fairValueGaps.some((z) => z.type === "BEARISH_FVG" && !z.mitigated && c5.close <= z.high && c5.close >= z.low - m5Volatility! * 0.5);
  const bullishOrderBlockActive = smc.orderBlocks.some((z) => z.type === "BULLISH_OB" && !z.mitigated && c5.close >= z.low && c5.close <= z.high + m5Volatility! * 0.5);
  const bearishOrderBlockActive = smc.orderBlocks.some((z) => z.type === "BEARISH_OB" && !z.mitigated && c5.close <= z.high && c5.close >= z.low - m5Volatility! * 0.5);
  const utcHour = new Date(c1.datetime).getUTCHours();
  const session = utcHour >= 7 && utcHour < 12 ? "LONDON" as const : utcHour >= 12 && utcHour < 17 ? "NEW_YORK" as const : utcHour >= 0 && utcHour < 7 ? "ASIA" as const : "OFF_HOURS" as const;
  const volumeBars = m1.slice(Math.max(0, n1 - 20), n1).filter((c) => Number.isFinite(c.volume) && (c.volume ?? 0) > 0);
  const buyVolume = volumeBars.filter((c) => c.close > c.open).reduce((sum, c) => sum + (c.volume ?? 0), 0);
  const sellVolume = volumeBars.filter((c) => c.close < c.open).reduce((sum, c) => sum + (c.volume ?? 0), 0);
  const volumePressure = !volumeBars.length ? "UNAVAILABLE" as const : buyVolume > sellVolume * 1.15 ? "BUYERS" as const : sellVolume > buyVolume * 1.15 ? "SELLERS" as const : "BALANCED" as const;
  const avgVolume = volumeBars.length ? volumeBars.reduce((sum, c) => sum + (c.volume ?? 0), 0) / volumeBars.length : null;
  const recentVolume = volumeBars.slice(-5);
  const relativeVolume = avgVolume && recentVolume.length ? Number((recentVolume.reduce((sum, c) => sum + (c.volume ?? 0), 0) / recentVolume.length / avgVolume).toFixed(2)) : null;
  const h4 = input.H4 ?? [];
  const h4Trend = h4.length >= 50 ? (() => {
    const values = h4.map((c) => c.close);
    const e9 = calculateEMA(values, 9).at(-1), e21 = calculateEMA(values, 21).at(-1);
    return e9 != null && e21 != null && e9 > e21 ? "BULLISH" as const : e9 != null && e21 != null && e9 < e21 ? "BEARISH" as const : "NEUTRAL" as const;
  })() : "NEUTRAL" as const;
  const momentumScore = Math.max(0, Math.min(100,
    (bullishM5 || bearishM5 ? 35 : 0) + (buyMomentum || sellMomentum ? 25 : 0) +
    (touchedBuy || touchedSell ? 15 : 0) + (relativeVolume !== null && relativeVolume >= 1.1 ? 10 : 0) +
    (Math.abs(momentum! - 50) >= 5 ? 10 : 0) + (recentBullishBreak || recentBearishBreak || recentBullishSweep || recentBearishSweep ? 5 : 0)
  ));
  const marketContext = {
    structure: smc.structure, recentBullishSweep, recentBearishSweep, recentBullishBreak, recentBearishBreak,
    bullishFvgActive, bearishFvgActive, bullishOrderBlockActive, bearishOrderBlockActive,
    session, h4Trend, volumePressure, relativeVolume, volatilityRatio: roundIndicator(volatilityRatio),
    momentumScore, noTradeZone: tooQuiet || volatilityBlocked,
  };

  return {
    signal, action: signal, price: roundPrice(entry), confidence, stopLoss, takeProfit1, takeProfit2,
    takeProfit: takeProfit2, riskReward: direction ? Number((target2Distance / stopDistance).toFixed(2)) : 0,
    rsi: roundIndicator(momentum), ema9: roundIndicator(fast), ema21: roundIndicator(slow),
    ema50: roundIndicator(trend50), ema200: roundIndicator(calculateEMA(closes5, 200)[n5]),
    atr: roundIndicator(volatility), reason, timestamp: c1.datetime,
    signalAt: (_index: number) => signal, marketContext,
  };
}
