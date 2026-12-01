
import { NextRequest, NextResponse } from "next/server";
import { createHmac, timingSafeEqual } from "node:crypto";
import webpush from "web-push";

import { analyzeCandles, analyzeHybridStrategy, Candle } from "@/lib/strategy";
import {
  analyzeMultiTimeframe,
  Timeframe,
} from "@/lib/multi-timeframe";
import { analyzeSMC, SMCCandle } from "@/lib/smc";
import { getKeliAccessId } from "@/lib/mt5-auth";
import { getMT5Connection } from "@/lib/mt5-connections";
import { metaRpc } from "@/lib/metarpc";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const COOKIE_NAME = "keli_access";

const TIMEFRAMES: Timeframe[] = ["M5", "M15", "H1", "H4"];

function collectSymbolRows(value: any, depth = 0): any[] {
  if (depth > 5 || value == null) return [];
  if (Array.isArray(value)) {
    if (value.some((item) => item && typeof item === "object" &&
      ["name", "symbol", "symbolName"].some((key) => typeof item[key] === "string"))) return value;
    return value.flatMap((item) => collectSymbolRows(item, depth + 1));
  }
  if (typeof value !== "object") return [];
  for (const key of ["symbolInfos", "symbolInfosList", "symbols", "items", "results", "data"]) {
    if (value[key] != null) {
      const found = collectSymbolRows(value[key], depth + 1);
      if (found.length) return found;
    }
  }
  return [];
}

function symbolNameOf(item: any): string {
  return String(item?.name ?? item?.symbolName ?? item?.symbol ?? item?.Name ?? "").trim();
}

function resolveGoldSymbol(rows: any[]): any | null {
  const valid = rows.filter((item) => symbolNameOf(item) && item.exist !== false);
  return valid.find((item) => symbolNameOf(item).toUpperCase() === "XAUUSD") ??
    valid.find((item) => /^XAUUSD(?:[._-].*|[A-Z0-9]*)$/i.test(symbolNameOf(item))) ??
    valid.find((item) => symbolNameOf(item).toUpperCase() === "GOLD") ??
    valid.find((item) => /^GOLD(?:[._-].*|[A-Z0-9]*)$/i.test(symbolNameOf(item))) ?? null;
}

type MT5GoldQuote = {
  price: number;
  bid: number;
  ask: number;
  symbol: string;
  updatedAt: string;
};

async function fetchMT5GoldQuote(terminalId: string): Promise<MT5GoldQuote> {
  const symbolRows: any[] = [];
  for (const candidate of ["XAUUSD", "XAUUSD.s", "GOLD"]) {
    try {
      const response = await metaRpc("/SymbolParamsMany", { symbolName: candidate }, terminalId);
      symbolRows.push(...collectSymbolRows(response));
    } catch {
      // Continue: brokers use different names for the same gold instrument.
    }
  }

  if (!resolveGoldSymbol(symbolRows)) {
    const inventory = await metaRpc("/SymbolParamsMany", {}, terminalId);
    symbolRows.push(...collectSymbolRows(inventory));
  }

  const symbolInfo = resolveGoldSymbol(symbolRows);
  if (!symbolInfo || symbolInfo.exist === false) {
    const available = symbolRows.map(symbolNameOf).filter((name) => /XAU|GOLD/i.test(name)).slice(0, 12);
    throw new Error(
      available.length
        ? `MT5 nuk gjeti nje simbol te vlefshem XAUUSD/GOLD. Simbolet e arit te gjetura: ${available.join(", ")}.`
        : "MT5 nuk gjeti XAUUSD ose GOLD ne instrumentet e brokerit."
    );
  }

  const brokerSymbol = symbolNameOf(symbolInfo);
  const selected = await metaRpc("/SymbolSelect", { symbol: brokerSymbol, select: true }, terminalId);
  if (selected?.success === false) {
    throw new Error(`MT5 nuk arriti te aktivizoje ${brokerSymbol} ne Market Watch.`);
  }

  const tick = await metaRpc("/SymbolInfoTick", { symbol: brokerSymbol }, terminalId);
  const bid = Number(tick?.bid ?? tick?.Bid);
  const ask = Number(tick?.ask ?? tick?.Ask);
  const tickTime = Number(tick?.time_msc || tick?.timeMsc || tick?.time || tick?.Time || 0);
  const tickTimeMs = tickTime > 1e12 ? tickTime : tickTime > 0 ? tickTime * 1000 : 0;
  const rawTickAgeMs = tickTimeMs > 0 ? Date.now() - tickTimeMs : Number.POSITIVE_INFINITY;
  const brokerClockOffsetMs = Number.isFinite(rawTickAgeMs)
    ? Math.round(rawTickAgeMs / (15 * 60 * 1000)) * (15 * 60 * 1000)
    : 0;
  const tickAgeMs = rawTickAgeMs - brokerClockOffsetMs;

  if (![bid, ask].every(Number.isFinite) || bid <= 0 || ask <= 0 || ask < bid) {
    throw new Error(`MT5 nuk ktheu Bid/Ask te vlefshem per ${brokerSymbol}.`);
  }
  if (!Number.isFinite(tickAgeMs) || tickAgeMs < -5000 || tickAgeMs > 10000) {
    throw new Error(
      `Cmimi i MT5 per ${brokerSymbol} eshte i vjeter ose pa timestamp te vlefshem. Mosha: ${Number.isFinite(tickAgeMs) ? Math.round(tickAgeMs / 1000) + "s" : "unknown"}.`
    );
  }

  return {
    price: bid,
    bid,
    ask,
    symbol: brokerSymbol,
    updatedAt: new Date().toISOString(),
  };
}

