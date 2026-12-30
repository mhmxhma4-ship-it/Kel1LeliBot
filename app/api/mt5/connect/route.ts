import { NextRequest, NextResponse } from "next/server";
import { getKeliAccessId, hasValidKeliAccess } from "@/lib/mt5-auth";
import { getMT5Connection, saveMT5Connection, deleteMT5Connection, MT5TerminalOwnershipConflict } from "@/lib/mt5-connections";
import { connectMetaRpcAccount, getMetaRpcSnapshot, metaRpc } from "@/lib/metarpc";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

function error(message: string, status = 400) {
  return NextResponse.json({ success: false, connected: false, error: message }, { status });
}

// A saved GUID can become invalid when MetaRPC expires or recreates a terminal.
// Treat only this specific condition as a stale connection; other errors must
// still stop the login flow so we do not bypass real account/position checks.
function isMissingTerminalError(value: unknown) {
  const message = value instanceof Error ? value.message : String(value ?? "");
  return /terminal instance.*guid.*not found|guid:.*not found|terminal.*not found/i.test(message);
}

function accountPayload(snapshot: Awaited<ReturnType<typeof getMetaRpcSnapshot>>) {
  return {
    success: true,
    connected: true,
    account: snapshot.account,
    positions: snapshot.positions,
    botPositions: snapshot.positions.filter((p: any) =>
      String(p.comment || "").toUpperCase().startsWith("KELILELIBOT")
    ),
  };
}

async function getLoginSnapshot(terminalId: string) {
  const rawAccount = await metaRpc("/AccountSummary", {}, terminalId);
  const account = {
    login: rawAccount.accountLogin,
    server: rawAccount.accountCompanyName,
    name: rawAccount.accountUserName,
    currency: rawAccount.accountCurrency,
    balance: Number(rawAccount.accountBalance ?? 0),
    equity: Number(rawAccount.accountEquity ?? 0),
    margin_free: Number(rawAccount.accountMarginFree ?? 0),
    tradeMode: rawAccount.accountTradeMode,
    terminalConnected: rawAccount.terminalConnected === true,
    tradeAllowed: rawAccount.accountTradeAllowed === true && rawAccount.terminalTradeAllowed === true,
  };
  let positions: Awaited<ReturnType<typeof getMetaRpcSnapshot>>["positions"] = [];
  try {
    positions = (await getMetaRpcSnapshot(terminalId)).positions;
  } catch {
    // Login status is based on AccountSummary; trading routes still require
    // a complete snapshot before any order or close operation.
  }
  return { account, positions };
}

export async function GET(request: NextRequest) {
  if (!hasValidKeliAccess(request.cookies.get("keli_access")?.value)) {
    return error("Sesioni ka skaduar. Hyr perseri.", 401);
  }
  const accessId = getKeliAccessId(request.cookies.get("keli_access")?.value);
  if (!accessId) return error("Dil dhe hyr perseri me kodin tend te aksesit.", 401);

  try {
    const connection = await getMT5Connection(accessId);
    if (!connection) {
      return NextResponse.json({ success: true, connected: false, account: null, positions: [] });
    }
    const snapshot = await getLoginSnapshot(connection.terminal_id);
    if (!snapshot.account.terminalConnected) {
      return NextResponse.json({
        success: true, connected: false, account: snapshot.account, positions: [],
        error: "Terminali MT5 nuk eshte me i lidhur. Provo ta lidhesh perseri.",
      });
    }
    return NextResponse.json({ ...accountPayload(snapshot), mt5Login: connection.mt5_login, mt5Server: connection.mt5_server });
  } catch (e) {
    return error(e instanceof Error ? e.message : "Nuk u lexua lidhja MT5.", 503);
  }
}

