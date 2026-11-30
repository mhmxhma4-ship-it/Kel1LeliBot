
import {
  Candle,
  TradeSignal,
  StrategyResult,
  analyzeCandles,
} from "./strategy";

export type Timeframe = "M5" | "M15" | "H1" | "H4";

export type TimeframeInput = {
  M5: Candle[];
  M15: Candle[];
  H1: Candle[];
  H4: Candle[];
};

export type TimeframeResult = {
  timeframe: Timeframe;
  signal: TradeSignal;
  price: number | null;
  confidence: number;
  ema9: number | null;
  ema21: number | null;
  ema200: number | null;
  rsi: number | null;
  reason: string;
  timestamp: string | null;
};

export type MultiTimeframeResult = {
  signal: TradeSignal;
  trend: "BULLISH" | "BEARISH" | "NEUTRAL";
  alignment: number;
  confidence: number;
  timeframes: Record<Timeframe, TimeframeResult>;
  entry: TimeframeResult;
  confirmations: string[];
  warnings: string[];
  reason: string;
  timestamp: string;
};

function emptyResult(
  timeframe: Timeframe,
  reason: string
): TimeframeResult {
  return {
    timeframe,
    signal: "WAIT",
    price: null,
    confidence: 0,
    ema9: null,
    ema21: null,
    ema200: null,
    rsi: null,
    reason,
    timestamp: null,
  };
}

function analyzeTimeframe(
  timeframe: Timeframe,
  candles: Candle[]
): TimeframeResult {
  try {
    if (!Array.isArray(candles) || candles.length < 220) {
      return emptyResult(
        timeframe,
        `Nevojiten 220 qirinj. Disponibel: ${
          Array.isArray(candles) ? candles.length : 0
        }.`
      );
    }

    const analysis: StrategyResult = analyzeCandles(candles);

    return {
      timeframe,
      signal: analysis.signal,
      price: analysis.price,
      confidence: analysis.confidence,
      ema9: analysis.ema9,
      ema21: analysis.ema21,
      ema200: analysis.ema200,
      rsi: analysis.rsi,
      reason: analysis.reason,
      timestamp: analysis.timestamp,
    };
  } catch (error) {
    return emptyResult(
      timeframe,
      error instanceof Error
        ? error.message
        : "Gabim gjate analizes."
    );
  }
}

function getTrend(
  results: Record<Timeframe, TimeframeResult>
): "BULLISH" | "BEARISH" | "NEUTRAL" {
  const higher = [results.M15, results.H1, results.H4];

  const bullishCount = higher.filter(
    (item) =>
      item.price !== null &&
      item.ema9 !== null &&
      item.ema21 !== null &&
      item.ema200 !== null &&
      item.price > item.ema200 &&
      item.ema9 > item.ema21
  ).length;

  const bearishCount = higher.filter(
    (item) =>
      item.price !== null &&
      item.ema9 !== null &&
      item.ema21 !== null &&
      item.ema200 !== null &&
      item.price < item.ema200 &&
      item.ema9 < item.ema21
  ).length;

  if (bullishCount >= 2) return "BULLISH";
  if (bearishCount >= 2) return "BEARISH";
  return "NEUTRAL";
}

export function analyzeMultiTimeframe(
  input: TimeframeInput
): MultiTimeframeResult {
  const timeframes: Record<Timeframe, TimeframeResult> = {
    M5: analyzeTimeframe("M5", input.M5),
    M15: analyzeTimeframe("M15", input.M15),
    H1: analyzeTimeframe("H1", input.H1),
    H4: analyzeTimeframe("H4", input.H4),
  };

  const warnings: string[] = [];
  const confirmations: string[] = [];

  const required = ["M5", "M15", "H1", "H4"] as const;

  for (const timeframe of required) {
    if (timeframes[timeframe].price === null) {
      warnings.push(
        `${timeframe}: ${timeframes[timeframe].reason}`
      );
    }
  }

  const entry = timeframes.M5;
  const trend = getTrend(timeframes);

  const validResults = required
    .map((timeframe) => timeframes[timeframe])
    .filter((item) => item.price !== null);

  const bullishCount = validResults.filter(
    (item) => item.signal === "BUY"
  ).length;

  const bearishCount = validResults.filter(
    (item) => item.signal === "SELL"
  ).length;

  const alignment = Math.max(
    bullishCount,
    bearishCount
  );

  let signal: TradeSignal = "WAIT";
  let confidence = 0;

  if (validResults.length === 4) {
    const isBullish = (item: TimeframeResult) =>
      item.price !== null &&
      item.ema9 !== null &&
      item.ema21 !== null &&
      item.ema200 !== null &&
      item.price > item.ema200 &&
      item.ema9 > item.ema21;

    const isBearish = (item: TimeframeResult) =>
      item.price !== null &&
      item.ema9 !== null &&
      item.ema21 !== null &&
      item.ema200 !== null &&
      item.price < item.ema200 &&
      item.ema9 < item.ema21;

    const higherTimeframes = [
      timeframes.M15,
      timeframes.H1,
      timeframes.H4,
    ];
    const bullishConfirmations = higherTimeframes.filter(isBullish).length;
    const bearishConfirmations = higherTimeframes.filter(isBearish).length;

    const bullishConfirmed =
      bullishConfirmations >= 2 && timeframes.M5.signal === "BUY";
    const bearishConfirmed =
      bearishConfirmations >= 2 && timeframes.M5.signal === "SELL";

    if (bullishConfirmed) {
      signal = "BUY";
      if (isBullish(timeframes.M15)) confirmations.push("M15 trend bullish");
      if (isBullish(timeframes.H1)) confirmations.push("H1 trend bullish");
      if (isBullish(timeframes.H4)) confirmations.push("H4 trend bullish");
      confirmations.push("M5 BUY entry confirmation");
    } else if (bearishConfirmed) {
      signal = "SELL";
      if (isBearish(timeframes.M15)) confirmations.push("M15 trend bearish");
      if (isBearish(timeframes.H1)) confirmations.push("H1 trend bearish");
      if (isBearish(timeframes.H4)) confirmations.push("H4 trend bearish");
      confirmations.push("M5 SELL entry confirmation");
    }
  }

  if (signal !== "WAIT") {
    const entryConfidence = timeframes.M5.confidence;
    const trendBonus = Math.max(0, confirmations.length - 1) * 5;
    confidence = Math.min(100, entryConfidence + trendBonus);
    confirmations.push("At least 2 of M15/H1/H4 agree with M5 entry");
  } else {
    warnings.push(
      "Nuk ka konfirmim te plote nga H4, H1, M15 dhe M5."
    );
  }

  const timestamps = validResults
    .map((item) => item.timestamp)
    .filter((value): value is string => value !== null)
    .sort(
      (a, b) => Date.parse(b) - Date.parse(a)
    );

  const timestamp = timestamps[0] ?? new Date().toISOString();

  return {
    signal,
    trend,
    alignment,
    confidence,
    timeframes,
    entry,
    confirmations,
    warnings,
    reason:
      signal === "WAIT"
        ? "WAIT: Timeframe-et nuk japin konfirmim te plote."
        : `${signal}: Konfirmim nga te kater timeframe-et.`,
    timestamp,
  };
}
