import { NextRequest, NextResponse } from "next/server";
import { getKeliAccessId, hasValidKeliAccess } from "@/lib/mt5-auth";
import { getMT5Connection } from "@/lib/mt5-connections";
import { getMetaRpcSnapshot, metaRpc, normalizePositions } from "@/lib/metarpc";
import { estimateStopLossRiskUsd, getCapitalProtectionLimits, getContractSize, money } from "@/lib/mt5-risk";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MICRO_MAGIC = 7312027;
const MICRO_COMMENT = "KELILELIBOT_MICRO";
const FRAME_MS = { M1: 60_000, M5: 300_000 } as const;

function fail(message: string, status = 400) {
  return NextResponse.json({ success: false, placed: false, error: message }, { status });
}

function extractBars(raw: any): any[] {
  const values = [raw?.bars, raw?.Bars, raw?.priceBars, raw?.rates, raw?.Rates,
    raw?.items, raw?.data?.bars, raw?.data?.Bars, raw?.data?.rates,
    raw?.data?.Rates, raw?.data?.items, raw?.data, raw?.result?.bars, raw];
  return values.find(Array.isArray) ?? [];
}

function toTime(value: any): number {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value > 1e12 ? value : value * 1000;
  }
  if (typeof value !== "string" || !value.trim()) return 0;
  const raw = value.trim();
  const normalized = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw)
    ? raw : raw.replace(" ", "T") + "Z";
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
}

type Candle = { time: number; open: number; high: number; low: number; close: number; volume: number };

function normalizeBars(raw: any, frame: "M1" | "M5"): Candle[] {
  const duration = FRAME_MS[frame];
  const rows = extractBars(raw);
  const unique = new Map<number, Candle>();
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const time = toTime(row.timeUtc ?? row.time_utc ?? row.TimeUtc ?? row.time ??
      row.Time ?? row.datetime ?? row.dateTime ?? row.timestamp);
    const open = Number(row.open ?? row.Open);
    const high = Number(row.high ?? row.High);
    const low = Number(row.low ?? row.Low);
    const close = Number(row.close ?? row.Close);
    const volume = Number(row.tickVolume ?? row.tick_volume ?? row.realVolume ?? row.volume ?? row.Volume ?? 0);
    if (!time || time + duration > Date.now() ||
        ![open, high, low, close].every(Number.isFinite) ||
        open <= 0 || high < Math.max(open, close, low) || low > Math.min(open, close, high)) continue;
    unique.set(time, { time, open, high, low, close, volume: Number.isFinite(volume) ? volume : 0 });
  }
  return [...unique.values()].sort((a, b) => a.time - b.time);
}

function ema(values: number[], period: number): number {
  if (values.length < period) return Number.NaN;
  const k = 2 / (period + 1);
  let result = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < values.length; i++) result = values[i] * k + result * (1 - k);
  return result;
}

function rsi(values: number[], period = 14): number {
  if (values.length <= period) return Number.NaN;
  let gains = 0, losses = 0;
  for (let i = values.length - period; i < values.length; i++) {
    const change = values[i] - values[i - 1];
    if (change > 0) gains += change;
    else losses -= change;
  }
  if (losses === 0) return 100;
  const rs = (gains / period) / (losses / period);
  return 100 - 100 / (1 + rs);
}

function atr(candles: Candle[], period = 14): number {
  if (candles.length <= period) return Number.NaN;
  const ranges: number[] = [];
  for (let i = candles.length - period; i < candles.length; i++) {
    const current = candles[i], previous = candles[i - 1];
    ranges.push(Math.max(current.high - current.low,
      Math.abs(current.high - previous.close), Math.abs(current.low - previous.close)));
  }
  return ranges.reduce((a, b) => a + b, 0) / ranges.length;
}

function microSignal(m1: Candle[], m5: Candle[]) {
  const close1 = m1.map(c => c.close);
  const close5 = m5.map(c => c.close);
  const e9m1 = ema(close1, 9), e21m1 = ema(close1, 21);
  const e9m5 = ema(close5, 9), e21m5 = ema(close5, 21);
  const strength = rsi(close1, 14);
  const last = close1[close1.length - 1];
  const previous = close1[close1.length - 2];
  const buy = last > e9m1 && e9m1 > e21m1 && last > previous &&
    e9m5 > e21m5 && strength >= 52 && strength <= 68;
  const sell = last < e9m1 && e9m1 < e21m1 && last < previous &&
    e9m5 < e21m5 && strength <= 48 && strength >= 32;
  return {
    signal: buy ? "BUY" : sell ? "SELL" : "WAIT",
    rsi: Number.isFinite(strength) ? Number(strength.toFixed(1)) : null,
    atr: atr(m1),
    candleAt: new Date(m1[m1.length - 1].time).toISOString(),
    price: last,
  };
}

