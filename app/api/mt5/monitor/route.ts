import { NextRequest, NextResponse } from "next/server";
import { getKeliAccessId, hasValidKeliAccess } from "@/lib/mt5-auth";
import { getMT5Connection } from "@/lib/mt5-connections";
import { getMetaRpcSnapshot, metaRpc, normalizePositions } from "@/lib/metarpc";
import { getContractSize } from "@/lib/mt5-risk";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Mode = "per_position" | "total";

const CONTRACT_SIZE_CACHE_TTL_MS = 60 * 60 * 1000;
const contractSizeCache = new Map<string, { value: number; expiresAt: number }>();

async function getCachedContractSize(terminalId: string, symbol: string): Promise<number | null> {
  const key = `${terminalId}:${symbol}`;
  const cached = contractSizeCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const response = await metaRpc("/SymbolParamsMany", { symbolName: symbol }, terminalId);
  const collect = (value: any, depth = 0): number[] => {
    if (depth > 6 || value == null) return [];
    if (Array.isArray(value)) return value.flatMap((item) => collect(item, depth + 1));
    if (typeof value !== "object") return [];
    const own = getContractSize(value);
    return [...(own ? [own] : []), ...Object.values(value).flatMap((item) => collect(item, depth + 1))];
  };
  const size = collect(response).find((value) => Number.isFinite(value) && value > 0);
  if (size) contractSizeCache.set(key, { value: size, expiresAt: Date.now() + CONTRACT_SIZE_CACHE_TTL_MS });
  return size ?? null;
}
function jsonError(message: string, status = 400) {
  return NextResponse.json({ success: false, error: message }, { status });
}

