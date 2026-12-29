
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
  ema50: number | null;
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
    ema50: null,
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
    if (!Array.isArray(candles) || candles.length < 50) {
      return emptyResult(
        timeframe,
        `Nevojiten 50 qirinj. Disponibel: ${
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
      ema50: analysis.ema50,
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
      (item.ema200 ?? item.ema50) !== null &&
      item.price > (item.ema200 ?? item.ema50) &&
      item.ema9 > item.ema21
  ).length;

  const bearishCount = higher.filter(
    (item) =>
      item.price !== null &&
      item.ema9 !== null &&
      item.ema21 !== null &&
      (item.ema200 ?? item.ema50) !== null &&
      item.price < (item.ema200 ?? item.ema50) &&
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

  // M5 eshte timeframe kryesor per hyrjen.
  // M15/H1/H4 japin kontekst, por nuk e bllokojne sinjalin M5.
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
  const alignment = Math.max(bullishCount, bearishCount);

  const higherTimeframes = [
    timeframes.M15,
    timeframes.H1,
    timeframes.H4,
  ];
  const bullishHigher = higherTimeframes.filter(
    (item) =>
      item.price !== null &&
      item.ema9 !== null &&
      item.ema21 !== null &&
      (item.ema200 ?? item.ema50) !== null &&
      item.price > (item.ema200 ?? item.ema50) &&
      item.ema9 > item.ema21
  ).length;
  const bearishHigher = higherTimeframes.filter(
    (item) =>
      item.price !== null &&
      item.ema9 !== null &&
      item.ema21 !== null &&
      (item.ema200 ?? item.ema50) !== null &&
      item.price < (item.ema200 ?? item.ema50) &&
      item.ema9 < item.ema21
  ).length;

  const higherTrend = (item: TimeframeResult): "BULLISH" | "BEARISH" | "NEUTRAL" => {
    const longTrend = item.ema200 ?? item.ema50;
    if (item.price === null || item.ema9 === null || item.ema21 === null || longTrend === null) return "NEUTRAL";
    if (item.price > longTrend && item.ema9 > item.ema21) return "BULLISH";
    if (item.price < longTrend && item.ema9 < item.ema21) return "BEARISH";
    return "NEUTRAL";
  };

  const m15Trend = higherTrend(timeframes.M15);
  const h1Trend = higherTrend(timeframes.H1);
  const h4Trend = higherTrend(timeframes.H4);
  let signal: TradeSignal = entry.signal;
  let confidence = 0;

  if (signal === "BUY") {
    if (m15Trend !== "BULLISH" || h1Trend !== "BULLISH" || h4Trend === "BEARISH") {
      signal = "WAIT";
      warnings.push("WAIT: BUY M5 nuk konfirmohet nga M15/H1 ose H4 eshte bearish.");
    } else {
      confirmations.push("M5 BUY + RSI/MACD momentum");
      confirmations.push("M15 bullish trend");
      confirmations.push("H1 bullish trend");
      confirmations.push(h4Trend === "BULLISH" ? "H4 bullish trend" : "H4 nuk eshte kunder");
      confidence = Math.min(95, entry.confidence + 10 + (h4Trend === "BULLISH" ? 5 : 0));
    }
  } else if (signal === "SELL") {
    if (m15Trend !== "BEARISH" || h1Trend !== "BEARISH" || h4Trend === "BULLISH") {
      signal = "WAIT";
      warnings.push("WAIT: SELL M5 nuk konfirmohet nga M15/H1 ose H4 eshte bullish.");
    } else {
      confirmations.push("M5 SELL + RSI/MACD momentum");
      confirmations.push("M15 bearish trend");
      confirmations.push("H1 bearish trend");
      confirmations.push(h4Trend === "BEARISH" ? "H4 bearish trend" : "H4 nuk eshte kunder");
      confidence = Math.min(95, entry.confidence + 10 + (h4Trend === "BEARISH" ? 5 : 0));
    }
  } else {
    warnings.push("M5 nuk ka ende kushtet minimale per BUY ose SELL.");
  }

  const timestamps = validResults
    .map((item) => item.timestamp)
    .filter((value): value is string => value !== null)
    .sort((a, b) => Date.parse(b) - Date.parse(a));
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
        ? (warnings[warnings.length - 1] ?? "WAIT: Nuk ka ende konfirmim te mjaftueshem.")
        : `${signal}: M5, M15 dhe H1 jane ne te njejtin drejtim; H4 nuk e kundershton sinjalin.`,
    timestamp,
  };
}
