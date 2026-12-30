import { NextRequest, NextResponse } from "next/server";
import { getKeliAccessId, hasValidKeliAccess } from "@/lib/mt5-auth";
import { getMT5Connection } from "@/lib/mt5-connections";
import { getMetaRpcSnapshot, metaRpc } from "@/lib/metarpc";
import { estimateStopLossRiskUsd, getCapitalProtectionLimits, getContractSize, money } from "@/lib/mt5-risk";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const SYMBOL = "XAUUSD";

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

function isGoldSymbol(value: unknown): boolean {
  const name = String(value ?? "").trim();
  return /^XAUUSD(?:[._-].*|[A-Z0-9]*)$/i.test(name) ||
    /^GOLD(?:[._-].*|[A-Z0-9]*)$/i.test(name);
}

function resolveGoldSymbol(rows: any[]): any | null {
  const valid = rows.filter((item) => symbolNameOf(item) && item.exist !== false);
  return valid.find((item) => symbolNameOf(item).toUpperCase() === SYMBOL) ??
    valid.find((item) => /^XAUUSD(?:[._-].*|[A-Z0-9]*)$/i.test(symbolNameOf(item))) ??
    valid.find((item) => symbolNameOf(item).toUpperCase() === "GOLD") ??
    valid.find((item) => /^GOLD(?:[._-].*|[A-Z0-9]*)$/i.test(symbolNameOf(item))) ?? null;
}
const BOT_COMMENT = "KELILELIBOT";
const BOT_MAGIC = 7312026;

function fail(message: string, status = 400) {
  return NextResponse.json({ success: false, placed: false, message }, { status });
}

function tradeClaimIdentity(signal: string, accessId: string, reentryKey: string | null) {
  return {
    p_symbol: "KELILELIBOT:" + accessId + ":XAUUSD" + (reentryKey ? ":REENTRY:" + reentryKey : ""),
    p_signal: reentryKey ? "REENTRY" : signal,
  };
}

async function callTradeClaimRpc(
  functionName: "madarabot_claim_new_signal" | "madarabot_release_trade_claim",
  payload: Record<string, string>
): Promise<any> {
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceKey) {
    throw new Error("Auto Trading kerkon SUPABASE_URL dhe SUPABASE_SERVICE_ROLE_KEY per te bllokuar urdhrat e dyfishte.");
  }
  const response = await fetch(
    `${supabaseUrl.replace(/\/$/, "")}/rest/v1/rpc/${functionName}`,
    {
      method: "POST",
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    }
  );
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(`Supabase nuk konfirmoi ${functionName} (${response.status}): ${detail.slice(0, 240)}`);
  }
  return response.json();
}

async function claimTrade(signal: string, latestCandleAt: string, accessId: string, reentryKey: string | null): Promise<boolean> {
  return Boolean(await callTradeClaimRpc("madarabot_claim_new_signal", {
    ...tradeClaimIdentity(signal, accessId, reentryKey),
    p_latest_candle_at: latestCandleAt,
  }));
}

async function releaseTradeClaim(signal: string, latestCandleAt: string, accessId: string, reentryKey: string | null): Promise<void> {
  await callTradeClaimRpc("madarabot_release_trade_claim", {
    ...tradeClaimIdentity(signal, accessId, reentryKey),
    p_latest_candle_at: latestCandleAt,
  });
}

function roundToDigits(value: number, digits: number) {
  return Number(value.toFixed(Math.min(8, Math.max(0, digits))));
}

