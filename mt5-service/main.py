
import os
from datetime import datetime, timezone

import MetaTrader5 as mt5
from dotenv import load_dotenv
from fastapi import FastAPI, Header, HTTPException
import threading

load_dotenv()

app = FastAPI(title="KeliLeliBot MT5 Service")
MT5_LOCK = threading.RLock()

API_TOKEN = os.getenv("API_TOKEN", "")
MT5_SYMBOL = os.getenv("MT5_SYMBOL", "XAUUSD")
TRADE_MODE = os.getenv("TRADE_MODE", "paper")

TIMEFRAMES = {
    "M5": mt5.TIMEFRAME_M5,
    "M15": mt5.TIMEFRAME_M15,
}


def authorize(authorization: str | None):
    if not API_TOKEN:
        raise HTTPException(
            status_code=503,
            detail="API_TOKEN nuk eshte konfiguruar",
        )

    if authorization != f"Bearer {API_TOKEN}":
        raise HTTPException(
            status_code=401,
            detail="Token i pavlefshem",
        )


def connect_mt5():
    if not mt5.initialize():
        raise HTTPException(
            status_code=503,
            detail=f"MT5 nuk u lidh: {mt5.last_error()}",
        )


def get_candles(timeframe, count=250):
    rates = mt5.copy_rates_from_pos(
        MT5_SYMBOL,
        timeframe,
        1,
        count,
    )

    if rates is None or len(rates) < 210:
        raise HTTPException(
            status_code=503,
            detail=f"Nuk ka mjaftueshem candles per {MT5_SYMBOL}",
        )

    return rates


def ema(values, period):
    alpha = 2 / (period + 1)
    result = [float(values[0])]

    for value in values[1:]:
        result.append(
            alpha * float(value) + (1 - alpha) * result[-1]
        )

    return result


def atr(rates, period=14):
    ranges = []

    for i in range(1, len(rates)):
        high = float(rates[i]["high"])
        low = float(rates[i]["low"])
        previous_close = float(rates[i - 1]["close"])

        ranges.append(
            max(
                high - low,
                abs(high - previous_close),
                abs(low - previous_close),
            )
        )

    if len(ranges) < period:
        raise HTTPException(
            status_code=503,
            detail="Nuk ka mjaftueshem te dhena per ATR",
        )

    return sum(ranges[-period:]) / period


def analyze():
    m15 = get_candles(TIMEFRAMES["M15"])
    m5 = get_candles(TIMEFRAMES["M5"])

    close15 = [float(c["close"]) for c in m15]
    close5 = [float(c["close"]) for c in m5]

    ema50_15 = ema(close15, 50)[-1]
    ema200_15 = ema(close15, 200)[-1]

    ema9_5 = ema(close5, 9)
    ema21_5 = ema(close5, 21)

    last_close = close5[-1]
    previous_close = close5[-2]
    last_ema9 = ema9_5[-1]
    last_ema21 = ema21_5[-1]
    previous_ema9 = ema9_5[-2]

    current_atr = atr(m5)
    direction = "WAIT"
    reason = "Nuk ka konfirmim te mjaftueshem"

    if ema50_15 > ema200_15:
        if (
            previous_close <= previous_ema9
            and last_close > last_ema9
            and last_ema9 > last_ema21
        ):
            direction = "BUY"
            reason = "Trend M15 bullish dhe konfirmim M5"

    elif ema50_15 < ema200_15:
        if (
            previous_close >= previous_ema9
            and last_close < last_ema9
            and last_ema9 < last_ema21
        ):
            direction = "SELL"
            reason = "Trend M15 bearish dhe konfirmim M5"

    entry = last_close

    if direction == "BUY":
        stop_loss = entry - (1.5 * current_atr)
        take_profit_1 = entry + current_atr
        take_profit_2 = entry + (2 * current_atr)
    elif direction == "SELL":
        stop_loss = entry + (1.5 * current_atr)
        take_profit_1 = entry - current_atr
        take_profit_2 = entry - (2 * current_atr)
    else:
        stop_loss = None
        take_profit_1 = None
        take_profit_2 = None

    return {
        "symbol": MT5_SYMBOL,
        "mode": TRADE_MODE,
        "signal": direction,
        "entry": round(entry, 3),
        "stop_loss": round(stop_loss, 3) if stop_loss is not None else None,
        "take_profit_1": round(take_profit_1, 3) if take_profit_1 is not None else None,
        "take_profit_2": round(take_profit_2, 3) if take_profit_2 is not None else None,
        "trend_m15": (
            "BULLISH" if ema50_15 > ema200_15
            else "BEARISH" if ema50_15 < ema200_15
            else "NEUTRAL"
        ),
        "reason": reason,
        "last_candle_time_utc": datetime.fromtimestamp(
            int(m5[-1]["time"]),
            tz=timezone.utc,
        ).isoformat(),
        "live_orders_enabled": False,
    }


@app.get("/health")
def health():
    return {
        "status": "ok",
        "mode": TRADE_MODE,
        "live_orders_enabled": False,
    }