function roundToTwo(
  value: number | null | undefined
): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  return Number(value.toFixed(2));
}

function hasValidSession(request: NextRequest): boolean {
  const token = request.cookies.get(COOKIE_NAME)?.value;
  const secret = process.env.ACCESS_ADMIN_SECRET;

  if (!token || !secret) return false;

  try {
    const [payload, signature] = token.split(".");
    if (!payload || !signature) return false;

    const expected = createHmac("sha256", secret)
      .update(payload)
      .digest("hex");

    const actualBuffer = Buffer.from(signature);
    const expectedBuffer = Buffer.from(expected);

    if (
      actualBuffer.length !== expectedBuffer.length ||
      !timingSafeEqual(actualBuffer, expectedBuffer)
    ) {
      return false;
    }

    const session = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8")
    );

    if (session.access !== true) return false;

    if (
      session.expiresAt &&
      Date.parse(session.expiresAt) <= Date.now()
    ) {
      return false;
    }

    return true;
  } catch {
    return false;
  }
}

/* ---------------------------------
   MT5 / METARPC - HISTORICAL CANDLES
---------------------------------- */

function extractPriceBars(raw: any): any[] {
  const values=[raw?.bars,raw?.Bars,raw?.priceBars,raw?.rates,raw?.Rates,raw?.items,
    raw?.data?.bars,raw?.data?.Bars,raw?.data?.rates,raw?.data?.Rates,raw?.data?.items,
    raw?.data,raw?.result?.bars,raw?.result?.Bars,raw?.result?.rates,raw];
  return values.find(Array.isArray) ?? [];
}
function utcIso(value:any):string|null {
  if(typeof value==="number"&&Number.isFinite(value)&&value>0){
    const d=new Date(value>1e12?value:value*1000); return Number.isNaN(d.getTime())?null:d.toISOString();
  }
  if(typeof value==="string"&&value.trim()){
    const s=value.trim(), zoned=/(?:Z|[+-]\\d{2}:?\\d{2})$/i.test(s);
    const d=new Date(zoned?s:(s.includes(" ")?s.replace(" ","T"):s)+"Z");
    return Number.isNaN(d.getTime())?null:d.toISOString();
  }
  return null;
}
const MT5_FRAMES=["M1","M5","M15","H1","H4"] as const;
type MT5Frame=typeof MT5_FRAMES[number];
const MT5_CODES:Record<MT5Frame,number>={M1:1,M5:5,M15:15,H1:16385,H4:16388};
const FRAME_MS:Record<MT5Frame,number>={M1:60000,M5:300000,M15:900000,H1:3600000,H4:14400000};
function normalizeMT5Bars(raw:any,frame:MT5Frame):Candle[]{
  const duration=FRAME_MS[frame], out:Candle[]=[];
  for(const row of extractPriceBars(raw)){
    if(!row||typeof row!=="object")continue;
    const datetime=utcIso(row.timeUtc??row.time_utc??row.TimeUtc??row.time??row.Time??row.datetime??row.dateTime??row.timestamp);
    const open=Number(row.open??row.Open),high=Number(row.high??row.High),low=Number(row.low??row.Low),close=Number(row.close??row.Close);
    const volume=Number(row.tickVolume??row.tick_volume??row.realVolume??row.volume??row.Volume);
    if(!datetime||![open,high,low,close].every(Number.isFinite)||open<=0||high<=0||low<=0||close<=0||
      high<Math.max(open,close,low)||low>Math.min(open,close,high))continue;
    if(Date.parse(datetime)+duration>Date.now())continue;
    out.push({datetime,open,high,low,close,...(Number.isFinite(volume)&&volume>=0?{volume}:{})});
  }
  const unique=new Map<string,Candle>(); for(const c of out)unique.set(c.datetime,c);
  return [...unique.values()].sort((a,b)=>Date.parse(a.datetime)-Date.parse(b.datetime));
}
async function fetchMT5Timeframe(frame:MT5Frame,symbol:string,terminalId:string):Promise<Candle[]>{
  const to=new Date(),from=new Date(to.getTime()-FRAME_MS[frame]*280);
  const raw=await metaRpc("/PriceHistory",{symbol,from:from.toISOString(),to:to.toISOString(),timeFrame:MT5_CODES[frame]},terminalId);
  const candles=normalizeMT5Bars(raw,frame);
  if(candles.length<220)throw new Error(`${frame}: MT5 ktheu ${candles.length} qirinj te mbyllur; nevojiten 220.`);
  return candles;
}
function toSMCCandles(candles:Candle[]):SMCCandle[]{
  return candles.map(c=>({time:Date.parse(c.datetime),open:c.open,high:c.high,low:c.low,close:c.close,volume:c.volume}));
}

