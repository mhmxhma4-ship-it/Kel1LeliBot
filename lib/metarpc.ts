const BASE = "https://mt5.mrpc.pro";

function apiKey() {
  const key = process.env.MRPC_API_KEY;
  if (!key) throw new Error("MetaRPC nuk eshte konfiguruar. Mungon MRPC_API_KEY ne Vercel.");
  return key;
}

export async function metaRpc(
  path: string,
  params: Record<string, string | number | boolean>,
  terminalId: string
) {
  if (!terminalId) throw new Error("Nuk ka terminal MT5 te lidhur me kete perdorues.");
  const url = new URL(path, BASE);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));

  const response = await fetch(url.toString(), {
    method: "GET",
    headers: { APIKey: apiKey(), id: terminalId },
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const message = payload?.error?.errorMessage || payload?.error?.message ||
      payload?.message || payload?.error || `MetaRPC HTTP ${response.status}`;
    throw new Error(String(message));
  }
  if (payload?.error) {
    throw new Error(String(payload.error.errorMessage || payload.error.message || payload.error));
  }
  return payload?.data ?? payload;
}

export async function connectMetaRpcAccount(input: {
  login: number;
  password: string;
  server: string;
  name: string;
}) {
  const response = await fetch(`${BASE}/ConnectEx`, {
    method: "POST",
    headers: {
      APIKey: apiKey(),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      user: input.login,
      password: input.password,
      mtClusterName: input.server,
      timeoutSeconds: 42,
      // MetaRPC already has legacy terminal IDs created with an empty name.
      // Keep this field empty so ConnectEx reuses that existing terminal instead
      // of rejecting it because the requested name differs.
      name: "",
      expiration: 0,
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(47000),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || payload?.error || !payload?.data?.terminalInstanceGuid) {
    const message = payload?.error?.errorMessage ||
      payload?.error?.mqlErrorDescription ||
      payload?.error?.message ||
      payload?.message ||
      (typeof payload?.error === "string" ? payload.error : "") ||
      `MetaRPC ConnectEx deshtoi (HTTP ${response.status}).`;
    throw new Error(String(message));
  }
  return String(payload.data.terminalInstanceGuid);
}

export function normalizePositions(raw: any): any[] {
  const candidates = [
    raw?.positionInfos,
    raw?.positions,
    raw?.orders,
    raw?.openedOrders,
    raw?.items,
    raw?.data,
    raw,
  ];
  const rows = candidates.find(Array.isArray) || [];
  return rows.map((item: any) => {
    const type = String(item.type ?? item.orderType ?? item.positionType ?? "").toUpperCase();
    const side = type.includes("SELL") || type === "1" ? "SELL" :
      type.includes("BUY") || type === "0" ? "BUY" : type;
    const profit = Number(item.profit ?? item.currentProfit ?? 0);
    const swap = Number(item.swap ?? 0);
    return {
      ticket: Number(item.ticket ?? item.order ?? item.position ?? item.orderTicket),
      magic: Number(item.magic ?? item.magicNumber ?? item.expertId ?? 0),
      symbol: String(item.symbol ?? item.symbolName ?? ""),
      side,
      volume: Number(item.volume ?? item.lots ?? item.volumeCurrent ?? 0),
      price_open: Number(item.priceOpen ?? item.openPrice ?? item.price ?? 0),
      price_current: Number(item.priceCurrent ?? item.currentPrice ?? 0),
      stop_loss: Number(item.stopLoss ?? item.sl ?? item.stop_loss ?? 0),
      take_profit: Number(item.takeProfit ?? item.tp ?? item.take_profit ?? 0),
      profit,
      swap,
      total_profit: Number(item.totalProfit ?? item.profitTotal ?? (profit + swap)),
      comment: String(item.comment ?? item.orderComment ?? ""),
      raw: item,
    };
  }).filter((p: any) => Number.isFinite(p.ticket) && p.ticket > 0);
}

export async function getMetaRpcSnapshot(terminalId: string) {
  const [account, orders] = await Promise.all([
    metaRpc("/AccountSummary", {}, terminalId),
    metaRpc("/OpenedOrders", { inputSortMode: "Bmt5OpenedOrderSortByOrderTicketIdDesc" }, terminalId),
  ]);
  return {
    account: {
      login: account.accountLogin,
      server: account.accountCompanyName,
      name: account.accountUserName,
      currency: account.accountCurrency,
      balance: Number(account.accountBalance ?? 0),
      equity: Number(account.accountEquity ?? 0),
      margin_free: Number(account.accountMarginFree ?? 0),
      tradeMode: account.accountTradeMode,
      terminalConnected: account.terminalConnected === true,
      tradeAllowed: account.accountTradeAllowed === true && account.terminalTradeAllowed === true,
    },
    positions: normalizePositions(orders),
  };
}