export async function POST(request: NextRequest) {
  if (!hasValidKeliAccess(request.cookies.get("keli_access")?.value)) {
    return error("Sesioni ka skaduar. Hyr perseri.", 401);
  }
  const accessId = getKeliAccessId(request.cookies.get("keli_access")?.value);
  if (!accessId) return error("Dil dhe hyr perseri me kodin tend te aksesit.", 401);

  const body = await request.json().catch(() => null);
  const loginText = String(body?.login ?? "").trim();
  const password = typeof body?.password === "string" ? body.password : "";
  const server = typeof body?.server === "string" ? body.server.trim() : "";

  if (!/^\d{4,20}$/.test(loginText)) return error("MT5 Login duhet te permbaje vetem numra.");
  if (!password || password.length > 128) return error("Vendos password-in e tregtimit MT5.");
  if (!server || server.length > 120) return error("Vendos emrin e sakte te serverit MT5.");
  const login = Number(loginText);
  if (!Number.isSafeInteger(login)) return error("MT5 Login nuk eshte numer valid.");

  let newTerminalId = "";
  try {
    const current = await getMT5Connection(accessId);
    let currentTerminalIsStale = false;

    if (current && current.mt5_login === loginText && current.mt5_server.toLowerCase() === server.toLowerCase()) {
      try {
        const currentSnapshot = await getLoginSnapshot(current.terminal_id);
        if (currentSnapshot.account.terminalConnected) {
          return NextResponse.json({
            ...accountPayload(currentSnapshot),
            message: "Kjo llogari MT5 eshte tashme e lidhur.",
          });
        }
      } catch (e) {
        if (!isMissingTerminalError(e)) throw e;
        currentTerminalIsStale = true;
      }
    }

    if (current && !currentTerminalIsStale) {
      try {
        const oldSnapshot = await getMetaRpcSnapshot(current.terminal_id);
        if (oldSnapshot.positions.length > 0) {
          return error("Nuk mund ta nderrosh llogarine: ke pozicione te hapura ne MT5. Mbylli fillimisht.", 409);
        }
      } catch (e) {
        if (isMissingTerminalError(e)) {
          currentTerminalIsStale = true;
        } else {
          throw e;
        }
      }
    }

    // If the stored GUID no longer exists, do not block login trying to read
    // or disconnect it. ConnectEx must create a fresh terminal instance.
    newTerminalId = await connectMetaRpcAccount({ login, password, server });

    const rawAccount = await metaRpc("/AccountSummary", {}, newTerminalId);
    const account = {
      login: rawAccount.accountLogin,
      server: rawAccount.accountCompanyName,
      name: rawAccount.accountUserName,
      currency: rawAccount.accountCurrency,
      balance: Number(rawAccount.accountBalance ?? 0),
      equity: Number(rawAccount.accountEquity ?? 0),
      margin_free: Number(rawAccount.accountMarginFree ?? 0),
      tradeMode: rawAccount.accountTradeMode,
      terminalConnected: rawAccount.terminalConnected === true,
      tradeAllowed: rawAccount.accountTradeAllowed === true && rawAccount.terminalTradeAllowed === true,
    };

    if (!account.terminalConnected) {
      await metaRpc("/Disconnect", {}, newTerminalId).catch(() => null);
      return error("MetaRPC krijoi terminalin, por MT5 nuk konfirmoi lidhjen.", 502);
    }
    if (String(account.login) !== loginText) {
      await metaRpc("/Disconnect", {}, newTerminalId).catch(() => null);
      return error("Login-i i kthyer nga MT5 nuk perputhet me llogarine e kerkuar.", 409);
    }

    let positions: Awaited<ReturnType<typeof getMetaRpcSnapshot>>["positions"] = [];
    try {
      positions = (await getMetaRpcSnapshot(newTerminalId)).positions;
    } catch {
      positions = [];
    }
    const snapshot = { account, positions };

    await saveMT5Connection({
      access_code_id: accessId,
      terminal_id: newTerminalId,
      mt5_login: loginText,
      mt5_server: server,
      connected_at: new Date().toISOString(),
    });

    if (current && current.terminal_id !== newTerminalId && !currentTerminalIsStale) {
      await metaRpc("/Disconnect", {}, current.terminal_id).catch(() => null);
    }

    return NextResponse.json({
      ...accountPayload(snapshot),
      mt5Login: loginText,
      mt5Server: server,
      message: "MT5 u lidh me sukses. Kjo llogari eshte e vecuar per kodin tend te aksesit.",
    });
  } catch (e) {
    // MetaRPC may return a terminal ID already owned by another access code.
    // Never disconnect that ID here: it may be the other user's live terminal.
    if (newTerminalId && !(e instanceof MT5TerminalOwnershipConflict)) {
      await metaRpc("/Disconnect", {}, newTerminalId).catch(() => null);
    }
    if (e instanceof MT5TerminalOwnershipConflict) {
      return error(e.message, 409);
    }
    return error(e instanceof Error ? e.message : "Lidhja me MT5 deshtoi.", 503);
  }
}

export async function DELETE(request: NextRequest) {
  if (!hasValidKeliAccess(request.cookies.get("keli_access")?.value)) {
    return error("Sesioni ka skaduar. Hyr perseri.", 401);
  }
  const accessId = getKeliAccessId(request.cookies.get("keli_access")?.value);
  if (!accessId) return error("Dil dhe hyr perseri me kodin tend te aksesit.", 401);

  try {
    const connection = await getMT5Connection(accessId);
    if (!connection) return NextResponse.json({ success: true, connected: false });
    const snapshot = await getMetaRpcSnapshot(connection.terminal_id);
    if (snapshot.positions.length > 0) {
      return error("Ka pozicione te hapura. Mbylli para se te shkeputesh MT5; Disconnect nuk i mbyll pozicionet.", 409);
    }
    await metaRpc("/Disconnect", {}, connection.terminal_id);
    await deleteMT5Connection(accessId);
    return NextResponse.json({ success: true, connected: false, message: "MT5 u shkeput. Nuk kishte pozicione te hapura." });
  } catch (e) {
    return error(e instanceof Error ? e.message : "Shkeputja e MT5 deshtoi.", 503);
  }
}