/* ---------------------------------
   SIGNAL API
---------------------------------- */

export async function GET(request: NextRequest) {
  if (!hasValidSession(request)) {
    return NextResponse.json(
      {
        error:
          "Duhet nje kod aktiv per te pare sinjalet.",
      },
      { status: 401 }
    );
  }

  try {
    const accessId = getKeliAccessId(request.cookies.get(COOKIE_NAME)?.value);
    if (!accessId) {
      return NextResponse.json(
        { error: "Dil dhe hyr perseri me kodin tend te aksesit per te lidhur MT5." },
        { status: 401 }
      );
    }

    const mt5Connection = await getMT5Connection(accessId);
    if (!mt5Connection) {
      return NextResponse.json(
        { error: "Lidh fillimisht llogarine tende MT5. Cmimi live merret vetem nga MT5." },
        { status: 409 }
      );
    }

    // Live quote and OHLC history are fetched from the same user-owned MT5 terminal.
    const livePrice = await fetchMT5GoldQuote(mt5Connection.terminal_id);
    const results = await Promise.allSettled(MT5_FRAMES.map(frame =>
      fetchMT5Timeframe(frame,livePrice.symbol,mt5Connection.terminal_id)));
    const candlesByMT5Frame:Record<MT5Frame,Candle[]>={M1:[],M5:[],M15:[],H1:[],H4:[]};
    const fetchErrors:string[]=[];
    results.forEach((result,index)=>{
      const frame=MT5_FRAMES[index];
      if(result.status==="fulfilled")candlesByMT5Frame[frame]=result.value;
      else fetchErrors.push(result.reason instanceof Error?result.reason.message:`${frame}: Gabim gjate marrjes se historikut MT5.`);
    });
    const candlesByTimeframe={M5:candlesByMT5Frame.M5,M15:candlesByMT5Frame.M15,H1:candlesByMT5Frame.H1,H4:candlesByMT5Frame.H4} as Record<Timeframe,Candle[]>;
    const multiTimeframe=analyzeMultiTimeframe(candlesByTimeframe);
    const m5Candles=candlesByMT5Frame.M5;
    if([candlesByMT5Frame.M1,candlesByMT5Frame.M5,candlesByMT5Frame.M15,candlesByMT5Frame.H1].some(c=>c.length<220)){
      return NextResponse.json({error:fetchErrors.join(" | ")||"MT5 nuk ktheu histori te mjaftueshme te mbyllur per M1/M5/M15/H1.",multiTimeframe,
        candlesReceived:{M1:candlesByMT5Frame.M1.length,M5:m5Candles.length,M15:candlesByMT5Frame.M15.length,H1:candlesByMT5Frame.H1.length,H4:candlesByMT5Frame.H4.length}},{status:502});
    }
    const baseResult=analyzeCandles(m5Candles);
    const strategyResult=analyzeHybridStrategy({M1:candlesByMT5Frame.M1,M5:m5Candles,M15:candlesByMT5Frame.M15,H1:candlesByMT5Frame.H1});

    const displayedPrice = livePrice.price;

    const smcCandles = toSMCCandles(m5Candles);
    const smc = analyzeSMC(smcCandles);

    const warnings = [
      ...multiTimeframe.warnings,
      ...fetchErrors,
    ];

    const rawLatestCandleAt = m5Candles[m5Candles.length - 1].datetime;
    // Normalize provider timestamps without an offset to explicit UTC ISO.
    const latestCandleAt = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(rawLatestCandleAt)
      ? new Date(rawLatestCandleAt).toISOString()
      : new Date(rawLatestCandleAt.replace(" ", "T") + "Z").toISOString();

    const responseData = {
      symbol: "XAU/USD",

      ...baseResult,

      // Cmimi live merret direkt nga Bid/Ask e MT5.
      price: roundToTwo(displayedPrice),
      bid: roundToTwo(livePrice.bid),
      ask: roundToTwo(livePrice.ask),
      brokerSymbol: livePrice.symbol,

      signal: strategyResult.signal,
      confidence: strategyResult.confidence,
      reason: strategyResult.reason,

      stopLoss: roundToTwo(strategyResult.stopLoss),
      takeProfit1: roundToTwo(strategyResult.takeProfit1),
      takeProfit2: roundToTwo(strategyResult.takeProfit2),
      takeProfit: roundToTwo(strategyResult.takeProfit),

      ema9: roundToTwo(baseResult.ema9),
      ema21: roundToTwo(baseResult.ema21),
      ema200: roundToTwo(baseResult.ema200),
      rsi: roundToTwo(baseResult.rsi),
      atr: roundToTwo(baseResult.atr),

      trend: strategyResult.signal === "BUY" ? "BULLISH" : strategyResult.signal === "SELL" ? "BEARISH" : multiTimeframe.trend,
      alignment: multiTimeframe.alignment,
      confirmations: ["H1 directional filter","M15 trend confirmation","M5 pullback/breakout setup","M1 momentum trigger"],
      warnings,

      timeframes: multiTimeframe.timeframes,
      entry: { ...multiTimeframe.entry, signal: strategyResult.signal, price: strategyResult.price, confidence: strategyResult.confidence, reason: strategyResult.reason, timestamp: strategyResult.timestamp },

      priceSource: "MT5",
      livePriceUpdatedAt: livePrice.updatedAt,

      smc: {
        ...smc,
        events: smc.events.slice(-20),
        orderBlocks: smc.orderBlocks.map((zone) => ({
          ...zone,
          high: roundToTwo(zone.high),
          low: roundToTwo(zone.low),
        })),
        fairValueGaps: smc.fairValueGaps.map((zone) => ({
          ...zone,
          high: roundToTwo(zone.high),
          low: roundToTwo(zone.low),
        })),
      },

      candlesReceived: {
        M1: candlesByMT5Frame.M1.length,
        M5: candlesByMT5Frame.M5.length,
        M15: candlesByMT5Frame.M15.length,
        H1: candlesByMT5Frame.H1.length,
        H4: candlesByMT5Frame.H4.length,
      },

      interval: "multi-timeframe",
      updatedAt: new Date().toISOString(),
      latestCandleAt,
    };

    // Dergo njoftim vetem kur sinjali BUY/SELL eshte i ri.
    await sendSignalPush(
      String(strategyResult.signal),
      roundToTwo(displayedPrice),
      roundToTwo(strategyResult.confidence),
      latestCandleAt
    );

    return NextResponse.json(responseData, {
      headers: {
        "Cache-Control":
          "no-store, no-cache, must-revalidate, proxy-revalidate",
        Pragma: "no-cache",
        Expires: "0",
      },
    });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Gabim gjate analizes se tregut.",
      },
      { status: 500 }
    );
  }
}
