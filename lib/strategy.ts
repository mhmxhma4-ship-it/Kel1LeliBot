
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


export type HybridStrategyInput = { M1: Candle[]; M5: Candle[]; M15: Candle[]; H1: Candle[]; H4?: Candle[]; livePrice?: number };

/** Pullback-first strategy: H1/M15 are soft context filters, not mandatory alignment gates. */
export function analyzeHybridStrategy(input: HybridStrategyInput): StrategyResult {
  for (const frame of ["M1", "M5", "M15", "H1"] as const) {
    if (!Array.isArray(input[frame]) || input[frame].length < 50) {
      throw new Error(`${frame}: Nevojiten te pakten 50 qirinj te mbyllur; u moren ${input[frame]?.length ?? 0}.`);
    }
  }

  const ind = (items: Candle[]) => {
    const closes = items.map((x) => x.close);
    return {
      e9: calculateEMA(closes, 9),
      e21: calculateEMA(closes, 21),
      e50: calculateEMA(closes, 50),
      e200: calculateEMA(closes, 200),
      rsi: calculateRSISeries(closes, 14),
      atr: calculateATR(items, 14),
    };
  };

  const m1 = input.M1, m5 = input.M5, m15 = input.M15, h1 = input.H1, h4 = input.H4 ?? [];
  const a1 = ind(m1), a5 = ind(m5), a15 = ind(m15), ah = ind(h1), a4 = h4.length >= 50 ? ind(h4) : null;
  const n1 = m1.length - 1, n5 = m5.length - 1, n15 = m15.length - 1, nh = h1.length - 1;
  const c1 = m1[n1], prev1 = m1[n1 - 1];
  const c5 = m5[n5], prev5 = m5[n5 - 1];
  const c15 = m15[n15], ch = h1[nh];

  const h9 = ah.e9[nh], h21 = ah.e21[nh], hLong = ah.e200[nh] ?? ah.e50[nh];
  const p9 = a15.e9[n15], p21 = a15.e21[n15], p50 = a15.e50[n15];
  const m9 = a5.e9[n5], m21 = a5.e21[n5], atr = a5.atr[n5];
  const s9 = a1.e9[n1], s21 = a1.e21[n1], rsi1 = a1.rsi[n1], prevRsi1 = a1.rsi[n1 - 1], atr1 = a1.atr[n1];

  if ([h9, h21, hLong, p9, p21, p50, m9, m21, atr, s9, s21, rsi1, prevRsi1, atr1]
    .some((v) => v == null || !Number.isFinite(v)) || !atr || atr <= 0) {
    throw new Error("Indikatoret MT5 nuk jane te plote.");
  }

  const h1Bull = ch.close > hLong! && h9! > h21!;
  const h1Bear = ch.close < hLong! && h9! < h21!;
  const h4Index = h4.length - 1;
  const h4Long = a4 ? (a4.e200[h4Index] ?? a4.e50[h4Index]) : null;
  const h4Bull = !!(a4 && h4Long !== null && h4[h4Index].close > h4Long && a4.e9[h4Index]! > a4.e21[h4Index]!);
  const h4Bear = !!(a4 && h4Long !== null && h4[h4Index].close < h4Long && a4.e9[h4Index]! < a4.e21[h4Index]!);
  const h4Trend = h4Bull ? "BULLISH" as const : h4Bear ? "BEARISH" as const : "NEUTRAL" as const;
  const m15BullVotes = [c15.close > p50!, p9! > p21!, c15.close > p21!].filter(Boolean).length;
  const m15BearVotes = [c15.close < p50!, p9! < p21!, c15.close < p21!].filter(Boolean).length;
  const m15Bull = m15BullVotes >= 2;
  const m15Bear = m15BearVotes >= 2;

  // Volatility regime: avoid dead markets and abnormal volatility spikes.
  const recentAtrValues = a5.atr.slice(Math.max(0, n5 - 20), n5)
    .filter((v): v is number => v !== null && Number.isFinite(v) && v > 0);
  const averageAtr = recentAtrValues.length
    ? recentAtrValues.reduce((sum, value) => sum + value, 0) / recentAtrValues.length
    : atr!;
  const volatilityRatio = averageAtr > 0 ? atr! / averageAtr : 1;
  const compressedEmaRange = Math.abs(m9! - m21!) < atr! * 0.10;
  const recentRange = m5.slice(Math.max(0, n5 - 4), n5)
    .reduce((sum, candle) => sum + candle.high - candle.low, 0) / 4;
  const quietRange = recentRange < atr! * 0.38;
  const noTradeZone = compressedEmaRange && quietRange;
  const volatilityBlocked = volatilityRatio < 0.45 || volatilityRatio > 2.8;

  // Look for a recent return to the EMA9/EMA21 area, then a closed-candle reaction.
  const recentM5 = m5.slice(Math.max(0, n5 - 6), n5);
  const touchedBuyZone = recentM5.some((c) => c.low <= m21! + atr! * 0.30 && c.high >= m9! - atr! * 0.25);
  const touchedSellZone = recentM5.some((c) => c.high >= m21! - atr! * 0.30 && c.low <= m9! + atr! * 0.25);

  const buyM5Reaction = c5.close > m9! && (c5.close > c5.open || c5.close > prev5.close);
  const sellM5Reaction = c5.close < m9! && (c5.close < c5.open || c5.close < prev5.close);

  // M1 early trigger + live Biquote quote: look for an actual micro-break
  // before entry, but reject entries when price has already stretched too far.
  const buyM1Votes = [
    c1.close > s9!,
    c1.close > prev1.close,
    c1.close > c1.open || rsi1! >= 48 && rsi1! > prevRsi1!,
  ].filter(Boolean).length;
  const sellM1Votes = [
    c1.close < s9!,
    c1.close < prev1.close,
    c1.close < c1.open || rsi1! <= 52 && rsi1! < prevRsi1!,
  ].filter(Boolean).length;
  const quote = Number(input.livePrice);
  const hasLiveQuote = Number.isFinite(quote) && quote > 0;
  const microBreakBuffer = Math.max(0.02, atr1! * 0.06);
  const maxChaseDistance = atr1! * 0.65;
  const liveBuyBreak = hasLiveQuote && quote > c1.high + microBreakBuffer;
  const liveSellBreak = hasLiveQuote && quote < c1.low - microBreakBuffer;
  const buyNotChasing = !hasLiveQuote ||
    (quote >= c1.close && quote - c1.close <= maxChaseDistance && quote - s9! <= atr1! * 1.2);
  const sellNotChasing = !hasLiveQuote ||
    (quote <= c1.close && c1.close - quote <= maxChaseDistance && s9! - quote <= atr1! * 1.2);
  const buyM1Ready = hasLiveQuote
    ? buyNotChasing && (buyM1Votes >= 2 || (liveBuyBreak && buyM1Votes >= 1))
    : buyM1Votes >= 2;
  const sellM1Ready = hasLiveQuote
    ? sellNotChasing && (sellM1Votes >= 2 || (liveSellBreak && sellM1Votes >= 1))
    : sellM1Votes >= 2;

  // EARLY ENTRY: nese cmimi ka prekur zonen EMA ne M5 dhe M1 jep
  // dy vota drejtimi + thyerje live, lejo hyrjen para se M5 te mbylle
  // reagimin. Kjo nuk e heq filtrin e trendit te forte kunder.
  const earlyBuyEntry = touchedBuyZone && liveBuyBreak && buyM1Votes >= 2 && buyNotChasing;
  const earlySellEntry = touchedSellZone && liveSellBreak && sellM1Votes >= 2 && sellNotChasing;
  const buyPullback = touchedBuyZone && (buyM5Reaction || earlyBuyEntry);
  const sellPullback = touchedSellZone && (sellM5Reaction || earlySellEntry);
  const buyAllowed = (h1Bull || m15Bull || h4Bull) && !(h1Bear && m15Bear);

  // Smart Money Concepts: use only confirmed, closed M5 candles.
  const smc = analyzeSMC(m5.map((c) => ({
    time: Date.parse(c.datetime), open: c.open, high: c.high,
    low: c.low, close: c.close, volume: c.volume,
  })));
  const recentCutoff = Date.parse(c5.datetime) - 6 * 5 * 60 * 1000;
  const recentEvents = smc.events.filter((event) =>
    event.candleTime >= recentCutoff && event.candleTime <= Date.parse(c5.datetime)
  );
  const recentBullishSweep = recentEvents.some((event) => event.type === "LIQUIDITY_SWEEP_LOW");
  const recentBearishSweep = recentEvents.some((event) => event.type === "LIQUIDITY_SWEEP_HIGH");
  const recentBullishBreak = recentEvents.some((event) =>
    (event.type === "BOS" || event.type === "CHOCH") && event.direction === "BULLISH"
  );
  const recentBearishBreak = recentEvents.some((event) =>
    (event.type === "BOS" || event.type === "CHOCH") && event.direction === "BEARISH"
  );
  const bullishFvgActive = smc.fairValueGaps.some((zone) =>
    zone.type === "BULLISH_FVG" && !zone.mitigated && c5.close >= zone.low && c5.close <= zone.high + atr! * 0.5
  );
  const bearishFvgActive = smc.fairValueGaps.some((zone) =>
    zone.type === "BEARISH_FVG" && !zone.mitigated && c5.close <= zone.high && c5.close >= zone.low - atr! * 0.5
  );
  const bullishOrderBlockActive = smc.orderBlocks.some((zone) =>
    zone.type === "BULLISH_OB" && !zone.mitigated && c5.close >= zone.low && c5.close <= zone.high + atr! * 0.5
  );
  const bearishOrderBlockActive = smc.orderBlocks.some((zone) =>
    zone.type === "BEARISH_OB" && !zone.mitigated && c5.close <= zone.high && c5.close >= zone.low - atr! * 0.5
  );
  const utcHour = new Date(c5.datetime).getUTCHours();
  const session = utcHour >= 7 && utcHour < 12 ? "LONDON" as const
    : utcHour >= 12 && utcHour < 17 ? "NEW_YORK" as const
    : utcHour >= 0 && utcHour < 7 ? "ASIA" as const : "OFF_HOURS" as const;
  const volumeCandles = m5.slice(Math.max(0, n5 - 20), n5);
  const volumeValues = volumeCandles.map((c) => c.volume).filter((v): v is number => Number.isFinite(v) && v! >= 0);
  const recentVolumes = volumeCandles.slice(-5).map((c) => c.volume).filter((v): v is number => Number.isFinite(v) && v! >= 0);
  const averageVolume = volumeValues.length ? volumeValues.reduce((sum, v) => sum + v, 0) / volumeValues.length : null;
  const recentAverageVolume = recentVolumes.length ? recentVolumes.reduce((sum, v) => sum + v, 0) / recentVolumes.length : null;
  const relativeVolume = averageVolume && recentAverageVolume !== null ? Number((recentAverageVolume / averageVolume).toFixed(2)) : null;
  const directionalVolumes = volumeCandles.filter((c) => Number.isFinite(c.volume) && c.volume! > 0);
  const buyVolume = directionalVolumes.filter((c) => c.close > c.open).reduce((sum, c) => sum + (c.volume ?? 0), 0);
  const sellVolume = directionalVolumes.filter((c) => c.close < c.open).reduce((sum, c) => sum + (c.volume ?? 0), 0);
  const volumePressure = !directionalVolumes.length ? "UNAVAILABLE" as const
    : buyVolume > sellVolume * 1.15 ? "BUYERS" as const
    : sellVolume > buyVolume * 1.15 ? "SELLERS" as const : "BALANCED" as const;
  const directionalM1Votes = Math.max(buyM1Votes, sellM1Votes);
  const momentumScore = Math.max(0, Math.min(100,
    directionalM1Votes * 22 +
    (liveBuyBreak || liveSellBreak ? 18 : 0) +
    (relativeVolume !== null && relativeVolume >= 1.2 ? 12 : 0) +
    (Math.abs(rsi1! - 50) >= 8 ? 10 : 0) +
    (h1Bull || h1Bear ? 8 : 0) +
    (m15Bull || m15Bear ? 8 : 0)
  ));
  const marketContext = {
    structure: smc.structure,
    recentBullishSweep, recentBearishSweep, recentBullishBreak, recentBearishBreak,
    bullishFvgActive, bearishFvgActive, bullishOrderBlockActive, bearishOrderBlockActive,
    session, h4Trend, volumePressure, relativeVolume,
    volatilityRatio: roundIndicator(volatilityRatio), momentumScore, noTradeZone,
  };
  const sellAllowed = (h1Bear || m15Bear || h4Bear) && !(h1Bull && m15Bull);

  const buySmartMoneyConfirmed = recentBullishSweep || recentBullishBreak || bullishFvgActive || bullishOrderBlockActive;
  const sellSmartMoneyConfirmed = recentBearishSweep || recentBearishBreak || bearishFvgActive || bearishOrderBlockActive;

  let signal: TradeSignal = "WAIT";
  let confidence = 0;
  let setup = "WAIT: Po pritet rikthimi te EMA dhe reagimi i qiririt te mbyllur.";

  if (!volatilityBlocked && !noTradeZone && buyPullback && buyM1Ready && buyAllowed && buySmartMoneyConfirmed && !(sellPullback && sellM1Ready && sellAllowed)) {
    signal = "BUY";
    const smartVotes = [recentBullishSweep, recentBullishBreak, bullishFvgActive, bullishOrderBlockActive].filter(Boolean).length;
    confidence = Math.min(96, (earlyBuyEntry && !buyM5Reaction ? 66 : 72) + (h1Bull ? 3 : 0) + (h4Bull ? 3 : 0) + (m15Bull ? 2 : 0) + (buyM1Votes === 3 ? 4 : 0) + Math.min(8, smartVotes * 2) + (volumePressure === "BUYERS" ? 2 : 0) + (session === "LONDON" || session === "NEW_YORK" ? 1 : 0) + Math.round(momentumScore * 0.06));
    setup = `${earlyBuyEntry && !buyM5Reaction ? "EARLY BUY" : "Pullback bullish"}: ${earlyBuyEntry && !buyM5Reaction ? "M5 preku zonen EMA; M1 dha konfirmim te hershem" : "M5 reagoi nga zona EMA"}; M1 ${buyM1Votes}/3${liveBuyBreak ? ", live micro-break BUY" : ""}; quote ${hasLiveQuote ? "konfirmon drejtimin" : "pa live quote"}; SMC ${smartVotes}/4; H4 ${h4Trend}; volume ${volumePressure}`;
  } else if (!volatilityBlocked && !noTradeZone && sellPullback && sellM1Ready && sellAllowed && sellSmartMoneyConfirmed) {
    signal = "SELL";
    const smartVotes = [recentBearishSweep, recentBearishBreak, bearishFvgActive, bearishOrderBlockActive].filter(Boolean).length;
    confidence = Math.min(96, (earlySellEntry && !sellM5Reaction ? 66 : 72) + (h1Bear ? 3 : 0) + (h4Bear ? 3 : 0) + (m15Bear ? 2 : 0) + (sellM1Votes === 3 ? 4 : 0) + Math.min(8, smartVotes * 2) + (volumePressure === "SELLERS" ? 2 : 0) + (session === "LONDON" || session === "NEW_YORK" ? 1 : 0) + Math.round(momentumScore * 0.06));
    setup = `${earlySellEntry && !sellM5Reaction ? "EARLY SELL" : "Pullback bearish"}: ${earlySellEntry && !sellM5Reaction ? "M5 preku zonen EMA; M1 dha konfirmim te hershem" : "M5 reagoi nga zona EMA"}; M1 ${sellM1Votes}/3${liveSellBreak ? ", live micro-break SELL" : ""}; quote ${hasLiveQuote ? "konfirmon drejtimin" : "pa live quote"}; SMC ${smartVotes}/4; H4 ${h4Trend}; volume ${volumePressure}`;
  } else if (volatilityBlocked) {
    setup = `WAIT: Volatility filter aktiv (${volatilityRatio.toFixed(2)}x mesatarja); shmanget tregu shume i qete ose levizja ekstreme.`;
  } else if (noTradeZone) {
    setup = "WAIT: No-Trade Zone; EMA-t jane te ngjeshura dhe tregu eshte ne range.";
  } else if (buyPullback && !buyAllowed) {
    setup = "WAIT: H1 dhe M15 jane fuqishem bearish; shmanget BUY kunder trendit.";
  } else if (sellPullback && !sellAllowed) {
    setup = "WAIT: H1 dhe M15 jane fuqishem bullish; shmanget SELL kunder trendit.";
  } else if (buyPullback || sellPullback) {
    setup = hasLiveQuote && ((buyPullback && !buyNotChasing) || (sellPullback && !sellNotChasing))
      ? "WAIT: Cmimi eshte zgjatur shume nga pika e fundit M1; nuk ndiqet levizja me vonese."
      : "WAIT: Pullback u formua, por M1/live quote ende nuk konfirmon nisjen e levizjes.";
  }

  const distance = atr * 1.5;
  const direction = signal === "BUY" ? 1 : signal === "SELL" ? -1 : 0;
  const entry = c5.close;
  const sl = direction ? roundPrice(entry - direction * distance) : null;
  const tp1 = direction ? roundPrice(entry + direction * distance) : null;
  const dynamicRewardMultiple = 3;
  const tp2 = direction ? roundPrice(entry + direction * distance * dynamicRewardMultiple) : null;

  return {
    signal,
    action: signal,
    price: roundPrice(entry),
    confidence,
    stopLoss: sl,
    takeProfit1: tp1,
    takeProfit2: tp2,
    takeProfit: tp2,
    riskReward: direction ? 3 : 0,
    rsi: roundIndicator(a5.rsi[n5]),
    ema9: roundIndicator(m9),
    ema21: roundIndicator(m21),
    ema50: roundIndicator(a5.e50[n5]),
    ema200: roundIndicator(a5.e200[n5]),
    atr: roundIndicator(atr),
    reason: signal === "WAIT"
      ? setup
      : `${signal}: ${setup}; H1/M15 kontekst; momentum ${momentumScore}/100; SL=1.5 ATR, TP1=1R, TP2=3R.`,
    timestamp: c5.datetime,
    signalAt: (_index: number) => signal,
    marketContext,
  };
}
