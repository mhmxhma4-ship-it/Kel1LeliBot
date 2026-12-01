import { NextRequest, NextResponse } from "next/server";
import { getKeliAccessId, hasValidKeliAccess } from "@/lib/mt5-auth";
import { getMT5Connection } from "@/lib/mt5-connections";
import { getMetaRpcSnapshot, metaRpc } from "@/lib/metarpc";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Mode = "per_position" | "total";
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
  if (enabled && (!Number.isFinite(targetProfit) || targetProfit <= 0 || targetProfit > 1000000)) {
    return jsonError("Vendos nje objektiv fitimi nga 0.01 deri ne 1,000,000.");
  }

  try {
    const connection = await getMT5Connection(accessId);
    if (!connection) return jsonError("Lidh fillimisht llogarine tende MT5 ne panel.", 409);
    const terminalId = connection.terminal_id;
    let snapshot = await getMetaRpcSnapshot(terminalId);
    // Auto Close zbatohet per cdo pozicion te hapur ne llogari: BOT dhe MANUAL.
    // Ne modalitetin total, objektivi llogaritet mbi P/L e kombinuar te te gjitha pozicioneve.
    const allOpenPositions = snapshot.positions;
    const pnl = (p: any) => Number(p.total_profit ?? (p.profit + p.swap));
    const totalOpenProfit = allOpenPositions.reduce((sum: number, p: any) => sum + pnl(p), 0);
    const toClose = !enabled ? [] : mode === "total"
      ? totalOpenProfit >= targetProfit ? allOpenPositions : []
      : allOpenPositions.filter((p: any) => pnl(p) >= targetProfit);

    const isBotPosition = (position: any) =>
      Number(position.magic ?? position.expertId ?? position.expert_id ?? 0) === 7312026 ||
      String(position.comment ?? "").toUpperCase().startsWith("KELILELIBOT");
    const closed: Array<{ ticket: number; symbol: string; profit: number; source: "BOT" | "MANUAL" }> = [];
    for (const position of toClose) {
      await metaRpc("/OrderClose", { ticket: position.ticket }, terminalId);
      closed.push({ ticket: position.ticket, symbol: position.symbol, profit: pnl(position), source: isBotPosition(position) ? "BOT" : "MANUAL" });
    }
    if (closed.length) snapshot = await getMetaRpcSnapshot(terminalId);

    return NextResponse.json({
      success: true,
      account: snapshot.account,
      positions: snapshot.positions,
      botPositions: snapshot.positions.filter(isBotPosition),
      autoCloseEnabled: enabled,
      mode,
      targetProfit: enabled ? targetProfit : null,
      closed,
      checkedAt: new Date().toISOString(),
    });
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : "Gabim ne lidhjen me MetaRPC.", 503);
  }
}
