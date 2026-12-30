"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type MT5Account = {
  login?: number; server?: string; name?: string; currency?: string;
  balance?: number; equity?: number; margin_free?: number;
};
type MT5Position = {
  ticket: number; magic: number; symbol: string; side: "BUY" | "SELL"; volume: number; comment?: string;
  price_open: number; price_current: number; stop_loss: number; take_profit: number; profit: number; swap: number; total_profit: number;
};
type MonitorResponse = {
  success: boolean; account: MT5Account; positions: MT5Position[];
  closed: Array<{ ticket: number; symbol: string; profit: number; source?: "BOT" | "MANUAL" }>; error?: string;
};

const panel: React.CSSProperties = {
  marginTop: 16, padding: 18, borderRadius: 16,
  border: "1px solid rgba(57, 255, 136, .24)",
  background: "linear-gradient(145deg, #06180d, #030906)",
  boxShadow: "0 14px 38px rgba(0,0,0,.2)",
};
const field: React.CSSProperties = {
  width: "100%", minWidth: 0, padding: "11px 12px", borderRadius: 10,
  border: "1px solid rgba(57,255,136,.30)", background: "#030906",
  color: "#fff", fontSize: 14,
};
const action: React.CSSProperties = {
  borderRadius: 10, padding: "11px 14px",
  border: "1px solid rgba(57,255,136,.38)",
  background: "rgba(57,255,136,.12)", color: "#b7ffd5",
  fontSize: 12, fontWeight: 800,
};
const money = (value: unknown, currency = "USD") => {
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  return new Intl.NumberFormat("en-US", {
    style: "currency", currency: /^[A-Z]{3}$/.test(currency) ? currency : "USD",
    maximumFractionDigits: 2,
  }).format(n);
};

type SmartTargetResult = {
  targetMode: "SMART" | "MANUAL";
  estimatedGrossTargetUsd: number;
  takeProfit: number;
  stopLoss: number;
  rewardMultiple: number | null;
  volume: number;
  price: number;
  signal: string;
  ticket?: number | null;
};

type SignalInput = {
  signal?: string;
  latestCandleAt?: string;
  confidence?: number;
  stopLoss?: number | null;
  takeProfit?: number | null;
  atr?: number | null;
  marketContext?: Record<string, unknown> | null;
};

