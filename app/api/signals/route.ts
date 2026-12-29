
import { NextRequest, NextResponse } from "next/server";
import { createHmac, timingSafeEqual } from "node:crypto";

import { analyzeCandles, analyzeHybridStrategy } from "@/lib/strategy";
import type { Candle } from "@/lib/strategy";
import {
  analyzeMultiTimeframe,
  Timeframe,
} from "@/lib/multi-timeframe";
import { analyzeSMC, SMCCandle } from "@/lib/smc";
import { notifyOnSignalTransition } from "@/lib/push-notifications";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const COOKIE_NAME = "keli_access";

type GoldLiveQuote={price:number;bid:number;ask:number;updatedAt:string;source:string};
async function fetchBiquotePrice():Promise<GoldLiveQuote>{
 const res=await fetch("https://biquote.io/api/XAUUSD?allowStale=false",{cache:"no-store",signal:AbortSignal.timeout(8000),headers:{Accept:"application/json"}});
 if(!res.ok)throw new Error(`Biquote quote returned HTTP ${res.status}; price is unavailable or stale.`);
 const d=await res.json(),price=Number(d?.mid),bid=Number(d?.bid),ask=Number(d?.ask),t=Date.parse(String(d?.timestamp??""));
 if(![price,bid,ask].every(x=>Number.isFinite(x)&&x>0)||!Number.isFinite(t)||Date.now()-t>300000||t>Date.now()+60000)throw new Error("Biquote returned an invalid or stale XAUUSD quote.");
 return {price,bid,ask,updatedAt:new Date(t).toISOString(),source:String(d?.source??"Biquote")};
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

/* BIQUOTE CLOSED OHLC */
const BIQUOTE_FRAMES=["M1","M5","M15","H1","H4"] as const;
type BiquoteFrame=typeof BIQUOTE_FRAMES[number];
const BIQUOTE_INTERVALS:Record<BiquoteFrame,string>={M1:"1m",M5:"5m",M15:"15m",H1:"1h",H4:"4h"};
const BIQUOTE_LIMITS:Record<BiquoteFrame,number>={M1:300,M5:288,M15:192,H1:240,H4:240};
const BIQUOTE_MINIMUMS:Record<BiquoteFrame,number>={M1:220,M5:220,M15:50,H1:210,H4:210};
function utcIso(v:unknown):string|null{if(typeof v!=="string"||!v.trim())return null;const t=Date.parse(v);return Number.isFinite(t)?new Date(t).toISOString():null;}
function normalizeBiquoteBars(raw:any):Candle[]{
 const bars=Array.isArray(raw?.bars)?raw.bars:[],out:Candle[]=[];
 for(const x of bars){if(!x||typeof x!=="object"||x.isOpen===true)continue;const datetime=utcIso(x.openTime),open=Number(x.open),high=Number(x.high),low=Number(x.low),close=Number(x.close),volume=Number(x.tickVolume??x.volume);
 if(!datetime||![open,high,low,close].every(Number.isFinite)||open<=0||high<=0||low<=0||close<=0||high<Math.max(open,close,low)||low>Math.min(open,close,high))continue;
 out.push({datetime,open,high,low,close,...(Number.isFinite(volume)&&volume>=0?{volume}:{})});}
 const unique=new Map<string,Candle>();for(const x of out)unique.set(x.datetime,x);return [...unique.values()].sort((x,y)=>Date.parse(x.datetime)-Date.parse(y.datetime));
}
async function fetchBiquoteTimeframe(frame:BiquoteFrame):Promise<Candle[]>{
 const q=new URLSearchParams({interval:BIQUOTE_INTERVALS[frame],limit:String(BIQUOTE_LIMITS[frame])});
 const res=await fetch(`https://biquote.io/api/XAUUSD/ohlc?${q}`,{cache:"no-store",signal:AbortSignal.timeout(12000),headers:{Accept:"application/json"}});
 if(!res.ok)throw new Error(`${frame}: Biquote OHLC HTTP ${res.status}.`);
 const candles=normalizeBiquoteBars(await res.json());if(candles.length<BIQUOTE_MINIMUMS[frame])throw new Error(`${frame}: vetem ${candles.length} qirinj te mbyllur; duhen ${BIQUOTE_MINIMUMS[frame]}.`);
 return candles;
}
function toSMCCandles(c:Candle[]):SMCCandle[]{return c.map(x=>({time:Date.parse(x.datetime),open:x.open,high:x.high,low:x.low,close:x.close,volume:x.volume}));}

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
    const [livePrice,...frames]=await Promise.all([fetchBiquotePrice(),...BIQUOTE_FRAMES.map(f=>fetchBiquoteTimeframe(f))]);
    const candlesByFrame=Object.fromEntries(BIQUOTE_FRAMES.map((f,i)=>[f,frames[i]])) as Record<BiquoteFrame,Candle[]>;
    const candlesByTimeframe={M5:candlesByFrame.M5,M15:candlesByFrame.M15,H1:candlesByFrame.H1,H4:candlesByFrame.H4} as Record<Timeframe,Candle[]>;
    const multiTimeframe=analyzeMultiTimeframe(candlesByTimeframe),m5Candles=candlesByFrame.M5;
    const baseResult=analyzeCandles(m5Candles);
    const strategyResult=analyzeHybridStrategy({M1:candlesByFrame.M1,M5:m5Candles,M15:candlesByFrame.M15,H1:candlesByFrame.H1,H4:candlesByFrame.H4,livePrice:livePrice.price});

    const displayedPrice = livePrice.price;

    const smcCandles = toSMCCandles(m5Candles);
    const smc = analyzeSMC(smcCandles);

    const warnings: string[] = [];

    const rawLatestCandleAt = m5Candles[m5Candles.length - 1].datetime;
    // Normalize provider timestamps without an offset to explicit UTC ISO.
    const latestCandleAt = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(rawLatestCandleAt)
      ? new Date(rawLatestCandleAt).toISOString()
      : new Date(rawLatestCandleAt.replace(" ", "T") + "Z").toISOString();

    const responseData = {
      symbol: "XAU/USD",

      ...baseResult,

      // Cmimi live merret nga Biquote XAUUSD.
      price: roundToTwo(displayedPrice),
      bid: roundToTwo(livePrice.bid),
      ask: roundToTwo(livePrice.ask),
      brokerSymbol: "XAUUSD",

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
      confirmations: ["M5 pullback reaction","M1 early trigger","BOS/CHoCH market structure","Liquidity sweep","FVG / Order Block zones","London / New York session context","H4 directional context","Biquote tick-volume pressure"],
      marketContext: strategyResult.marketContext ?? null,
      warnings,

      timeframes: multiTimeframe.timeframes,
      entry: { ...multiTimeframe.entry, signal: strategyResult.signal, price: strategyResult.price, confidence: strategyResult.confidence, reason: strategyResult.reason, timestamp: strategyResult.timestamp },

      priceSource: `Biquote (${livePrice.source})`,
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
        M1: candlesByFrame.M1.length,
        M5: candlesByFrame.M5.length,
        M15: candlesByFrame.M15.length,
        H1: candlesByFrame.H1.length,
        H4: candlesByFrame.H4.length,
      },

      interval: "multi-timeframe",
      updatedAt: new Date().toISOString(),
      latestCandleAt,
    };

    if (strategyResult.signal === "BUY" || strategyResult.signal === "SELL" || strategyResult.signal === "WAIT") {
      try {
        await notifyOnSignalTransition({
          signal: strategyResult.signal,
          price: responseData.price,
          confidence: strategyResult.confidence,
          timestamp: responseData.updatedAt,
        });
      } catch (pushError) {
        console.error("Push signal dispatch failed:", pushError);
      }
    }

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