@app.get("/signal")
def signal(authorization: str | None = Header(default=None)):
    authorize(authorization)

    if TRADE_MODE != "paper":
        raise HTTPException(
            status_code=403,
            detail="Ky version lejon vetem paper mode",
        )

    with MT5_LOCK:
        connect_mt5()
        try:
            if not mt5.symbol_select(MT5_SYMBOL, True):
                raise HTTPException(
                    status_code=503,
                    detail=f"Simboli {MT5_SYMBOL} nuk u gjet ne MT5",
                )

            return analyze()
        finally:
            mt5.shutdown()


def mt5_account_payload(account):
    return {
        "login": int(account.login),
        "server": str(account.server),
        "name": str(account.name),
        "currency": str(account.currency),
        "balance": float(account.balance),
        "equity": float(account.equity),
        "margin_free": float(account.margin_free),
        "trade_allowed": bool(account.trade_allowed),
    }


@app.get("/positions")
def mt5_positions(authorization: str | None = Header(default=None)):
    authorize(authorization)
    with MT5_LOCK:
        connect_mt5()
        account = mt5.account_info()
        try:
            if account is None:
                raise HTTPException(status_code=503, detail="Nuk u lexua llogaria MT5")
            raw_positions = mt5.positions_get()
            if raw_positions is None:
                raise HTTPException(status_code=503, detail=f"MT5 positions_get deshtoi: {mt5.last_error()}")
            positions = []
            for position in raw_positions:
                side = "BUY" if position.type == mt5.POSITION_TYPE_BUY else "SELL"
                profit = float(position.profit)
                swap = float(position.swap)
                positions.append({
                    "ticket": int(position.ticket),
                    "magic": int(position.magic),
                    "symbol": str(position.symbol),
                    "side": side,
                    "volume": float(position.volume),
                    "price_open": float(position.price_open),
                    "price_current": float(position.price_current),
                    "profit": profit,
                    "swap": swap,
                    "total_profit": profit + swap,
                    "time": datetime.fromtimestamp(int(position.time), tz=timezone.utc).isoformat(),
                })
            return {"account": mt5_account_payload(account), "positions": positions}
        finally:
            mt5.shutdown()


@app.post("/close/{ticket}")
def mt5_close_position(ticket: int, authorization: str | None = Header(default=None)):
    authorize(authorization)
    if ticket <= 0:
        raise HTTPException(status_code=400, detail="Ticket i pavlefshem")

    with MT5_LOCK:
        connect_mt5()
        account = mt5.account_info()
        try:
            if account is None:
                raise HTTPException(status_code=503, detail="Nuk u lexua llogaria MT5")
            terminal = mt5.terminal_info()
            if not account.trade_allowed or (terminal is not None and not terminal.trade_allowed):
                raise HTTPException(status_code=403, detail="Trading nuk lejohet ne terminalin MT5")

            matches = mt5.positions_get(ticket=ticket)
            if not matches:
                raise HTTPException(status_code=404, detail=f"Pozicioni #{ticket} nuk ekziston me")

            position = matches[0]
            if int(position.magic) != 0:
                raise HTTPException(status_code=403, detail="Auto Close lejon vetem pozicionet manuale (magic=0)")
            symbol_info = mt5.symbol_info(position.symbol)
            tick = mt5.symbol_info_tick(position.symbol)
            if symbol_info is None or tick is None:
                raise HTTPException(status_code=503, detail=f"Mungon cmimi live per {position.symbol}")

            is_buy = position.type == mt5.POSITION_TYPE_BUY
            close_type = mt5.ORDER_TYPE_SELL if is_buy else mt5.ORDER_TYPE_BUY
            close_price = float(tick.bid if is_buy else tick.ask)
            supported_fill = int(symbol_info.filling_mode)
            if supported_fill & mt5.SYMBOL_FILLING_IOC:
                fill_mode = mt5.ORDER_FILLING_IOC
            elif supported_fill & mt5.SYMBOL_FILLING_FOK:
                fill_mode = mt5.ORDER_FILLING_FOK
            else:
                fill_mode = mt5.ORDER_FILLING_RETURN

            request = {
                "action": mt5.TRADE_ACTION_DEAL,
                "symbol": position.symbol,
                "position": int(position.ticket),
                "volume": float(position.volume),
                "type": close_type,
                "price": close_price,
                "deviation": 25,
                "magic": 20261130,
                "comment": "KeliLeliBot AutoClose",
                "type_time": mt5.ORDER_TIME_GTC,
                "type_filling": fill_mode,
            }
            result = mt5.order_send(request)
            if result is None:
                raise HTTPException(status_code=503, detail=f"MT5 order_send deshtoi: {mt5.last_error()}")
            if result.retcode not in (mt5.TRADE_RETCODE_DONE, mt5.TRADE_RETCODE_DONE_PARTIAL):
                raise HTTPException(status_code=409, detail=f"MT5 refuzoi mbylljen. Retcode={result.retcode}, comment={result.comment}")

            return {
                "success": True,
                "ticket": int(position.ticket),
                "symbol": str(position.symbol),
                "retcode": int(result.retcode),
                "comment": str(result.comment),
                "price": float(result.price),
                "volume": float(result.volume),
            }
        finally:
            mt5.shutdown()
