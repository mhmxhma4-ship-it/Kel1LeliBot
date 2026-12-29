import { setTimeout as sleep } from "node:timers/promises";

const baseUrl = (process.env.KELI_APP_URL || "").replace(/\/$/, "");
const secret = process.env.CRON_SECRET || "";
const intervalMs = Math.max(1000, Math.min(60000, Number(process.env.SIGNAL_MONITOR_INTERVAL_MS || 5000)));

if (!baseUrl || !secret) {
  console.error("Worker configuration missing: set KELI_APP_URL and CRON_SECRET.");
  process.exit(1);
}

const endpoint = `${baseUrl}/api/cron/signal-monitor`;
let stopping = false;

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    stopping = true;
    console.log(`Received ${signal}; stopping signal monitor.`);
  });
}

console.log(`KeliLeliBot signal monitor started. Interval: ${intervalMs}ms.`);

while (!stopping) {
  const startedAt = Date.now();
  try {
    const response = await fetch(endpoint, {
      method: "GET",
      headers: { Authorization: `Bearer ${secret}`, Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(55000),
    });
    const body = await response.text();
    if (!response.ok) {
      console.error(`Signal monitor HTTP ${response.status}: ${body.slice(0, 500)}`);
    } else {
      let result = {};
      try { result = JSON.parse(body); } catch {}
      console.log(`Signal check OK: ${result.signal || "checked"}`);
    }
  } catch (error) {
    console.error("Signal monitor request failed:", error instanceof Error ? error.message : error);
  }

  const remaining = Math.max(0, intervalMs - (Date.now() - startedAt));
  if (!stopping && remaining > 0) await sleep(remaining);
}

console.log("KeliLeliBot signal monitor stopped.");