export default function MT5AutoClose({ signal }: { signal?: SignalInput | null }) {
  const [account, setAccount] = useState<MT5Account | null>(null);
  const [positions, setPositions] = useState<MT5Position[]>([]);
  const [connected, setConnected] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [target, setTarget] = useState("0.10");
  const [lotSize, setLotSize] = useState("0.01");
  const [mode, setMode] = useState<"per_position" | "total">("per_position");
  const [smartTarget, setSmartTarget] = useState(false);
  const [settingsSaved, setSettingsSaved] = useState(false);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [autoTrading, setAutoTrading] = useState(false);
  const [backgroundManaged, setBackgroundManaged] = useState(false);
  const [reentryAfterTicket, setReentryAfterTicket] = useState<number | null>(null);
  const [reentryReadyAt, setReentryReadyAt] = useState<number | null>(null);
  const [tradeMessage, setTradeMessage] = useState("Auto Trading eshte i ndalur.");
  const [lastSmartTargetResult, setLastSmartTargetResult] = useState<SmartTargetResult | null>(null);
  const [message, setMessage] = useState("Lidhja MetaRPC kontrollon llogarine MT5 dhe pozicionet e KeliLeliBot.");
  const [lastCheck, setLastCheck] = useState("");
  const [liveUpdatedAt, setLiveUpdatedAt] = useState("");
  const [mt5Login, setMt5Login] = useState("");
  const [mt5Password, setMt5Password] = useState("");
  const [mt5Server, setMt5Server] = useState("");
  const [connectionBusy, setConnectionBusy] = useState(false);
  const busyRef = useRef(false);
  const livePositionsBusyRef = useRef(false);
  const tradeBusyRef = useRef(false);
  const lastTradeCandleRef = useRef("");

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem("kelilelibot.mt5-autoclose-settings.v1");
      if (raw) {
        const saved = JSON.parse(raw) as { target?: unknown; lotSize?: unknown; mode?: unknown };
        if (typeof saved.target === "string" && Number.isFinite(Number(saved.target)) && Number(saved.target) > 0) setTarget(saved.target);
        if (typeof saved.lotSize === "string" && Number.isFinite(Number(saved.lotSize)) && Number(saved.lotSize) >= 0.01 && Number(saved.lotSize) <= 100) setLotSize(saved.lotSize);
        if (saved.mode === "per_position" || saved.mode === "total") setMode(saved.mode);
        setSettingsSaved(true);
      }
    } catch {
      setSettingsSaved(false);
    } finally {
      setSettingsLoaded(true);
    }
  }, []);

  useEffect(() => {
    let active = true;
    fetch("/api/mt5/automation", { cache: "no-store" })
      .then(async (response) => {
        const data = await response.json();
        if (!active || !response.ok || !data.success) return;
        const settings = data.settings || {};
        setEnabled(settings.auto_close === true);
        setAutoTrading(settings.auto_trading === true);
        if (settings.target_profit != null) setTarget(String(settings.target_profit));
        if (settings.lot_size != null) setLotSize(String(settings.lot_size));
        if (settings.close_mode === "total" || settings.close_mode === "per_position") setMode(settings.close_mode);
        setSmartTarget(settings.smart_target === true);
        setBackgroundManaged(true);
        setMessage("Gjendja e Auto Close / Auto Trading u rikthye nga Railway.");
      })
      .catch(() => undefined);
    return () => { active = false; };
  }, []);

  const saveBackgroundAutomation = useCallback(async (next: {
    auto_close: boolean; auto_trading: boolean;
  }) => {
    const response = await fetch("/api/mt5/automation", {
      method: "POST", cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...next, target_profit: Number(target), lot_size: Number(lotSize), close_mode: mode,
        smart_target: smartTarget, manual_target_rr: 3, manual_trade_target_usd: 0.05
      }),
    });
    const data = await response.json();
    if (!response.ok || !data.success) throw new Error(data.error || "Nuk u ruajt aktivizimi ne Railway.");
    setBackgroundManaged(true);
  }, [target, lotSize, mode, smartTarget]);

  useEffect(() => {
    let active = true;
    fetch("/api/mt5/connect", { cache: "no-store" })
      .then(async (response) => {
        const data = await response.json();
        if (!active) return;
        if (response.ok && data.connected) {
          setAccount(data.account || null);
          setPositions(Array.isArray(data.positions) ? data.positions : []);
          setMt5Login(String(data.mt5Login ?? data.account?.login ?? ""));
          setMt5Server(String(data.mt5Server ?? ""));
          setConnected(true);
          setMessage("Llogaria jote MT5 u rikthye me sukses.");
        } else {
          setConnected(false);
          setAccount(null);
          setPositions([]);
          if (data.error) setMessage(data.error);
        }
      })
      .catch(() => {
        if (active) setMessage("Nuk u verifikua lidhja e ruajtur MT5.");
      });
    return () => { active = false; };
  }, []);

  const checkMT5 = useCallback(async (autoClose: boolean): Promise<boolean> => {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy(true);
    try {
      const response = await fetch("/api/mt5/monitor", {
        method: "POST", cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: autoClose, targetProfit: Number(target), mode, smartTarget }),
      });
      const data = await response.json() as MonitorResponse;
      if (!response.ok || !data.success) throw new Error(data.error || `HTTP ${response.status}`);
      if (data.account) setAccount(data.account);
      setPositions(Array.isArray(data.positions) ? data.positions : []);
      const closedBotPosition = data.closed?.find((item) => item.source === "BOT");
      if (closedBotPosition) {
        setReentryAfterTicket(closedBotPosition.ticket);
        setReentryReadyAt(Date.now());
        setTradeMessage(`Pozicioni BOT #${closedBotPosition.ticket} u mbyll. Po kontrollohet menjehere sinjali aktual per te hapur pozicionin tjeter.`);
      }
      setConnected(true);
      setLastCheck(new Date().toLocaleTimeString());
      setMessage(data.closed?.length
        ? `U mbyllen ${data.closed.length} pozicion(e): ${data.closed.map((x) => `#${x.ticket}`).join(", ")}.`
        : autoClose
          ? "Auto Close aktiv: kontrolli kryhet vetem kur kjo faqe eshte e hapur."
          : "MT5 u lidh me sukses. Pozicionet jane ne vezhgim.");
      return true;
    } catch (error) {
      setConnected(false);
      if (autoClose) setEnabled(false);
      setMessage(error instanceof Error ? error.message : "Lidhja me MT5 deshtoi.");
      return false;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [target, mode, smartTarget, signal?.latestCandleAt]);

  const executeCurrentSignal = useCallback(async () => {
    const direction = String(signal?.signal ?? "").toUpperCase();
    const candle = String(signal?.latestCandleAt ?? "");
    if (backgroundManaged || !autoTrading || document.visibilityState !== "visible" ||
        (direction !== "BUY" && direction !== "SELL") || !candle ||
        tradeBusyRef.current ||
        (reentryAfterTicket !== null && reentryReadyAt !== null && Date.now() < reentryReadyAt) ||
        (reentryAfterTicket === null && lastTradeCandleRef.current === candle)) return;

    tradeBusyRef.current = true;
    try {
      const response = await fetch("/api/mt5/trade", {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          signal: direction,
          latestCandleAt: candle,
          confidence: signal?.confidence,
          stopLoss: signal?.stopLoss,
          takeProfit: signal?.takeProfit,
          atr: signal?.atr,
          volume: Number(lotSize),
          smartTarget,
          manualTargetProfitUsd: 0.05,
          marketContext: signal?.marketContext ?? {},
          reentryAfterTicket,
        }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) throw new Error(data.message || `HTTP ${response.status}`);
      if (data.placed === true && Number.isFinite(Number(data.estimatedGrossTargetUsd)) && Number.isFinite(Number(data.takeProfit))) {
        setLastSmartTargetResult({
          targetMode: data.targetMode === "SMART" ? "SMART" : "MANUAL",
          estimatedGrossTargetUsd: Number(data.estimatedGrossTargetUsd),
          takeProfit: Number(data.takeProfit),
          stopLoss: Number(data.stopLoss),
          rewardMultiple: Number.isFinite(Number(data.rewardMultiple)) ? Number(data.rewardMultiple) : null,
          volume: Number(data.volume ?? lotSize),
          price: Number(data.price ?? 0),
          signal: String(data.signal ?? direction),
          ticket: data.ticket == null ? null : Number(data.ticket),
        });
      }
      if (data.duplicate !== true) {
        setTradeMessage(data.message || "Kontrolli i sinjalit u krye.");
      }
      if (data.placed === true || data.duplicate === true || data.reversed === true) {
        // A placed order, completed reversal, or already-processed claim must
        // not be retried repeatedly during the same candle.
        lastTradeCandleRef.current = candle;
        setReentryAfterTicket(null);
        setReentryReadyAt(null);
      }
      // If this was a close-triggered re-entry and the API did not place
      // an order, keep its ticket pending instead of silently discarding it.
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : "Ekzekutimi i sinjalit deshtoi.";
      setTradeMessage(errorMessage);
      // Do not mark the candle as consumed after a failed request.
      // The API releases the claim only for a confirmed MT5 rejection. If the
      // OrderSend result is ambiguous, Supabase keeps the claim to prevent duplicates.
      // The next signal refresh can therefore retry safe failures in this same candle.
    } finally {
      tradeBusyRef.current = false;
    }
  }, [backgroundManaged, autoTrading, signal, lotSize, smartTarget, reentryAfterTicket, reentryReadyAt]);

  useEffect(() => {
    if (backgroundManaged || !autoTrading || reentryAfterTicket === null || reentryReadyAt === null) return;
    const waitMs = Math.max(0, reentryReadyAt - Date.now());
    const timer = window.setTimeout(() => {
      void executeCurrentSignal();
    }, waitMs);
    return () => window.clearTimeout(timer);
  }, [backgroundManaged, autoTrading, reentryAfterTicket, reentryReadyAt, executeCurrentSignal]);

  useEffect(() => {
    if (backgroundManaged || !autoTrading) return;
    void executeCurrentSignal();
    const onVisibility = () => {
      if (document.visibilityState === "visible") void executeCurrentSignal();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [backgroundManaged, autoTrading, executeCurrentSignal]);

  useEffect(() => {
    if (backgroundManaged || !enabled || !connected) return;
    const tick = () => {
      if (document.visibilityState === "visible") void checkMT5(true);
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [backgroundManaged, enabled, connected, checkMT5]);

  // Refresh open positions/P&L independently from Auto Close, without running close logic.
  useEffect(() => {
    if (!connected) return;
    let active = true;

    const refreshLivePositions = async () => {
      if (!active || document.visibilityState !== "visible" || livePositionsBusyRef.current) return;
      livePositionsBusyRef.current = true;
      try {
        const response = await fetch("/api/mt5/positions", { cache: "no-store" });
        const data = await response.json();
        if (active && response.ok && data.success && Array.isArray(data.positions)) {
          setPositions(data.positions);
          setLiveUpdatedAt(new Date().toLocaleTimeString());
        }
      } catch {
        // Keep the last known P/L visible if a brief network refresh fails.
      } finally {
        livePositionsBusyRef.current = false;
      }
    };

    void refreshLivePositions();
    const timer = window.setInterval(() => void refreshLivePositions(), 3000);
    const onVisibility = () => {
      if (document.visibilityState === "visible") void refreshLivePositions();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [connected]);

  const saveSettings = async () => {
    const profitAmount = Number(target);
    const volumeAmount = Number(lotSize);
    if (!Number.isFinite(profitAmount) || profitAmount < 0.01 || profitAmount > 1000000) {
      setTradeMessage("Profit Target duhet te jete nga 0.01 deri ne 1,000,000.");
      return;
    }
    if (!Number.isFinite(volumeAmount) || volumeAmount < 0.01 || volumeAmount > 100) {
      setTradeMessage("Lot Size duhet te jete nga 0.01 deri ne 100.");
      return;
    }
    try {
      const response = await fetch("/api/mt5/automation", {
        method: "POST", cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          auto_close: enabled, auto_trading: autoTrading, target_profit: profitAmount,
          lot_size: volumeAmount, close_mode: mode, smart_target: smartTarget, manual_target_rr: 3,
          manual_trade_target_usd: 0.05
        })
      });
      const data = await response.json();
      if (!response.ok || !data.success) throw new Error(data.error || "Nuk u ruajten cilësimet ne Railway.");
      window.localStorage.setItem("kelilelibot.mt5-autoclose-settings.v1", JSON.stringify({ target, lotSize, mode, smartTarget }));
      setSettingsSaved(true);
      setTradeMessage("Cilësimet u ruajten ne Railway.");
    } catch (error) {
      setTradeMessage(error instanceof Error ? error.message : "Nuk u ruajten cilësimet.");
    }
  };

  const connect = async () => {
    setEnabled(false);
    await checkMT5(false);
  };

  const connectAccount = async () => {
    setConnectionBusy(true);
    setEnabled(false);
    setAutoTrading(false);
    try {
      await saveBackgroundAutomation({ auto_close: false, auto_trading: false });
      const response = await fetch("/api/mt5/connect", {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ login: mt5Login, password: mt5Password, server: mt5Server }),
      });
      const data = await response.json();
      if (!response.ok || !data.success || !data.connected) {
        throw new Error(data.error || "Lidhja me MT5 deshtoi.");
      }
      setAccount(data.account || null);
      setPositions(Array.isArray(data.positions) ? data.positions : []);
      setConnected(true);
      setMt5Login(String(data.mt5Login ?? mt5Login));
      setMt5Server(String(data.mt5Server ?? mt5Server));
      setMt5Password("");
      setLastCheck(new Date().toLocaleTimeString());
      setMessage(data.message || "MT5 u lidh me sukses.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Lidhja me MT5 deshtoi.");
    } finally {
      setConnectionBusy(false);
    }
  };

  const disconnectAccount = async () => {
    setConnectionBusy(true);
    setEnabled(false);
    setAutoTrading(false);
    try {
      await saveBackgroundAutomation({ auto_close: false, auto_trading: false });
      const response = await fetch("/api/mt5/connect", { method: "DELETE", cache: "no-store" });
      const data = await response.json();
      if (!response.ok || !data.success) throw new Error(data.error || "Shkeputja deshtoi.");
      setConnected(false);
      setAccount(null);
      setPositions([]);
      setMessage(data.message || "MT5 u shkeput.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Shkeputja e MT5 deshtoi.");
    } finally {
      setConnectionBusy(false);
    }
  };

  const toggleAutoTrading = async () => {
    try {
      if (autoTrading) {
        await saveBackgroundAutomation({ auto_close: enabled, auto_trading: false });
        setAutoTrading(false);
        setTradeMessage("Auto Trading u ndal ne Railway.");
        return;
      }
      const volumeAmount = Number(lotSize);
      if (!Number.isFinite(volumeAmount) || volumeAmount < 0.01 || volumeAmount > 100) {
        setTradeMessage("Lot Size duhet te jete nga 0.01 deri ne 100.");
        return;
      }
      const ok = await checkMT5(false);
      if (!ok) return;
      await saveBackgroundAutomation({ auto_close: enabled, auto_trading: true });
      setAutoTrading(true);
      setTradeMessage("Auto Trading eshte aktiv ne Railway dhe vazhdon edhe kur mbyll aplikacionin.");
    } catch (error) {
      setTradeMessage(error instanceof Error ? error.message : "Nuk u aktivizua Auto Trading ne Railway.");
    }
  };

  const toggleAutoClose = async () => {
    try {
      if (enabled) {
        await saveBackgroundAutomation({ auto_close: false, auto_trading: autoTrading });
        setEnabled(false);
        setMessage("Auto Close u ndal ne Railway.");
        return;
      }
      const amount = Number(target);
      if (!Number.isFinite(amount) || amount <= 0) {
        setMessage("Vendos nje objektiv fitimi me te madh se zero.");
        return;
      }
      const ok = await checkMT5(false);
      if (!ok) return;
      await saveBackgroundAutomation({ auto_close: true, auto_trading: autoTrading });
      setEnabled(true);
      setMessage("Auto Close eshte aktiv ne Railway dhe vazhdon edhe kur mbyll aplikacionin.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Nuk u aktivizua Auto Close ne Railway.");
    }
  };

  const currency = account?.currency || "USD";
  const botPositions = positions.filter((p) => String(p.comment || "").toUpperCase().startsWith("KELILELIBOT"));
  const manualPositions = positions.filter((p) => !String(p.comment || "").toUpperCase().startsWith("KELILELIBOT"));
  const totalProfit = positions.reduce((sum, p) => sum + Number(p.total_profit || 0), 0);
  const botProfit = botPositions.reduce((sum, p) => sum + Number(p.total_profit || 0), 0);

  return (
    <section id="mt5-autoclose" style={panel} aria-labelledby="mt5-title">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
        <div>
          <div style={{ color: "#b7ffd5", fontSize: 10, fontWeight: 900, letterSpacing: 1.6 }}>METATRADER 5 · ACCOUNT LINK</div>
          <h2 id="mt5-title" style={{ margin: "7px 0 4px", fontSize: 20, color: "#fff" }}>MT5 Auto Trading + Auto Close</h2>
          <div style={{ color: "#9aa6b8", fontSize: 12 }}>Hap BUY/SELL automatikisht ne XAUUSD dhe mbyll pozicionet BOT dhe MANUAL sipas objektivit te fitimit.</div>
        </div>
        <div style={{ display: "inline-flex", alignItems: "center", gap: 7, borderRadius: 20, padding: "7px 10px", background: connected ? "rgba(66,230,164,.09)" : "rgba(255,101,127,.08)", border: `1px solid ${connected ? "rgba(66,230,164,.25)" : "rgba(255,101,127,.22)"}`, color: connected ? "#42e6a4" : "#ff8196", fontSize: 11, fontWeight: 800 }}>
          <span style={{ width: 7, height: 7, borderRadius: 20, background: connected ? "#42e6a4" : "#ff647f" }} />
          {connected ? "CONNECTED" : "NOT CONNECTED"}
        </div>
      </div>

      <div style={{ marginTop: 16, padding: 13, borderRadius: 12, border: "2px solid rgba(57,255,136,.58)", background: "linear-gradient(145deg, #062012, #030906)", boxShadow: "0 0 0 3px rgba(57,255,136,.08), 0 12px 30px rgba(0,0,0,.22)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 9, flexWrap: "wrap" }}><span style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "6px 10px", borderRadius: 999, background: "rgba(57,255,136,.16)", border: "1px solid rgba(57,255,136,.42)", color: "#b7ffd5", fontSize: 10, fontWeight: 900, letterSpacing: 1 }}>MT5 LOGIN</span><span style={{ color: "#fff", fontSize: 15, fontWeight: 950, letterSpacing: .5 }}>CONNECT YOUR OWN MT5 ACCOUNT</span></div>
        <div style={{ color: "#caffdd", fontSize: 12, lineHeight: 1.6, marginTop: 9 }}>
          Llogaria lidhet vetem me kodin tend te aksesit. Pranohen llogari MT5 DEMO dhe LIVE nga IC Markets dhe brokerat e tjere.
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(170px,1fr))", gap: 9, marginTop: 11 }}>
          <label style={{ color: "#d6dbe5", fontSize: 10, fontWeight: 800 }}>
            MT5 LOGIN ID
            <input inputMode="numeric" autoComplete="off" value={mt5Login} onChange={(e) => setMt5Login(e.target.value)} placeholder="Account number" style={{ ...field, marginTop: 7, padding: "14px 13px", fontSize: 15, border: "1px solid rgba(57,255,136,.40)", background: "#030906" }} disabled={connectionBusy} />
          </label>
          <label style={{ color: "#d6dbe5", fontSize: 10, fontWeight: 800 }}>
            MT5 TRADING PASSWORD
            <input type="password" autoComplete="new-password" value={mt5Password} onChange={(e) => setMt5Password(e.target.value)} placeholder="Trading password" style={{ ...field, marginTop: 6 }} disabled={connectionBusy} />
          </label>
          <label style={{ color: "#d6dbe5", fontSize: 10, fontWeight: 800 }}>
            BROKER SERVER
            <input autoComplete="off" value={mt5Server} onChange={(e) => setMt5Server(e.target.value)} placeholder="Emri ekzakt i serverit te brokerit" style={{ ...field, marginTop: 6 }} disabled={connectionBusy} />
          </label>
        </div>
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 16 }}>
          <button type="button" onClick={() => void connectAccount()} disabled={connectionBusy || !mt5Login.trim() || !mt5Password || !mt5Server.trim()} style={action}>
            {connectionBusy ? "CONNECTING..." : connected ? "CONNECT / CHANGE MT5" : "CONNECT MT5"}
          </button>
          {connected && <button type="button" onClick={() => void disconnectAccount()} disabled={connectionBusy || busy} style={{ ...action, minHeight: 48, padding: "14px 18px", color: "#ffb2bf", borderColor: "rgba(255,130,155,.45)" }}>DISCONNECT MT5</button>}
        </div>
        <div style={{ color: "#b8cbd7", fontSize: 11, marginTop: 11, lineHeight: 1.5 }}>Fut Login ID, Trading Password dhe Broker Server, pastaj shtyp CONNECT MT5 ACCOUNT. Pranohen llogari DEMO dhe LIVE. Perdore emrin ekzakt te serverit qe shfaqet ne MT5. Password-i nuk ruhet ne databazen e KeliLeliBot.</div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(145px,1fr))", gap: 9, marginTop: 16 }}>
        <div style={{ padding: 12, borderRadius: 11, background: "rgba(0,0,0,.2)", border: "1px solid rgba(57,255,136,.09)" }}>
          <div style={{ color: "#9aa6b8", fontSize: 10 }}>ACCOUNT</div>
          <div style={{ marginTop: 5, fontSize: 14, fontWeight: 800 }}>{account?.login ?? "—"}</div>
          <div style={{ color: "#9aa6b8", fontSize: 10, marginTop: 3 }}>{account?.server || "MT5 terminal"}</div>
        </div>
        <div style={{ padding: 12, borderRadius: 11, background: "rgba(0,0,0,.2)", border: "1px solid rgba(57,255,136,.09)" }}>
          <div style={{ color: "#9aa6b8", fontSize: 10 }}>BALANCE</div>
          <div style={{ marginTop: 5, fontSize: 14, fontWeight: 800 }}>{account ? money(account.balance, currency) : "—"}</div>
        </div>
        <div style={{ padding: 12, borderRadius: 11, background: "rgba(0,0,0,.2)", border: "1px solid rgba(57,255,136,.09)" }}>
          <div style={{ color: "#9aa6b8", fontSize: 10 }}>EQUITY</div>
          <div style={{ marginTop: 5, fontSize: 14, fontWeight: 800 }}>{account ? money(account.equity, currency) : "—"}</div>
        </div>
        <div style={{ padding: 12, borderRadius: 11, background: "rgba(0,0,0,.2)", border: "1px solid rgba(57,255,136,.09)" }}>
          <div style={{ color: "#9aa6b8", fontSize: 10 }}>OPEN P/L <span style={{ color: "#42e6a4", marginLeft: 5 }}>● LIVE 0.5s</span></div>
          <div style={{ marginTop: 5, fontSize: 14, fontWeight: 800, color: totalProfit >= 0 ? "#42e6a4" : "#ff647f" }}>{money(totalProfit, currency)}</div>
          {liveUpdatedAt ? <div style={{ color: "#82949a", fontSize: 9, marginTop: 4 }}>Updated {liveUpdatedAt}</div> : null}
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(145px,1fr))", gap: 10, marginTop: 15 }}>
        <label style={{ color: "#d6dbe5", fontSize: 11, fontWeight: 800 }}>
          PROFIT TARGET ({currency})
          <input type="number" min="0.01" max="1000000" step="0.01" value={target} onChange={(e) => { setTarget(e.target.value); setSettingsSaved(false); }} style={{ ...field, marginTop: 7 }} disabled={enabled} />
        </label>
        <label style={{ display: "flex", alignItems: "center", gap: 9, color: "#d6dbe5", fontSize: 11, fontWeight: 800, padding: 10, border: "1px solid rgba(57,255,136,.22)", borderRadius: 10 }}>
          <input type="checkbox" checked={smartTarget} onChange={(e) => { setSmartTarget(e.target.checked); setSettingsSaved(false); }} disabled={autoTrading} />
          SMART TARGET PROFIT
          <span style={{ color: "#8e9aab", fontSize: 10, fontWeight: 500 }}>Auto TP sipas forces se sinjalit; Auto Close perdor kete TP</span>
        </label>
        <label style={{ color: "#d6dbe5", fontSize: 11, fontWeight: 800 }}>
          LOT SIZE
          <input type="number" min="0.01" max="100" step="0.01" value={lotSize} onChange={(e) => { setLotSize(e.target.value); setSettingsSaved(false); }} style={{ ...field, marginTop: 7 }} disabled={autoTrading} />
        </label>
        <label style={{ color: "#d6dbe5", fontSize: 11, fontWeight: 800 }}>
          CLOSE MODE
          <select value={mode} onChange={(e) => { setMode(e.target.value as "per_position" | "total"); setSettingsSaved(false); }} style={{ ...field, marginTop: 7 }} disabled={enabled}>
            <option value="per_position">Per position</option>
            <option value="total">All positions together</option>
          </select>
        </label>
      </div>

      <style>{`@keyframes mt5RefreshGlow { 0%, 100% { box-shadow: 0 0 0 1px rgba(57,255,136,.18), 0 0 5px rgba(57,255,136,.18); } 50% { box-shadow: 0 0 0 1px rgba(57,255,136,.55), 0 0 16px rgba(57,255,136,.48); } } .mt5-refresh-pulse { animation: mt5RefreshGlow 1.8s ease-in-out infinite; } .mt5-refresh-pulse:disabled { animation: none; opacity: .65; } @media (prefers-reduced-motion: reduce) { .mt5-refresh-pulse { animation: none; } }`}</style>\n      <div style={{ display: "flex", flexWrap: "wrap", gap: 9, marginTop: 14 }}>
        <button type="button" onClick={saveSettings} disabled={!settingsLoaded} style={{ ...action, background: settingsSaved ? "rgba(57,255,136,.18)" : "#030906", borderColor: settingsSaved ? "#42e6a4" : "rgba(57,255,136,.55)", color: "#b7ffd5" }}>
          {settingsSaved ? "SAVED ✓" : "SAVE SETTINGS"}
        </button>
        <button type="button" onClick={() => void connect()} disabled={connectionBusy || busy} aria-busy={busy} style={{ ...action, background: "#03140a", borderColor: "#39ff88", color: "#d6ffe5", opacity: 1, boxShadow: "0 0 0 1px rgba(57,255,136,.18)", filter: "none", transition: "none" }}>CONNECT / REFRESH MT5</button>
        <button type="button" onClick={() => void toggleAutoClose()} disabled={connectionBusy || (!connected && !enabled)} style={{ ...action, background: enabled ? "linear-gradient(145deg, #39ff88, #087b3b)" : "#030906", borderColor: enabled ? "#8dffb8" : "rgba(57,255,136,.55)", color: enabled ? "#001b0b" : "#b7ffd5", boxShadow: enabled ? "0 0 0 1px rgba(57,255,136,.35), 0 0 18px rgba(57,255,136,.28)" : "none" }}>
          {enabled ? "STOP AUTO CLOSE" : "START AUTO CLOSE"}
        </button>
        <button type="button" onClick={() => void toggleAutoTrading()} disabled={connectionBusy} style={{ ...action, background: autoTrading ? "linear-gradient(145deg, #39ff88, #087b3b)" : "#030906", borderColor: autoTrading ? "#8dffb8" : "rgba(57,255,136,.55)", color: autoTrading ? "#001b0b" : "#b7ffd5", boxShadow: autoTrading ? "0 0 0 1px rgba(57,255,136,.35), 0 0 18px rgba(57,255,136,.28)" : "none" }}>
          {autoTrading ? "STOP AUTO TRADING" : "START AUTO TRADING"}
        </button>
      </div>

      <div role="status" aria-live="polite" style={{ marginTop: 12, padding: 11, borderRadius: 10, background: "rgba(0,0,0,.2)", color: "#a8c9b5", fontSize: 11, lineHeight: 1.55, overflowWrap: "anywhere" }}>
        {message}{lastCheck ? ` · Kontrolli i fundit: ${lastCheck}` : ""}
      </div>
      <div role="status" aria-live="polite" style={{ marginTop: 8, padding: 11, borderRadius: 10, background: "rgba(0,0,0,.2)", color: autoTrading ? "#42e6a4" : "#a8c9b5", fontSize: 11, lineHeight: 1.55, overflowWrap: "anywhere" }}>
        {tradeMessage}
      </div>

      {lastSmartTargetResult && (
        <div style={{ marginTop: 10, padding: 14, borderRadius: 12, border: "1px solid rgba(57,255,136,.42)", background: "linear-gradient(145deg, rgba(6,32,18,.96), rgba(3,9,6,.96))" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <strong style={{ color: "#b7ffd5", fontSize: 11, letterSpacing: 1 }}>LAST EXECUTED {lastSmartTargetResult.targetMode === "SMART" ? "SMART TARGET" : "PROFIT TARGET"}</strong>
            <span style={{ color: "#42e6a4", fontSize: 10, fontWeight: 900 }}>{lastSmartTargetResult.signal} {lastSmartTargetResult.ticket ? `· #${lastSmartTargetResult.ticket}` : ""}</span>
          </div>
          <div style={{ marginTop: 10, display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(120px,1fr))", gap: 9 }}>
            <div><div style={{ color: "#8e9aab", fontSize: 9 }}>ESTIMATED GROSS PROFIT AT TP</div><div style={{ color: "#42e6a4", fontSize: 20, fontWeight: 950, marginTop: 3 }}>{money(lastSmartTargetResult.estimatedGrossTargetUsd)}</div></div>
            <div><div style={{ color: "#8e9aab", fontSize: 9 }}>TAKE PROFIT PRICE</div><div style={{ color: "#fff", fontSize: 15, fontWeight: 850, marginTop: 5 }}>{lastSmartTargetResult.takeProfit}</div></div>
            <div><div style={{ color: "#8e9aab", fontSize: 9 }}>STOP LOSS PRICE</div><div style={{ color: "#fff", fontSize: 15, fontWeight: 850, marginTop: 5 }}>{lastSmartTargetResult.stopLoss}</div></div>
            <div><div style={{ color: "#8e9aab", fontSize: 9 }}>LOT / REWARD</div><div style={{ color: "#fff", fontSize: 15, fontWeight: 850, marginTop: 5 }}>{lastSmartTargetResult.volume} lot{lastSmartTargetResult.rewardMultiple ? ` · ${lastSmartTargetResult.rewardMultiple}R` : ""}</div></div>
          </div>
          <div style={{ color: "#8e9aab", fontSize: 9, marginTop: 9 }}>Vleresim bruto nese cmimi arrin TP; spread, komisioni dhe swap mund ta ulin fitimin real. Nuk eshte fitim i garantuar.</div>
        </div>
      )}

      <div style={{ marginTop: 16 }}>
        <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
          <div>
            <strong style={{ fontSize: 12 }}>ALL OPEN MT5 POSITIONS ({positions.length})</strong>
            <div style={{ color: "#9aa6b8", fontSize: 10, marginTop: 5 }}>
              BOT: {botPositions.length} · MANUAL: {manualPositions.length}
            </div>
          </div>
          <span style={{ color: totalProfit >= 0 ? "#42e6a4" : "#ff647f", fontSize: 12, fontWeight: 800 }}>{money(totalProfit, currency)}</span>
        </div>
        {positions.length === 0 ? (
          <div style={{ color: "#9aa6b8", fontSize: 12, padding: "15px 4px" }}>Nuk ka pozicione te hapura ne MT5.</div>
        ) : (
          <div style={{ overflowX: "auto", WebkitOverflowScrolling: "touch" }}>
            <table style={{ minWidth: 900, width: "100%", borderCollapse: "collapse", fontSize: 11 }}>
              <thead><tr style={{ color: "#9aa6b8", textAlign: "left" }}>
                {["SOURCE", "TICKET", "SYMBOL", "SIDE", "LOT", "ENTRY", "CURRENT", "SL", "TP", "P/L"].map((x) => <th key={x} style={{ padding: "9px 7px", borderBottom: "1px solid rgba(255,255,255,.08)" }}>{x}</th>)}
              </tr></thead>
              <tbody>
                {positions.map((p) => {
                  const isBot = String(p.comment || "").toUpperCase().startsWith("KELILELIBOT");
                  return (
                    <tr key={p.ticket}>
                      <td style={{ padding: "10px 7px", borderBottom: "1px solid rgba(255,255,255,.05)", color: isBot ? "#b7ffd5" : "#aaffc8", fontWeight: 900 }}>{isBot ? "BOT" : "MANUAL"}</td>
                      <td style={{ padding: "10px 7px", borderBottom: "1px solid rgba(255,255,255,.05)" }}>#{p.ticket}</td>
                      <td style={{ padding: "10px 7px", borderBottom: "1px solid rgba(255,255,255,.05)" }}>{p.symbol}</td>
                      <td style={{ padding: "10px 7px", color: p.side === "BUY" ? "#42e6a4" : "#ff8196", borderBottom: "1px solid rgba(255,255,255,.05)" }}>{p.side}</td>
                      <td style={{ padding: "10px 7px", borderBottom: "1px solid rgba(255,255,255,.05)" }}>{p.volume}</td>
                      <td style={{ padding: "10px 7px", borderBottom: "1px solid rgba(255,255,255,.05)" }}>{p.price_open || "—"}</td>
                      <td style={{ padding: "10px 7px", borderBottom: "1px solid rgba(255,255,255,.05)" }}>{p.price_current || "—"}</td>
                      <td style={{ padding: "10px 7px", borderBottom: "1px solid rgba(255,255,255,.05)" }}>{p.stop_loss || "—"}</td>
                      <td style={{ padding: "10px 7px", borderBottom: "1px solid rgba(255,255,255,.05)" }}>{p.take_profit || "—"}</td>
                      <td style={{ padding: "10px 7px", color: p.total_profit >= 0 ? "#42e6a4" : "#ff647f", borderBottom: "1px solid rgba(255,255,255,.05)", fontWeight: 800 }}>{money(p.total_profit, currency)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <div style={{ marginTop: 10, color: "#8e9aab", fontSize: 10 }}>
          Auto Close monitoron pozicionet BOT dhe MANUAL. Smart Target ON: perdor TP-ne reale te cdo pozicioni dhe lotin e tij; pozicionet pa TP nuk mbyllen nga Smart Target. Smart Target OFF: perdor PROFIT TARGET (USD). Ne total, mbyllja behet vetem kur te gjitha pozicionet e menaxhuara kane target Smart te vlefshem.
        </div>
      </div>
      <p style={{ margin: "14px 0 0", color: "#8e9aab", fontSize: 10, lineHeight: 1.6 }}>
        Auto Close dhe Auto Trading ekzekutohen nga Railway edhe kur kjo faqe eshte e mbyllur. Kontrolli dhe ndalimi behen nga keto butona. Auto Trading hap vetem XAUUSD me lotin e zgjedhur ne llogari DEMO ose LIVE, nje pozicion BOT ne here. Pas mbylljes sipas objektivit, mund te rihyje menjehere ne te njejtin qiri M5 sipas sinjalit aktual.
      </p>
    </section>
  );
}
