import { NextRequest, NextResponse } from "next/server";
import { getKeliAccessId, hasValidKeliAccess } from "@/lib/mt5-auth";
import { getMT5Connection } from "@/lib/mt5-connections";
import { metaRpc, normalizePositions } from "@/lib/metarpc";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MICRO_MAGIC = 7312027;
const MICRO_COMMENT = "KELILELIBOT_MICRO";

function error(message: string, status = 400) {
  return NextResponse.json({ success: false, error: message }, { status });
}

function isMicroPosition(position: any) {
  const magic = Number(position.magic ?? position.expertId ?? position.expert_id ?? 0);
  const comment = String(position.comment ?? "").trim().toUpperCase();
  // Require both dedicated identifiers: normal BOT and MANUAL positions are excluded.
  return magic === MICRO_MAGIC && comment.startsWith(MICRO_COMMENT);
}

function netProfit(position: any) {
  const value = Number(position.total_profit ?? (Number(position.profit ?? 0) + Number(position.swap ?? 0)));
  return Number.isFinite(value) ? value : Number.NEGATIVE_INFINITY;
}

export async function POST(request: NextRequest) {
  const token = request.cookies.get("keli_access")?.value;
  if (!hasValidKeliAccess(token)) return error("Sesioni ka skaduar. Hyr perseri.", 401);
  const accessId = getKeliAccessId(token);
  if (!accessId) return error("Identiteti i aksesit mungon.", 401);

  const body = await request.json().catch(() => null);
  const enabled = body?.enabled === true;
  const targetProfit = Number(body?.targetProfit);
  if (enabled && (!Number.isFinite(targetProfit) || targetProfit < 1 || targetProfit > 5)) {
    return error("Objektivi Micro Profit duhet te jete nga $1 deri ne $5.");
  }

  try {
    const connection = await getMT5Connection(accessId);
    if (!connection) return error("Lidh fillimisht llogarine MT5.", 409);

    const raw = await metaRpc(
      "/OpenedOrders",
      { inputSortMode: "Bmt5OpenedOrderSortByOrderTicketIdDesc" },
      connection.terminal_id
    );
    const allPositions = normalizePositions(raw);
    const microPositions = allPositions.filter(isMicroPosition);
    const toClose = enabled
      ? microPositions.filter((position: any) => netProfit(position) >= targetProfit)
      : [];

    const closed = await Promise.all(toClose.map(async (position: any) => {
      await metaRpc("/OrderClose", { ticket: position.ticket }, connection.terminal_id);
      return {
        ticket: position.ticket,
        symbol: position.symbol,
        profit: netProfit(position),
      };
    }));

    const remainingRaw = closed.length
      ? await metaRpc("/OpenedOrders", { inputSortMode: "Bmt5OpenedOrderSortByOrderTicketIdDesc" }, connection.terminal_id)
      : raw;
    const remaining = normalizePositions(remainingRaw).filter(isMicroPosition);

    return NextResponse.json({
      success: true,
      enabled,
      targetProfit: enabled ? targetProfit : null,
      positions: remaining,
      closed,
      checkedAt: new Date().toISOString(),
    }, { headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } });
  } catch (e) {
    return error(e instanceof Error ? e.message : "Gabim gjate kontrollit te Micro Auto Close.", 503);
  }
}