function collectSymbolRows(value: any, depth = 0): any[] {
  if (depth > 5 || value == null) return [];
  if (Array.isArray(value)) {
    if (value.some(item => item && typeof item === "object" &&
      ["name", "symbol", "symbolName"].some(key => typeof item[key] === "string"))) return value;
    return value.flatMap(item => collectSymbolRows(item, depth + 1));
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

function symbolName(item: any) {
  return String(item?.name ?? item?.symbolName ?? item?.symbol ?? item?.Name ?? "").trim();
}

function isGold(value: unknown) {
  const name = String(value ?? "").trim();
  return /^XAUUSD(?:[._-].*|[A-Z0-9]*)$/i.test(name) || /^GOLD(?:[._-].*|[A-Z0-9]*)$/i.test(name);
}

async function claim(signal: string, candleAt: string, accessId: string) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Micro Auto Trading kerkon konfigurimin e Supabase per mbrojtjen nga urdhrat e dyfishte.");
  const response = await fetch(`${url.replace(/\/$/, "")}/rest/v1/rpc/madarabot_claim_new_signal`, {
    method: "POST",
    headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      p_symbol: "KELILELIBOT_MICRO:" + accessId + ":XAUUSD",
      p_signal: signal,
      p_latest_candle_at: candleAt,
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error("Supabase nuk arriti te verifikoje hyrjen Micro pa dublikime.");
  return Boolean(await response.json());
}

async function release(signal: string, candleAt: string, accessId: string) {
  const url = process.env.SUPABASE_URL!;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY!;
  const response = await fetch(`${url.replace(/\/$/, "")}/rest/v1/rpc/madarabot_release_trade_claim`, {
    method: "POST",
    headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      p_symbol: "KELILELIBOT_MICRO:" + accessId + ":XAUUSD",
      p_signal: signal,
      p_latest_candle_at: candleAt,
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error("Nuk u lirua bllokimi i hyrjes Micro ne Supabase.");
}

export async function POST(request: NextRequest) {
  const token = request.cookies.get("keli_access")?.value;
  if (!hasValidKeliAccess(token)) return fail("Sesioni ka skaduar. Hyr perseri.", 401);
  const accessId = getKeliAccessId(token);
  if (!accessId) return fail("Identiteti i aksesit mungon.", 401);

  const body = await request.json().catch(() => null);
  if (body?.enabled !== true) return NextResponse.json({ success: true, enabled: false, message: "Micro Auto Trading eshte i ndalur." });
  const volume = Number(body?.volume);
  if (!Number.isFinite(volume) || volume < 0.01 || volume > 100) return fail("Loti Micro duhet te jete nga 0.01 deri ne 100.");

  try {
    const connection = await getMT5Connection(accessId);
    if (!connection) return fail("Lidh fillimisht llogarine tende MT5.", 409);
    const terminalId = connection.terminal_id;
    const snapshot = await getMetaRpcSnapshot(terminalId);
    if (!snapshot.account.terminalConnected || !snapshot.account.tradeAllowed) {
      return fail("MT5 nuk eshte i lidhur ose tregtimi nuk lejohet ne terminal.", 409);
    }
    const accountTradeMode = String(snapshot.account.tradeMode ?? "").toUpperCase();
    if (!accountTradeMode.includes("DEMO")) {
      return fail("MADARA GOLD ELITE eshte DEMO-ONLY: MT5 nuk konfirmoi qarte nje llogari DEMO. Asnje urdher Micro nuk u dergua.", 409);
    }

    // Both standard and Micro engines share a single bot-position limit.
    const existing = snapshot.positions.find((p: any) =>
      isGold(p.symbol) &&
      (String(p.comment ?? "").toUpperCase().startsWith("KELILELIBOT") ||
       [7312026, MICRO_MAGIC].includes(Number(p.magic ?? 0)))
    );
    if (existing) {
      return NextResponse.json({
        success: true, enabled: true, placed: false, alreadyOpen: true,
        message: `Ka tashme nje pozicion Micro te hapur (#${existing.ticket}). Auto Close do ta menaxhoje vecmas.`,
        position: { ticket: existing.ticket, profit: existing.total_profit, symbol: existing.symbol },
      });
    }

    const symbolRows: any[] = [];
    for (const candidate of ["XAUUSD", "XAUUSD.s", "GOLD"]) {
      try {
        const response = await metaRpc("/SymbolParamsMany", { symbolName: candidate }, terminalId);
        symbolRows.push(...collectSymbolRows(response));
      } catch { /* try next broker alias */ }
    }
    if (!symbolRows.some(row => isGold(symbolName(row)) && row.exist !== false)) {
      const inventory = await metaRpc("/SymbolParamsMany", {}, terminalId);
      symbolRows.push(...collectSymbolRows(inventory));
    }
    const info = symbolRows.find(row => symbolName(row).toUpperCase() === "XAUUSD" && row.exist !== false) ??
      symbolRows.find(row => isGold(symbolName(row)) && row.exist !== false);
    if (!info) return fail("Nuk u gjet simboli XAUUSD/GOLD ne MT5.", 409);
    const symbol = symbolName(info);
    const selected = await metaRpc("/SymbolSelect", { symbol, select: true }, terminalId);
    if (selected?.success === false) return fail(`Nuk u aktivizua ${symbol} ne Market Watch.`, 409);

    const minVolume = Number(info.volumeMin ?? 0.01);
    const maxVolume = Number(info.volumeMax ?? 100);
    const volumeStep = Number(info.volumeStep ?? 0.01);
    if (volume < minVolume || volume > maxVolume || volumeStep <= 0 ||
      Math.abs((volume - minVolume) / volumeStep - Math.round((volume - minVolume) / volumeStep)) > 1e-6) {
      return fail(`Loti ${volume} nuk lejohet. Min ${minVolume}, max ${maxVolume}, hap ${volumeStep}.`, 409);
    }

    const [m1Raw, m5Raw, tick] = await Promise.all([
      metaRpc("/PriceHistory", { symbol, timeframe: 1, fromTimeUtc: Math.floor((Date.now() - 180 * 60_000) / 1000), toTimeUtc: Math.floor(Date.now() / 1000), maxBars: 180 }, terminalId),
      metaRpc("/PriceHistory", { symbol, timeframe: 5, fromTimeUtc: Math.floor((Date.now() - 600 * 60_000) / 1000), toTimeUtc: Math.floor(Date.now() / 1000), maxBars: 120 }, terminalId),
      metaRpc("/SymbolInfoTick", { symbol }, terminalId),
    ]);
    const m1 = normalizeBars(m1Raw, "M1");
    const m5 = normalizeBars(m5Raw, "M5");
    if (m1.length < 35 || m5.length < 35) return fail(`Histori e pamjaftueshme MT5 (M1: ${m1.length}, M5: ${m5.length}).`, 502);
    const setup = microSignal(m1, m5);
    if (setup.signal === "WAIT") {
      return NextResponse.json({ success: true, enabled: true, placed: false, signal: "WAIT", rsi: setup.rsi, message: "MICRO WAIT: M1 dhe M5 nuk jane ne te njejtin drejtim." });
    }
    const candleAge = Date.now() - Date.parse(setup.candleAt);
    if (!Number.isFinite(candleAge) || candleAge < -5000 || candleAge > 90_000) {
      return fail("Qiriu M1 nuk eshte mjaftueshem i fresket. Hyrja u ndal.", 503);
    }
    const bid = Number(tick?.bid ?? tick?.Bid);
    const ask = Number(tick?.ask ?? tick?.Ask);
    const tickTime = Number(tick?.time_msc ?? tick?.timeMsc ?? tick?.time ?? tick?.Time ?? 0);
    const tickMs = tickTime > 1e12 ? tickTime : tickTime > 0 ? tickTime * 1000 : 0;
    const rawAge = tickMs ? Date.now() - tickMs : Number.POSITIVE_INFINITY;
    const tickAge = rawAge - Math.round(rawAge / (15 * 60_000)) * (15 * 60_000);
    const point = Number(info.point);
    const digits = Number(info.digits);
    const stopsLevel = Number(info.tradeStopsLevel ?? 0);
    if (![bid, ask, point, digits].every(Number.isFinite) || bid <= 0 || ask < bid || point <= 0) {
      return fail("MT5 nuk ktheu cmim Bid/Ask te vlefshem.", 503);
    }
    if (!Number.isFinite(tickAge) || tickAge < -5000 || tickAge > 10_000) return fail("Tick-u MT5 eshte i vjeter. Hyrja u ndal.", 503);
    const spread = ask - bid;
    const maxSpread = Math.max(point * 5, Math.min(setup.atr * 0.25, 0.15));
    if (!Number.isFinite(setup.atr) || setup.atr <= 0 || spread <= 0 || spread > maxSpread) {
      return fail("Spread Protection bllokoi hyrjen Micro; prit spread me te ulet.", 409);
    }

    const minDistance = Math.max(0, stopsLevel) * point;
    const entry = setup.signal === "BUY" ? ask : bid;
    const direction = setup.signal === "BUY" ? 1 : -1;
    const slDistance = Math.max(setup.atr * 1.25, minDistance + point);
    const tpDistance = Math.max(setup.atr * 1.8, minDistance + point);
    const round = (value: number) => Number(value.toFixed(Math.min(8, Math.max(0, digits))));
    const sl = round(entry - direction * slDistance);
    const tp = round(entry + direction * tpDistance);
    if (setup.signal === "BUY" && !(sl < bid - minDistance && tp > ask + minDistance)) return fail("BUY Micro: SL/TP nuk kalojne kufirin e brokerit.", 409);
    if (setup.signal === "SELL" && !(sl > ask + minDistance && tp < bid - minDistance)) return fail("SELL Micro: SL/TP nuk kalojne kufirin e brokerit.", 409);

    // SAFE MODE: require live contract size and account equity; never infer tick-value units.
    const contractSize = getContractSize(info);
    const protection = getCapitalProtectionLimits(snapshot.account.equity);
    const riskBudget = protection.riskBudgetUsd;
    const rawEstimatedRisk = contractSize === null ? null : estimateStopLossRiskUsd({
      entry, stopLoss: sl, volume, contractSize,
    });
    const estimatedRisk = rawEstimatedRisk === null
      ? null
      : rawEstimatedRisk * protection.costBuffer;
    if (String(snapshot.account.currency || "").toUpperCase() !== "USD") {
      return fail("SAFE MODE: llogaritja e riskut kerkon llogari ne USD; hyrja Micro u ndal.", 409);
    }
    if (contractSize === null || riskBudget === null || estimatedRisk === null) {
      return fail("SAFE MODE: mungon Contract Size ose Equity valide nga MT5. Hyrja Micro u ndal.", 409);
    }
    if (estimatedRisk > riskBudget) {
      return fail(`MADARA CAPITAL PROTECTION: rreziku Micro me rezerve kostosh ${money(estimatedRisk)} tejkalon kufirin ${protection.riskPercent}% (${money(riskBudget)}). Hyrja u refuzua.`, 409);
    }

    const claimed = await claim(setup.signal, setup.candleAt, accessId);
    if (!claimed) return NextResponse.json({ success: true, enabled: true, placed: false, duplicate: true, signal: setup.signal, message: "Ky qiri M1 eshte kontrolluar me pare; pritet qiriu tjeter." });

    const result = await metaRpc("/OrderSend", {
      symbol,
      operation: setup.signal === "BUY" ? "Tmt5OrderTypeBuy" : "Tmt5OrderTypeSell",
      volume,
      slippage: 15,
      stopLoss: sl,
      takeProfit: tp,
      comment: MICRO_COMMENT,
      expertId: MICRO_MAGIC,
    }, terminalId);

    const code = Number(result?.returnedCode);
    if (!Number.isFinite(code)) {
      return fail("MT5 nuk ktheu konfirmim per hyrjen Micro. Kontrollo pozicionet para se te provohet perseri.", 503);
    }
    if (code !== 10009 && code !== 10008) {
      const description = String(result?.returnedCodeDescription || result?.returnedStringCode || "MT5 refuzoi urdhrin.");
      await release(setup.signal, setup.candleAt, accessId);
      return fail(`OrderSend Micro u refuzua (${code}): ${description}. Mund te provohet ne qirin tjeter.`, 502);
    }

    return NextResponse.json({
      success: true, enabled: true, placed: true, signal: setup.signal,
      ticket: result?.order ?? result?.deal ?? null,
      volume: Number(result?.volume ?? volume),
      price: Number(result?.price ?? entry),
      stopLoss: sl, takeProfit: tp, rsi: setup.rsi,
      message: `MICRO ${setup.signal} u hap me ${volume} lot. Ticket: ${result?.order ?? result?.deal ?? "—"}.`,
    });
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Gabim gjate Micro Auto Trading.", 503);
  }
}