export async function POST(request: NextRequest) {
  if (!hasValidKeliAccess(request.cookies.get("keli_access")?.value)) {
    return fail("Sesioni ka skaduar. Hyr perseri ne KeliLeliBot.", 401);
  }
  const accessId = getKeliAccessId(request.cookies.get("keli_access")?.value);
  if (!accessId) return fail("Dil dhe hyr perseri me kodin tend te aksesit per te lidhur MT5.", 401);

  const body = await request.json().catch(() => null);
  const signal = String(body?.signal ?? "").toUpperCase();
  const latestCandleAt = String(body?.latestCandleAt ?? "");
  const confidence = Number(body?.confidence);
  const atrInput = Number(body?.atr);
  const volume = Number(body?.volume);
  const smartTarget = body?.smartTarget === true;
  const manualTargetProfitUsd = Number(body?.manualTargetProfitUsd ?? 0.05);
  const marketContext = body?.marketContext && typeof body.marketContext === "object" ? body.marketContext : {};
  const reentryValue = body?.reentryAfterTicket;
  const reentryAfterTicket = reentryValue == null ? null : Number(reentryValue);
  if (reentryAfterTicket !== null && (!Number.isSafeInteger(reentryAfterTicket) || reentryAfterTicket <= 0)) {
    return fail("Identifikuesi i rihyrjes nuk eshte valid.");
  }

  if (signal !== "BUY" && signal !== "SELL") {
    return fail("Nuk ka sinjal BUY/SELL per ekzekutim.");
  }
  // Signal timestamps are generated by /api/signals in UTC ISO format.
  // Also accept legacy provider strings without an offset as UTC, and epoch
  // timestamps in seconds/milliseconds, so browser/server timezone parsing
  // cannot shift an otherwise valid M5 candle.
  function parseSignalCandleTime(value: string): number {
    const raw = value.trim();
    if (/^\d{10}(?:\.\d+)?$/.test(raw)) return Number(raw) * 1000;
    if (/^\d{13}$/.test(raw)) return Number(raw);

    const hasTimezone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw);
    const normalized = hasTimezone
      ? raw
      : raw.replace(" ", "T") + "Z";
    return Date.parse(normalized);
  }

  const candleTime = parseSignalCandleTime(latestCandleAt);
  const now = Date.now();
  const candleAgeMs = now - candleTime;
  // Keep the 10-minute stale-data safety limit and 60-second future-clock
  // tolerance. Only timestamp interpretation changes; BUY/SELL/WAIT logic
  // and all trade-risk checks remain untouched.
  if (!Number.isFinite(candleTime) || candleAgeMs < -60000 || candleAgeMs > 10 * 60 * 1000) {
    return fail("Sinjali eshte i vjeter ose koha e qiririt nuk eshte valide.");
  }
  if (!Number.isFinite(confidence) || confidence < 80) {
    return fail("SAFE MODE: Confidence duhet te jete te pakten 80/100. Sinjali u refuzua.");
  }
  if (!Number.isFinite(atrInput) || atrInput <= 0) {
    return fail("Sinjali nuk ka ATR valide per llogaritjen e Stop Loss dhe Take Profit.");
  }
  if (!Number.isFinite(volume) || volume < 0.01 || volume > 100) {
    return fail("Lot Size duhet te jete nga 0.01 deri ne 100.");
  }
  if (!smartTarget && (!Number.isFinite(manualTargetProfitUsd) || manualTargetProfitUsd <= 0 || manualTargetProfitUsd > 1000000)) {
    return fail("Manual Trade Target duhet te jete me i madh se zero.");
  }

  try {
    const connection = await getMT5Connection(accessId);
    if (!connection) return fail("Lidh fillimisht llogarine tende MT5 ne panel.", 409);
    const terminalId = connection.terminal_id;
    const snapshot = await getMetaRpcSnapshot(terminalId);
    if (!snapshot.account.terminalConnected || !snapshot.account.tradeAllowed) {
      return fail("MT5 nuk eshte i lidhur ose tregtimi nuk lejohet ne terminal.", 409);
    }
    // Allow both verified DEMO and REAL/LIVE accounts. Reject contest and
    // unknown modes rather than silently enabling orders on an unclassified account.
    const rawTradeMode = snapshot.account.tradeMode;
    const accountTradeMode = String(rawTradeMode ?? "").trim().toUpperCase();
    const numericTradeMode = Number(rawTradeMode);
    const isDemoAccount =
      accountTradeMode.includes("DEMO") ||
      (rawTradeMode !== null && rawTradeMode !== "" && Number.isFinite(numericTradeMode) && numericTradeMode === 0);
    const isLiveAccount =
      accountTradeMode.includes("REAL") ||
      accountTradeMode.includes("LIVE") ||
      (rawTradeMode !== null && rawTradeMode !== "" && Number.isFinite(numericTradeMode) && numericTradeMode === 2);
    if (!isDemoAccount && !isLiveAccount) {
      return fail(
        "Lloji i llogarise MT5 nuk u njoh (" + (accountTradeMode || "pa informacion") + "). Lejohen vetem DEMO ose LIVE/REAL; asnje urdher nuk u dergua.",
        409
      );
    }

    // Reversal protection: close only this bot's ordinary XAUUSD position
    // when a fresh, validated signal confirms the opposite direction.
    // Never touch manual trades or the isolated Micro engine.
    const reversalPosition = snapshot.positions.find((position: any) => {
      const magic = Number(position.magic ?? 0);
      const comment = String(position.comment || "").toUpperCase();
      const isManagedBot = magic === BOT_MAGIC ||
        (comment.startsWith(BOT_COMMENT) && magic !== 7312027 && !comment.startsWith("KELILELIBOT_MICRO"));
      return isManagedBot && isGoldSymbol(position.symbol) &&
        ((signal === "BUY" && String(position.side).toUpperCase() === "SELL") ||
         (signal === "SELL" && String(position.side).toUpperCase() === "BUY"));
    });

    if (reversalPosition) {
      const claimedForReversal = await claimTrade(signal, latestCandleAt, accessId, null);
      if (!claimedForReversal) {
        return NextResponse.json({
          success: true, placed: false, duplicate: true,
          message: "Sinjali i ketij qiri eshte trajtuar tashme; nuk perseritet mbyllja.",
        });
      }
      try {
        await metaRpc("/OrderClose", { ticket: reversalPosition.ticket }, terminalId);
        const verification = await getMetaRpcSnapshot(terminalId);
        const stillOpen = verification.positions.some((position: any) =>
          Number(position.ticket) === Number(reversalPosition.ticket)
        );
        if (stillOpen) {
          await releaseTradeClaim(signal, latestCandleAt, accessId, null);
          return fail("Mbrojtja kunder sinjalit te kundert: MT5 nuk konfirmoi mbylljen. Nuk u hap pozicion i ri.", 503);
        }
        return NextResponse.json({
          success: true,
          placed: false,
          reversed: true,
          message: `Pozicioni BOT #${reversalPosition.ticket} u mbyll nga sinjali i kundert ${signal}. Nuk u hap pozicion i ri ne te njejtin veprim.`,
          closedTicket: reversalPosition.ticket,
          signal,
          latestCandleAt,
        });
      } catch (closeError) {
        await releaseTradeClaim(signal, latestCandleAt, accessId, null).catch(() => undefined);
        throw closeError;
      }
    }

    const existingBotPosition = snapshot.positions.find((position: any) =>
      isGoldSymbol(position.symbol) &&
      String(position.comment || "").toUpperCase().startsWith(BOT_COMMENT)
    );
    if (existingBotPosition) {
      return NextResponse.json({
        success: true,
        placed: false,
        message: `KeliLeliBot ka tashme nje pozicion XAUUSD te hapur (#${existingBotPosition.ticket}).`,
      });
    }

    // Query the two common broker names directly first. The REST endpoint expects
    // a real symbolName; an explicitly empty string can be treated differently
    // from an omitted filter by some gateway versions.
    const symbolRows: any[] = [];
    for (const candidate of ["XAUUSD", "XAUUSD.s", "GOLD"]) {
      try {
        const response = await metaRpc("/SymbolParamsMany", { symbolName: candidate }, terminalId);
        symbolRows.push(...collectSymbolRows(response));
      } catch {
        // A broker may not expose this exact spelling; try the other spelling.
      }
    }

    // If direct queries do not find a supported name, inspect the broker inventory
    // for XAUUSD suffixes (for example XAUUSDm) or GOLD aliases.
    if (!resolveGoldSymbol(symbolRows)) {
      try {
        const allSymbolsResponse = await metaRpc("/SymbolParamsMany", {}, terminalId);
        symbolRows.push(...collectSymbolRows(allSymbolsResponse));
      } catch {
        // Preserve the direct-query result so the user gets a clear symbol error.
      }
    }

    const symbolInfo = resolveGoldSymbol(symbolRows);
    if (!symbolInfo || symbolInfo.exist === false) {
      const availableGold = symbolRows
        .map((item: any) => symbolNameOf(item))
        .filter((name: string) => /XAU|GOLD/i.test(name))
        .slice(0, 12);
      return fail(
        availableGold.length
          ? `Brokeri nuk ktheu XAUUSD standard, por gjeti: ${availableGold.join(", ")}. Duhet verifikuar simboli i sakte i arit para tregtimit.`
          : "MetaRPC nuk gjeti XAUUSD ne specifikimet e simbolit. Kontrollo emrin e instrumentit ne Market Watch te brokerit; asnje urdher nuk u dergua.",
        409
      );
    }

    const brokerSymbol = symbolNameOf(symbolInfo);
    const selected = await metaRpc("/SymbolSelect", { symbol: brokerSymbol, select: true }, terminalId);
    if (selected?.success === false) {
      return fail(`MetaRPC nuk arriti te aktivizoje ${brokerSymbol} ne Market Watch.`, 409);
    }

    const minVolume = Number(symbolInfo.volumeMin ?? 0.01);
    const maxVolume = Number(symbolInfo.volumeMax ?? 100);
    const volumeStep = Number(symbolInfo.volumeStep ?? 0.01);
    if (volume < minVolume || volume > maxVolume || volumeStep <= 0 ||
        Math.abs((volume - minVolume) / volumeStep - Math.round((volume - minVolume) / volumeStep)) > 0.000001) {
      return fail(`Loti ${volume} nuk lejohet per XAUUSD. Minimumi: ${minVolume}, maksimumi: ${maxVolume}, hapi: ${volumeStep}.`, 409);
    }

    // SymbolParamsMany is for contract specifications, not a guaranteed live quote.
    // Read the latest broker tick immediately before placing the order.
    const tick = await metaRpc("/SymbolInfoTick", { symbol: brokerSymbol }, terminalId);
    const bid = Number(tick?.bid ?? tick?.Bid);
    const ask = Number(tick?.ask ?? tick?.Ask);
    const tickTime = Number(tick?.time_msc ?? tick?.timeMsc ?? tick?.time ?? tick?.Time ?? 0);
    const tickTimeMs = tickTime > 1e12 ? tickTime : tickTime > 0 ? tickTime * 1000 : 0;
    // MT5 tick timestamps use broker-server time, which can be ahead of UTC.
    // Normalize the broker's whole/quarter-hour offset before checking freshness.
    const rawTickAgeMs = tickTimeMs > 0 ? Date.now() - tickTimeMs : Number.POSITIVE_INFINITY;
    const brokerClockOffsetMs = Number.isFinite(rawTickAgeMs)
      ? Math.round(rawTickAgeMs / (15 * 60 * 1000)) * (15 * 60 * 1000)
      : 0;
    const tickAgeMs = rawTickAgeMs - brokerClockOffsetMs;
    const point = Number(symbolInfo.point);
    const digits = Number(symbolInfo.digits);
    const stopsLevel = Number(symbolInfo.tradeStopsLevel ?? 0);
    if (![bid, ask, point, digits].every(Number.isFinite) || bid <= 0 || ask <= 0 || ask < bid || point <= 0) {
      return fail(
        `MetaRPC nuk ktheu tick te vlefshem per ${brokerSymbol}: Bid=${bid}, Ask=${ask}. Urdhri nuk u dergua.`,
        503
      );
    }
    if (!Number.isFinite(tickAgeMs) || tickAgeMs < -5000 || tickAgeMs > 10000) {
      return fail(
        `Cmimi i MT5 per ${brokerSymbol} eshte i vjeter ose pa timestamp te vlefshem (mosha: ${Number.isFinite(tickAgeMs) ? Math.round(tickAgeMs / 1000) + "s" : "unknown"}). Urdhri u ndal per siguri.`,
        503
      );
    }

    // Dynamic spread guard: compare the live broker spread with M5 ATR.
    // The absolute floor avoids rejecting normal gold spreads on finer-point symbols.
    const liveSpread = ask - bid;
    const maxAllowedSpread = Math.max(point * 5, Math.min(atrInput * 0.20, 0.15));
    if (!Number.isFinite(liveSpread) || liveSpread <= 0 || liveSpread > maxAllowedSpread) {
      return fail(
        `Hyrja u bllokua nga Spread Protection: spread aktual ${roundToDigits(liveSpread, digits)}, maksimumi i lejuar ${roundToDigits(maxAllowedSpread, digits)}. Prit kushte me te mira.`,
        409
      );
    }

    // Recalculate SL/TP from the freshest broker tick, never from cached symbol specs.
    const minDistance = Math.max(0, stopsLevel) * point;
    const riskDistance = Math.max(atrInput * 1.5, minDistance + point);
    const entryPrice = signal === "BUY" ? ask : bid;
    const direction = signal === "BUY" ? 1 : -1;
    // Smart Target adapts to confidence, momentum and relative tick volume.
    // Manual mode converts the selected cash target into an XAUUSD price distance.
    const contractSize = getContractSize(symbolInfo);
    if (contractSize === null) {
      return fail("SAFE MODE: mungon Contract Size nga specifikimet MT5; TP nuk mund te llogaritet.", 409);
    }
    const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
    const momentumScore = Number(marketContext.momentumScore);
    const relativeVolume = Number(marketContext.relativeVolume);
    const volumeQuality = Number.isFinite(relativeVolume)
      ? clamp((relativeVolume / 1.5) * 100, 0, 100)
      : 50;
    const signalQuality = clamp(
      confidence * 0.5 +
      (Number.isFinite(momentumScore) ? clamp(momentumScore, 0, 100) : confidence) * 0.3 +
      volumeQuality * 0.2,
      0, 100
    );
    const rewardMultiple = roundToDigits(1.2 + clamp((signalQuality - 50) / 50, 0, 1) * 1.8, 2);
    const targetDistance = smartTarget
      ? Math.max(riskDistance * rewardMultiple, liveSpread * 2.5, minDistance + point)
      : manualTargetProfitUsd / (contractSize * volume);
    if (!Number.isFinite(targetDistance) || targetDistance <= 0 ||
        (!smartTarget && targetDistance <= liveSpread + minDistance)) {
      return fail("Manual Target eshte shume i vogel krahasuar me spread-in dhe distancen minimale te brokerit. Rrite objektivin ose perdor Smart Target.", 409);
    }
    const stopLoss = roundToDigits(entryPrice - direction * riskDistance, digits);
    const takeProfit = roundToDigits(entryPrice + direction * targetDistance, digits);
    const estimatedGrossTargetUsd = targetDistance * contractSize * volume;

    if (signal === "BUY" && !(stopLoss < bid - minDistance && takeProfit > ask + minDistance)) {
      return fail("BUY u bllokua: SL/TP nuk kalojne distancen minimale te brokerit.", 409);
    }
    if (signal === "SELL" && !(stopLoss > ask + minDistance && takeProfit < bid - minDistance)) {
      return fail("SELL u bllokua: SL/TP nuk kalojne distancen minimale te brokerit.", 409);
    }

    // SAFE MODE: size risk from the broker's live contract specification.
    // Fail closed if contract size/equity is missing; never guess tick-value units.
    const protection = getCapitalProtectionLimits(snapshot.account.equity);
    const riskBudget = protection.riskBudgetUsd;
    const rawEstimatedRisk = contractSize === null ? null : estimateStopLossRiskUsd({
      entry: entryPrice, stopLoss, volume, contractSize,
    });
    const estimatedRisk = rawEstimatedRisk === null
      ? null
      : rawEstimatedRisk * protection.costBuffer;
    if (String(snapshot.account.currency || "").toUpperCase() !== "USD") {
      return fail("SAFE MODE: llogaritja e riskut kerkon llogari ne USD; urdhri u ndal.", 409);
    }
    if (contractSize === null || riskBudget === null || estimatedRisk === null) {
      return fail("SAFE MODE: mungon Contract Size ose Equity valide nga MT5. Nuk behet hamendesim i riskut.", 409);
    }
    if (estimatedRisk > riskBudget) {
      return fail(
        `MADARA CAPITAL PROTECTION: rreziku i vleresuar me rezerve kostosh ${money(estimatedRisk)} tejkalon kufirin ${protection.riskPercent}% (${money(riskBudget)}) me ${volume} lot. Urdhri u refuzua.`,
        409
      );
    }

    let claimed = await claimTrade(
      signal,
      latestCandleAt,
      accessId,
      reentryAfterTicket ? String(reentryAfterTicket) : null
    );

    // A claim that already exists means this candle (or this close-triggered
    // re-entry) has already been processed. Do not create a second recovery
    // claim: that fallback caused confusing duplicate-entry warnings.
    if (!claimed) {
      return NextResponse.json({
        success: true,
        placed: false,
        duplicate: true,
        message: "",
      });
    }

    const result = await metaRpc("/OrderSend", {
      symbol: brokerSymbol,
      operation: signal === "BUY" ? "Tmt5OrderTypeBuy" : "Tmt5OrderTypeSell",
      volume,
      slippage: 20,
      stopLoss,
      takeProfit,
      comment: BOT_COMMENT,
      expertId: BOT_MAGIC,
    }, terminalId);

    const returnedCode = Number(result?.returnedCode);
    if (!Number.isFinite(returnedCode)) {
      // The response is ambiguous: keep the claim so a timeout/partial response
      // cannot cause a second order if MT5 actually accepted the first one.
      return fail("MT5 nuk ktheu kod konfirmimi per OrderSend. Tentimi u mbajt i bllokuar per te shmangur nje urdher te dyfishte; kontrollo pozicionet MT5.", 503);
    }
    if (returnedCode !== 10009 && returnedCode !== 10008) {
      const description = String(result?.returnedCodeDescription || result?.returnedStringCode || "MT5 nuk e pranoi urdhrin.");
      try {
        await releaseTradeClaim(signal, latestCandleAt, accessId, reentryAfterTicket ? String(reentryAfterTicket) : null);
      } catch {
        return fail(`OrderSend u refuzua (${returnedCode}): ${description}. Nuk u lirua bllokimi ne Supabase, prandaj tentimi tjeter nuk do te lejohet ende.`, 503);
      }
      return fail(`OrderSend u refuzua (${returnedCode}): ${description}. Mund te provohet perseri ne te njejtin qiri M5.`, 502);
    }

    return NextResponse.json({
      success: true,
      placed: true,
      message: `${signal} XAUUSD u hap ne llogarine MT5 me ${volume} lot. ${smartTarget ? `Smart Target ~${money(estimatedGrossTargetUsd)}` : `Manual TP ${money(manualTargetProfitUsd)}`}. Ticket: ${result?.order ?? result?.deal ?? "—"}.`,
      ticket: result?.order ?? null,
      deal: result?.deal ?? null,
      volume: Number(result?.volume ?? volume),
      price: Number(result?.price ?? 0),
      stopLoss,
      takeProfit,
      rewardMultiple: smartTarget ? rewardMultiple : null,
      estimatedGrossTargetUsd: roundToDigits(estimatedGrossTargetUsd, 2),
      targetMode: smartTarget ? "SMART" : "MANUAL",
      signal,
      latestCandleAt,
    });
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Gabim gjate dergimit te urdhrit ne MetaRPC.", 503);
  }
}