export async function POST(request: NextRequest) {
  if (!hasValidKeliAccess(request.cookies.get("keli_access")?.value)) {
    return jsonError("Sesioni ka skaduar. Hyr perseri ne KeliLeliBot.", 401);
  }
  const accessId = getKeliAccessId(request.cookies.get("keli_access")?.value);
  if (!accessId) return jsonError("Dil dhe hyr perseri me kodin tend te aksesit per te lidhur MT5.", 401);
  const body = await request.json().catch(() => null);
  const enabled = body?.enabled === true;
  const targetProfit = Number(body?.targetProfit);
  const mode: Mode = body?.mode === "total" ? "total" : "per_position";
  const smartTarget = body?.smartTarget === true;
  if (enabled && (!Number.isFinite(targetProfit) || targetProfit <= 0 || targetProfit > 1000000)) {
    return jsonError("Vendos nje objektiv fitimi nga 0.01 deri ne 1,000,000.");
  }

  try {
    const connection = await getMT5Connection(accessId);
    if (!connection) return jsonError("Lidh fillimisht llogarine tende MT5 ne panel.", 409);
    const terminalId = connection.terminal_id;
    // Kontrolli i shpeshte lexon vetem OpenedOrders (nje RPC), pa kerkuar
    // AccountSummary ne cdo cikël. AccountSummary merret ne lidhje dhe pas mbylljes.
    let snapshot: Awaited<ReturnType<typeof getMetaRpcSnapshot>> | null = null;
    const rawOrders = await metaRpc(
      "/OpenedOrders",
      { inputSortMode: "Bmt5OpenedOrderSortByOrderTicketIdDesc" },
      terminalId
    );
    let allOpenPositions = normalizePositions(rawOrders);
    if (!enabled) {
      snapshot = await getMetaRpcSnapshot(terminalId);
      allOpenPositions = snapshot.positions;
    }
    // Keep the dedicated Micro module isolated: normal Auto Close continues
    // managing ordinary BOT and MANUAL positions, but never Micro-tagged trades.
    const isMicroPosition = (position: any) =>
      Number(position.magic ?? position.expertId ?? position.expert_id ?? 0) === 7312027 &&
      String(position.comment ?? "").toUpperCase().startsWith("KELILELIBOT_MICRO");
    const managedPositions = allOpenPositions.filter((position: any) => !isMicroPosition(position));
    const pnl = (p: any) => Number(p.total_profit ?? (p.profit + p.swap));
    const totalOpenProfit = managedPositions.reduce((sum: number, p: any) => sum + pnl(p), 0);

    // Smart Target uses the actual broker TP for each position and converts
    // its price distance to USD using that position's lot and contract size.
    const smartTargets = new Map<number, number>();
    if (enabled && smartTarget) {
      const symbols = [...new Set(managedPositions.map((p: any) => String(p.symbol || "")).filter(Boolean))];
      const contractSizes = new Map<string, number>();
      await Promise.all(symbols.map(async (symbol) => {
        const size = await getCachedContractSize(terminalId, symbol);
        if (size) contractSizes.set(symbol, size);
      }));
      for (const position of managedPositions) {
        const entry = Number(position.price_open ?? position.openPrice ?? 0);
        const takeProfit = Number(position.take_profit ?? position.takeProfit ?? 0);
        const volume = Number(position.volume ?? 0);
        const contractSize = contractSizes.get(String(position.symbol || ""));
        if (entry > 0 && takeProfit > 0 && volume > 0 && contractSize) {
          const threshold = Math.abs(takeProfit - entry) * volume * contractSize;
          if (Number.isFinite(threshold) && threshold > 0) smartTargets.set(Number(position.ticket), threshold);
        }
      }
    }
    const smartTargetPositions = managedPositions.filter((p: any) => smartTargets.has(Number(p.ticket)));
    const smartTargetTotal = smartTargetPositions.reduce(
      (sum: number, p: any) => sum + (smartTargets.get(Number(p.ticket)) || 0), 0
    );
    const toClose = !enabled ? [] : smartTarget
      ? mode === "total"
        ? smartTargetPositions.length === managedPositions.length && managedPositions.length > 0 &&
          totalOpenProfit >= smartTargetTotal ? managedPositions : []
        : managedPositions.filter((p: any) =>
            smartTargets.has(Number(p.ticket)) && pnl(p) >= (smartTargets.get(Number(p.ticket)) || Number.POSITIVE_INFINITY)
          )
      : mode === "total"
        ? totalOpenProfit >= targetProfit ? managedPositions : []
        : managedPositions.filter((p: any) => pnl(p) >= targetProfit);

    const isBotPosition = (position: any) =>
      Number(position.magic ?? position.expertId ?? position.expert_id ?? 0) === 7312026 ||
      String(position.comment ?? "").toUpperCase().startsWith("KELILELIBOT");
    const closed: Array<{ ticket: number; symbol: string; profit: number; source: "BOT" | "MANUAL" }> = [];
    const closeResults = await Promise.all(toClose.map(async (position: any) => {
      await metaRpc("/OrderClose", { ticket: position.ticket }, terminalId);
      return {
        ticket: position.ticket,
        symbol: position.symbol,
        profit: pnl(position),
        source: isBotPosition(position) ? "BOT" as const : "MANUAL" as const,
      };
    }));
    closed.push(...closeResults);
    if (closed.length) snapshot = await getMetaRpcSnapshot(terminalId);
    const remainingPositions = snapshot?.positions ?? allOpenPositions;

    return NextResponse.json({
      success: true,
      ...(snapshot?.account ? { account: snapshot.account } : {}),
      positions: remainingPositions,
      botPositions: remainingPositions.filter((position: any) => !isMicroPosition(position) && isBotPosition(position)),
      autoCloseEnabled: enabled,
      mode,
      targetProfit: enabled && !smartTarget ? targetProfit : null,
      smartTarget,
      smartTargetThresholds: smartTarget ? Object.fromEntries(smartTargets) : {},
      closed,
      checkedAt: new Date().toISOString(),
    });
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : "Gabim ne lidhjen me MetaRPC.", 503);
  }
}
