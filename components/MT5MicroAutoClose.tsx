"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type MicroPosition = {
  ticket: number;
  symbol: string;
  total_profit?: number;
  profit?: number;
  swap?: number;
};

const panel: React.CSSProperties = {
  marginTop: 16,
  padding: 16,
  borderRadius: 15,
  border: "1px solid rgba(58, 210, 170, .3)",
  background: "linear-gradient(145deg, #081b18, #080d0c)",
};
const field: React.CSSProperties = {
  width: "100%",
  padding: "11px 12px",
  borderRadius: 10,
  border: "1px solid rgba(58,210,170,.3)",
  background: "#080d0c",
  color: "#fff",
  fontSize: 14,
};
const button: React.CSSProperties = {
  borderRadius: 10,
  padding: "11px 14px",
  border: "1px solid rgba(58,210,170,.45)",
  background: "#080d0c",
  color: "#75e8c6",
  fontSize: 12,
  fontWeight: 800,
};

function pnl(position: MicroPosition) {
  const value = Number(position.total_profit ?? (Number(position.profit ?? 0) + Number(position.swap ?? 0)));
  return Number.isFinite(value) ? value : 0;
}

export default function MT5MicroAutoClose() {
  const [enabled, setEnabled] = useState(false);
  const [target, setTarget] = useState("1");
  const [positions, setPositions] = useState<MicroPosition[]>([]);
  const [message, setMessage] = useState("Micro Auto Close eshte i ndalur.");
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const check = useCallback(async (active: boolean) => {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy(true);
    try {
      const response = await fetch("/api/mt5/micro-close", {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: active, targetProfit: Number(target) }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) throw new Error(data.error || `HTTP ${response.status}`);
      setPositions(Array.isArray(data.positions) ? data.positions : []);
      setMessage(data.closed?.length
        ? `Micro Auto Close mbylli ${data.closed.length} pozicion(e): ${data.closed.map((x: any) => "#" + x.ticket).join(", ")}.`
        : active
          ? "Micro Auto Close aktiv: kontrollon vetem pozicionet me etiketen MICRO."
          : "Kontrolli Micro u krye. Asnje pozicion nuk u mbyll.");
      return true;
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Gabim ne Micro Auto Close.");
      return false;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [target]);

  useEffect(() => {
    if (!enabled) return;
    const tick = () => {
      if (document.visibilityState === "visible") void check(true);
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [enabled, check]);

  const toggle = async () => {
    if (enabled) {
      setEnabled(false);
      setMessage("Micro Auto Close u ndal. Auto Close normal nuk u prek.");
      return;
    }
    const amount = Number(target);
    if (!Number.isFinite(amount) || amount < 1 || amount > 5) {
      setMessage("Objektivi duhet te jete nga $1 deri ne $5.");
      return;
    }
    if (await check(true)) setEnabled(true);
  };

  const total = positions.reduce((sum, position) => sum + pnl(position), 0);

  return (
    <section style={panel} aria-labelledby="micro-close-title">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
        <div>
          <div style={{ color: "#75e8c6", fontSize: 10, fontWeight: 900, letterSpacing: 1.5 }}>SEPARATE MT5 MODULE</div>
          <h2 id="micro-close-title" style={{ margin: "7px 0 4px", color: "#fff", fontSize: 19 }}>MICRO PROFIT AUTO CLOSE</h2>
          <div style={{ color: "#a7bbb5", fontSize: 12 }}>Objektiv $1–$5 sipas P/L te raportuar nga MT5 · vetem MICRO</div>
        </div>
        <span style={{ color: enabled ? "#75e8c6" : "#a7bbb5", fontSize: 11, fontWeight: 900 }}>{enabled ? "● ACTIVE" : "○ STOPPED"}</span>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(140px,1fr))", gap: 10, marginTop: 14 }}>
        <label style={{ color: "#d4e5df", fontSize: 11, fontWeight: 800 }}>
          MT5 REPORTED PROFIT TARGET (USD)
          <input type="number" min="1" max="5" step="0.5" value={target} disabled={enabled} onChange={(e) => setTarget(e.target.value)} style={{ ...field, marginTop: 7 }} />
        </label>
        <div style={{ padding: 11, borderRadius: 10, border: "1px solid rgba(58,210,170,.18)", background: "rgba(0,0,0,.18)" }}>
          <div style={{ color: "#a7bbb5", fontSize: 10 }}>MICRO OPEN POSITIONS</div>
          <div style={{ color: "#fff", fontSize: 18, fontWeight: 900, marginTop: 5 }}>{positions.length}</div>
        </div>
        <div style={{ padding: 11, borderRadius: 10, border: "1px solid rgba(58,210,170,.18)", background: "rgba(0,0,0,.18)" }}>
          <div style={{ color: "#a7bbb5", fontSize: 10 }}>MICRO OPEN P/L</div>
          <div style={{ color: total >= 0 ? "#75e8c6" : "#ff8196", fontSize: 18, fontWeight: 900, marginTop: 5 }}>${total.toFixed(2)}</div>
        </div>
      </div>

      <button type="button" onClick={() => void toggle()} disabled={busy} style={{ ...button, marginTop: 13, borderColor: enabled ? "rgba(255,129,150,.5)" : "rgba(58,210,170,.45)", color: enabled ? "#ff9aaa" : "#75e8c6" }}>
        {busy ? "CHECKING..." : enabled ? "STOP MICRO AUTO CLOSE" : "START MICRO AUTO CLOSE"}
      </button>

      <div role="status" aria-live="polite" style={{ marginTop: 11, padding: 10, borderRadius: 9, background: "rgba(0,0,0,.2)", color: "#c5d6d0", fontSize: 11, lineHeight: 1.55, overflowWrap: "anywhere" }}>{message}</div>

      {positions.length > 0 && (
        <div style={{ marginTop: 12, display: "grid", gap: 6 }}>
          {positions.map((position) => (
            <div key={position.ticket} style={{ display: "flex", justifyContent: "space-between", gap: 8, color: "#d4e5df", fontSize: 11 }}>
              <span>#{position.ticket} · {position.symbol}</span>
              <strong style={{ color: pnl(position) >= 0 ? "#75e8c6" : "#ff8196" }}>${pnl(position).toFixed(2)}</strong>
            </div>
          ))}
        </div>
      )}

      <p style={{ margin: "11px 0 0", color: "#8fa69e", fontSize: 10, lineHeight: 1.55 }}>
        Ky modul mbyll vetem pozicionet qe kane njekohesisht magic 7312027 dhe comment KELILELIBOT_MICRO. Nuk prek pozicionet normale BOT ose MANUAL. Duhet qe hyrjet Micro te perdorin keto dy identifikues. Objektivi nuk garanton fitim. MT5 mund te mos perfshije komisionin ne P/L e raportuar; spread dhe slippage ndikojne rezultatin.
      </p>
    </section>
  );
}
