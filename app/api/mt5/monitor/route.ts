import { NextRequest, NextResponse } from "next/server";
import { hasValidKeliAccess } from "@/lib/mt5-auth";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Mode = "per_position" | "total";

function jsonError(message: string, status = 400) {
  return NextResponse.json({ success: false, error: message }, { status });
}

async function mt5Request(path: string, method: "GET" | "POST" = "GET") {
  const baseUrl = process.env.MT5_SERVICE_URL?.replace(/\/+$/, "");
  const token = process.env.MT5_SERVICE_TOKEN;
  if (!baseUrl || !token) throw new Error("MT5 bridge nuk eshte konfiguruar ne Vercel (MT5_SERVICE_URL / MT5_SERVICE_TOKEN).");
  const response = await fetch(`${baseUrl}${path}`, {
    method, cache: "no-store", signal: AbortSignal.timeout(8000),
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data?.detail || data?.error || `MT5 bridge HTTP ${response.status}`);
  return data;
}

export async function POST(request: NextRequest) {
  if (!hasValidKeliAccess(request.cookies.get("keli_access")?.value)) {
    return jsonError("Sesioni ka skaduar. Hyr perseri ne KeliLeliBot.", 401);
  }
  const body = await request.json().catch(() => null);
  const enabled = body?.enabled === true;
  const targetProfit = Number(body?.targetProfit);
  const mode: Mode = body?.mode === "total" ? "total" : "per_position";
  if (enabled && (!Number.isFinite(targetProfit) || targetProfit <= 0 || targetProfit > 1000000)) {
    return jsonError("Vendos nje objektiv fitimi nga 0.01 deri ne 1,000,000.");
  }
  try {
    let snapshot = await mt5Request("/positions");
    const positions = Array.isArray(snapshot.positions) ? snapshot.positions : [];
    const manualPositions = positions.filter((position: any) => Number(position.magic) === 0);
    const closed: Array<{ ticket: number; symbol: string; profit: number; result: unknown }> = [];
    const pnl = (position: any) => Number(position.total_profit ?? (Number(position.profit || 0) + Number(position.swap || 0)));
    if (enabled && manualPositions.length > 0) {
      const toClose = mode === "total"
        ? manualPositions.reduce((sum: number, position: any) => sum + pnl(position), 0) >= targetProfit ? manualPositions : []
        : manualPositions.filter((position: any) => pnl(position) >= targetProfit);
      for (const position of toClose) {
        const result = await mt5Request(`/close/${encodeURIComponent(String(position.ticket))}`, "POST");
        closed.push({ ticket: Number(position.ticket), symbol: String(position.symbol || ""), profit: pnl(position), result });
      }
      if (closed.length > 0) snapshot = await mt5Request("/positions");
    }
    return NextResponse.json({
      success: true, account: snapshot.account,
      positions: Array.isArray(snapshot.positions) ? snapshot.positions : [],
      autoCloseEnabled: enabled, mode, targetProfit: enabled ? targetProfit : null,
      closed, checkedAt: new Date().toISOString(),
    });
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : "Gabim ne lidhjen me MT5.", 503);
  }
}
