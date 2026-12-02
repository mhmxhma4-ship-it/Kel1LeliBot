"use client";

import { useCallback, useEffect, useRef, useState } from "react";

const panel: React.CSSProperties = {
  marginTop: 16, padding: 16, borderRadius: 15,
  border: "1px solid rgba(58, 210, 170, .3)",
  background: "linear-gradient(145deg, #081b18, #080d0c)",
};
const field: React.CSSProperties = {
  width: "100%", padding: "11px 12px", borderRadius: 10,
  border: "1px solid rgba(58,210,170,.3)", background: "#080d0c",
  color: "#fff", fontSize: 14,
};
const button: React.CSSProperties = {
  borderRadius: 10, padding: "11px 14px",
  border: "1px solid rgba(58,210,170,.45)", background: "#080d0c",
  color: "#75e8c6", fontSize: 12, fontWeight: 800,
};

type State = { signal?: string; message?: string; ticket?: number | null; rsi?: number | null };

export default function MT5MicroAutoTrading() {
  const [enabled, setEnabled] = useState(false);
  const [volume, setVolume] = useState("0.01");
  const [message, setMessage] = useState("Micro Auto Trading eshte i ndalur.");
  const [signal, setSignal] = useState("WAIT");
  const [busy, setBusy] = useState(false);
  const [lastTrade, setLastTrade] = useState("—");
  const busyRef = useRef(false);

  const run = useCallback(async (active: boolean) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const response = await fetch("/api/mt5/micro-trade", {
        method: "POST", cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: active, volume: Number(volume) }),
      });
      const data: State & { success?: boolean; error?: string; placed?: boolean } = await response.json();
      if (!response.ok || !data.success) throw new Error(data.error || data.message || `HTTP ${response.status}`);
      setSignal(data.signal || "WAIT");
      setMessage(data.message || "Kontrolli Micro u krye.");
      if (data.placed) setLastTrade(data.message || "Micro trade u hap.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Gabim ne Micro Auto Trading.");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [volume]);

  useEffect(() => {
    if (!enabled) return;
    void run(true);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void run(true);
    }, 5000);
    const onVisible = () => {
      if (document.visibilityState === "visible") void run(true);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled, run]);

  const toggle = async () => {
    if (enabled) {
      setEnabled(false);
      setMessage("Micro Auto Trading u ndal. Pozicionet ekzistuese nuk mbyllen nga ky buton; perdor Micro Auto Close.");
      return;
    }
    const lot = Number(volume);
    if (!Number.isFinite(lot) || lot < 0.01 || lot > 100) {
      setMessage("Vendos lot nga 0.01 deri ne 100. Brokeri do te kontrolloje minimumin dhe hapin.");
      return;
    }
    setEnabled(true);
    setMessage("Micro Auto Trading po aktivizohet; po kontrollon sinjalin e pare.");
  };

  return (
    <section style={panel} aria-labelledby="micro-trading-title">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
        <div>
          <div style={{ color: "#75e8c6", fontSize: 10, fontWeight: 900, letterSpacing: 1.5 }}>INDEPENDENT XAUUSD ENGINE</div>
          <h2 id="micro-trading-title" style={{ margin: "7px 0 4px", color: "#fff", fontSize: 19 }}>MICRO SCALPING AUTO TRADING</h2>
          <div style={{ color: "#a7bbb5", fontSize: 12 }}>Hyrje automatike M1 + konfirmim M5 · vetem pozicione MICRO</div>
        </div>
        <span style={{ color: enabled ? "#75e8c6" : "#a7bbb5", fontSize: 11, fontWeight: 900 }}>{enabled ? "● ACTIVE" : "○ STOPPED"}</span>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(130px,1fr))", gap: 10, marginTop: 14 }}>
        <label style={{ color: "#d4e5df", fontSize: 11, fontWeight: 800 }}>
          MICRO LOT SIZE
          <input type="number" min="0.01" max="100" step="0.01" value={volume} disabled={enabled} onChange={e => setVolume(e.target.value)} style={{ ...field, marginTop: 7 }} />
        </label>
        <div style={{ padding: 11, borderRadius: 10, border: "1px solid rgba(58,210,170,.18)", background: "rgba(0,0,0,.18)" }}>
          <div style={{ color: "#a7bbb5", fontSize: 10 }}>LATEST MICRO SIGNAL</div>
          <div style={{ color: signal === "BUY" ? "#75e8c6" : signal === "SELL" ? "#ff8196" : "#fff", fontSize: 18, fontWeight: 900, marginTop: 5 }}>{signal}</div>
        </div>
      </div>

      <button type="button" onClick={() => void toggle()} disabled={busy} style={{ ...button, marginTop: 13, borderColor: enabled ? "rgba(255,129,150,.5)" : "rgba(58,210,170,.45)", color: enabled ? "#ff9aaa" : "#75e8c6" }}>
        {busy ? "CONNECTING..." : enabled ? "STOP MICRO AUTO TRADING" : "START MICRO AUTO TRADING"}
      </button>

      <div role="status" aria-live="polite" style={{ marginTop: 11, padding: 10, borderRadius: 9, background: "rgba(0,0,0,.2)", color: "#c5d6d0", fontSize: 11, lineHeight: 1.55, overflowWrap: "anywhere" }}>{message}</div>
      <div style={{ marginTop: 9, color: "#a7bbb5", fontSize: 10 }}>Hyrja e fundit: {lastTrade}</div>

      <p style={{ margin: "11px 0 0", color: "#8fa69e", fontSize: 10, lineHeight: 1.55 }}>
        Strategjia kerkon EMA 9/21 dhe RSI ne M1, me drejtim te njejte ne M5. Ka maksimumi nje pozicion Micro te hapur. Per mbylljen automatike, ndiz vecmas panelin MICRO PROFIT AUTO CLOSE dhe cakto target $1–$5. STOP ndalon hyrjet e reja, nuk mbyll pozicionet ekzistuese. Testoje fillimisht ne DEMO; fitimi nuk garantohet.
      </p>
    </section>
  );
}
