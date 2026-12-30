import { NextRequest, NextResponse } from "next/server";
import { getKeliAccessId, hasValidKeliAccess } from "@/lib/mt5-auth";
import { getMT5Connection } from "@/lib/mt5-connections";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function config() {
  const url = process.env.SUPABASE_URL?.replace(/\/$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase server configuration is missing.");
  return { url, key };
}
async function db(accessId: string, method: "GET" | "POST", body?: unknown) {
  const { url, key } = config();
  const path = method === "GET"
    ? `mt5_automation_settings?access_code_id=eq.${encodeURIComponent(accessId)}`
    : "mt5_automation_settings?on_conflict=access_code_id";
  const response = await fetch(`${url}/rest/v1/${path}`, {
    method,
    headers: {
      apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json",
      Prefer: method === "POST" ? "resolution=merge-duplicates,return=representation" : "return=representation",
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`Automation settings database error: ${response.status} ${(await response.text()).slice(0,200)}`);
  return response.json();
}
function auth(request: NextRequest) {
  if (!hasValidKeliAccess(request.cookies.get("keli_access")?.value)) return null;
  return getKeliAccessId(request.cookies.get("keli_access")?.value);
}
export async function GET(request: NextRequest) {
  const accessId = auth(request);
  if (!accessId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const rows = await db(accessId, "GET");
    return NextResponse.json({ success: true, settings: rows[0] ?? {
      auto_close: false, auto_trading: false, target_profit: 0.10, lot_size: 0.01, close_mode: "per_position", smart_target: false, manual_target_rr: 3, manual_trade_target_usd: 0.05
    } }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ success: false, error: error instanceof Error ? error.message : "Could not load settings." }, { status: 503 });
  }
}
export async function POST(request: NextRequest) {
  const accessId = auth(request);
  if (!accessId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await request.json().catch(() => null);
  const autoClose = body?.auto_close === true;
  const autoTrading = body?.auto_trading === true;
  const target = Number(body?.target_profit);
  const lot = Number(body?.lot_size);
  const mode = body?.close_mode === "total" ? "total" : "per_position";
  const smartTarget = body?.smart_target === true;
  const manualTargetRR = Number(body?.manual_target_rr ?? 3);
  const manualTradeTargetUsd = Number(body?.manual_trade_target_usd ?? 0.05);
  if (!Number.isFinite(target) || target <= 0 || target > 1000000 ||
      !Number.isFinite(lot) || lot < 0.01 || lot > 100 ||
      !Number.isFinite(manualTargetRR) || manualTargetRR < 0.5 || manualTargetRR > 5 ||
      !Number.isFinite(manualTradeTargetUsd) || manualTradeTargetUsd <= 0 || manualTradeTargetUsd > 1000000) {
    return NextResponse.json({ success: false, error: "Target ose lot size nuk eshte valid." }, { status: 400 });
  }
  try {
    const connection = await getMT5Connection(accessId);
    if ((autoClose || autoTrading) && !connection) {
      return NextResponse.json({ success: false, error: "Lidh fillimisht llogarine MT5." }, { status: 409 });
    }
    const rows = await db(accessId, "POST", {
      access_code_id: accessId, auto_close: autoClose, auto_trading: autoTrading,
      target_profit: target, lot_size: lot, close_mode: mode, smart_target: smartTarget,
      manual_target_rr: manualTargetRR, manual_trade_target_usd: manualTradeTargetUsd, updated_at: new Date().toISOString()
    });
    return NextResponse.json({ success: true, settings: rows[0] });
  } catch (error) {
    return NextResponse.json({ success: false, error: error instanceof Error ? error.message : "Could not save settings." }, { status: 503 });
  }
}
