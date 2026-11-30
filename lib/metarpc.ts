const BASE = "https://mt5.mrpc.pro";

function config() {
  const apiKey = process.env.MRPC_API_KEY;
  const terminalId = process.env.MRPC_TERMINAL_ID;
  if (!apiKey || !terminalId) {
    throw new Error("MetaRPC nuk eshte konfiguruar. Shto MRPC_API_KEY dhe MRPC_TERMINAL_ID ne Vercel Environment Variables.");
  }
  return { apiKey, terminalId };
}

export async function metaRpc(path: string, params: Record<string, string | number | boolean> = {}) {
  const { apiKey, terminalId } = config();
  const url = new URL(path, BASE);
  url.searchParams.set("id", terminalId);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));

  const response = await fetch(url.toString(), {
    method: "GET",
    headers: { APIKey: apiKey, id: terminalId },
    cache: "no-store",
    signal: AbortSignal.timeout(12000),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const message = payload?.error?.message || payload?.message || payload?.error || `MetaRPC HTTP ${response.status}`;
    throw new Error(String(message));
  }
  if (payload?.error) {
    throw new Error(String(payload.error.message || payload.error));
  }
  return payload?.data ?? payload;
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
    const side = type.includes("SELL") || type === "1" ? "SELL" : type.includes("BUY") || type === "0" ? "BUY" : type;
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

export async function getMetaRpcSnapshot() {
  const [account, orders] = await Promise.all([
    metaRpc("/AccountSummary"),
    metaRpc("/OpenedOrders", { inputSortMode: "Bmt5OpenedOrderSortByOrderTicketIdDesc" }),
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
