import { NextRequest, NextResponse } from "next/server";
import { getKeliAccessId, hasValidKeliAccess } from "@/lib/mt5-auth";
import { getMT5Connection } from "@/lib/mt5-connections";
import { metaRpc, normalizePositions } from "@/lib/metarpc";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const token = request.cookies.get("keli_access")?.value;
  if (!hasValidKeliAccess(token)) {
    return NextResponse.json({ success: false, error: "Sesioni ka skaduar." }, { status: 401 });
  }

  const accessId = getKeliAccessId(token);
  if (!accessId) {
    return NextResponse.json({ success: false, error: "Identiteti i aksesit mungon." }, { status: 401 });
  }

  try {
    const connection = await getMT5Connection(accessId);
    if (!connection) {
      return NextResponse.json({ success: false, error: "Nuk ka llogari MT5 te lidhur." }, { status: 409 });
    }

    // Lightweight live refresh: only request open positions/P&L, not full account summary.
    const raw = await metaRpc(
      "/OpenedOrders",
      { inputSortMode: "Bmt5OpenedOrderSortByOrderTicketIdDesc" },
      connection.terminal_id
    );

    return NextResponse.json(
      { success: true, positions: normalizePositions(raw), updatedAt: new Date().toISOString() },
      { headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } }
    );
  } catch (error) {
    return NextResponse.json(
      { success: false, error: error instanceof Error ? error.message : "Nuk u rifreskuan pozicionet MT5." },
      { status: 503 }
    );
  }
}
