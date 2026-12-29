import { setTimeout as sleep } from "node:timers/promises";
import { createHmac } from "node:crypto";

const baseUrl = (process.env.KELI_APP_URL || "").replace(/\/$/, "");
const cronSecret = process.env.CRON_SECRET || "";
const accessSecret = process.env.ACCESS_ADMIN_SECRET || "";
const supabaseUrl = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const intervalMs = Math.max(1000, Math.min(30000, Number(process.env.AUTOMATION_WORKER_INTERVAL_MS || 2000)));

if (!baseUrl || !cronSecret || !accessSecret || !supabaseUrl || !serviceKey) {
  console.error("Worker configuration missing: KELI_APP_URL, CRON_SECRET, ACCESS_ADMIN_SECRET, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY.");
  process.exit(1);
}
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => { stopping = true; });

function sessionCookie(accessId) {
  const payload = Buffer.from(JSON.stringify({
    access: true, expiresAt: null, createdAt: Date.now(), accessId
  })).toString("base64url");
  const signature = createHmac("sha256", accessSecret).update(payload).digest("hex");
  return `keli_access=${payload}.${signature}`;
}
async function api(path, accessId, init = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { Cookie: sessionCookie(accessId), Accept: "application/json", ...(init.headers || {}) },
    cache: "no-store",
    signal: AbortSignal.timeout(55000),
  });
  const text = await response.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { error: text.slice(0,300) }; }
  if (!response.ok) throw new Error(`${path} HTTP ${response.status}: ${data.error || data.message || text.slice(0,300)}`);
  return data;
}
async function loadActiveSettings() {
  const response = await fetch(`${supabaseUrl}/rest/v1/mt5_automation_settings?select=access_code_id,auto_close,auto_trading,target_profit,lot_size,close_mode&or=(auto_close.eq.true,auto_trading.eq.true)`, {
    headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` }, cache: "no-store"
  });
  if (!response.ok) throw new Error(`Settings query failed: HTTP ${response.status}`);
  return response.json();
}
async function runAccount(settings) {
  const id = settings.access_code_id;
  // Auto Close runs independently of the phone/app and retains the existing
  // server-side position filtering, P/L calculation and close behavior.
  if (settings.auto_close) {
    const monitor = await api("/api/mt5/monitor", id, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: true, targetProfit: Number(settings.target_profit), mode: settings.close_mode })
    });
    if (settings.auto_trading) {
      const signals = await api("/api/signals", id, { method: "GET" });
      const direction = String(signals.signal || "").toUpperCase();
      if (direction === "BUY" || direction === "SELL") {
        await api("/api/mt5/trade", id, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            signal: direction, latestCandleAt: signals.latestCandleAt || signals.entry?.timestamp,
            confidence: signals.confidence, stopLoss: signals.stopLoss,
            takeProfit: signals.takeProfit, atr: signals.atr,
            volume: Number(settings.lot_size)
          })
        });
      }
      // A position closed by Auto Close may be re-entered on the current valid
      // signal using the existing ticket-scoped claim, matching current UI behavior.
      for (const closed of (monitor.closed || [])) {
        if (closed.source !== "BOT") continue;
        const fresh = await api("/api/signals", id, { method: "GET" });
        const dir = String(fresh.signal || "").toUpperCase();
        if (dir === "BUY" || dir === "SELL") {
          await api("/api/mt5/trade", id, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              signal: dir, latestCandleAt: fresh.latestCandleAt || fresh.entry?.timestamp,
              confidence: fresh.confidence, stopLoss: fresh.stopLoss,
              takeProfit: fresh.takeProfit, atr: fresh.atr,
              volume: Number(settings.lot_size), reentryAfterTicket: closed.ticket
            })
          });
        }
      }
    }
  }
}

console.log(`KeliLeliBot Railway automation worker started. Tick: ${intervalMs}ms.`);
while (!stopping) {
  const started = Date.now();
  try {
    const settings = await loadActiveSettings();
    for (const row of settings) {
      if (stopping) break;
      try { await runAccount(row); }
      catch (error) { console.error(`Automation account ${row.access_code_id}:`, error instanceof Error ? error.message : error); }
    }
  } catch (error) {
    console.error("Automation worker cycle failed:", error instanceof Error ? error.message : error);
  }
  const wait = Math.max(0, intervalMs - (Date.now() - started));
  if (!stopping && wait) await sleep(wait);
}
console.log("KeliLeliBot automation worker stopped.");
