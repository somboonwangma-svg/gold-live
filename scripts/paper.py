"""Simulated portfolio: pretend money that follows the app's 1-hour signals. No real orders are sent.

Every signal risks RISK of the current balance, with the spread counted inside that risk. One position at a
time, entered at the close of the signal bar. Closed trades and the open position are kept as first written, so
later formula or candle changes cannot rewrite the record. Overnight swap fees are not modelled.
Reads data/candles/1h.json, writes data/paper.json."""
import json, os, time

import signal_log as sl

START = 1797955200   # 2026-12-22 16:00 UTC (23:00 Bangkok): only signals from here on count
CAPITAL = 100000.0   # baht
RISK = 0.01
SPREAD = 0.50        # USD per ounce for a full round trip; standard accounts were about 0.2-0.5 in 2026
OUT = "data/paper.json"
HOUR = 3600


def closed_bars(rows):
    """Finished hourly bars only. The price API appends the live quote as an extra bar with an odd timestamp, and
    the newest bar may have been saved half-formed: a bar is final once the file holds anything from a later hour."""
    last = rows[-1][0] if rows else 0
    return [b for b in rows if b[0] % HOUR == 0 and b[0] + HOUR <= last]


def close_trade(pos, bars):
    """Exit of an open position, or None. A bar that spans both levels counts as a loss, as in the app."""
    d = 1 if pos["act"] == "buy" else -1
    for t, o, hi, lo, _ in bars:
        if t <= pos["t"]:
            continue
        if (lo <= pos["sl"]) if d > 0 else (hi >= pos["sl"]):
            px = min(o, pos["sl"]) if d > 0 else max(o, pos["sl"])  # a gap past the stop fills at the worse price
        elif (hi >= pos["tp"]) if d > 0 else (lo <= pos["tp"]):
            px = pos["tp"]
        else:
            continue
        pnl = round((d * (px - pos["e"]) - SPREAD) * pos["perUsd"], 2)
        return dict(pos, end=t, x=px, pnl=pnl, res="win" if pnl > 0 else "loss")


def step(state, bars, start=START):
    """Advance the portfolio over the bars: close what hit a level, then take the next signal, until none is left."""
    signals = sl.signal_trades(bars)
    while True:
        if state["open"]:
            done = close_trade(state["open"], bars)
            if not done:
                return state
            state["balance"] = done["bal"] = round(state["balance"] + done["pnl"], 2)
            state["closed"].append(done)
            state["open"] = None
            state["peak"] = max(state["peak"], state["balance"])
            state["maxDD"] = max(state["maxDD"], round((1 - state["balance"] / state["peak"]) * 100, 2))
        prev = state["closed"][-1] if state["closed"] else None
        x = next((x for x in signals if x["t"] + HOUR >= start and (not prev or x["t"] >= prev["end"])), None)
        if not x:
            return state
        risk = state["balance"] * RISK
        # perUsd: baht gained or lost per 1 USD move in gold
        state["open"] = dict(act=x["act"], t=x["t"], e=x["e"], sl=x["sl"], tp=x["tp"], risk=round(risk, 2),
                             perUsd=round(risk / (abs(x["e"] - x["sl"]) + SPREAD), 4))


def fresh():
    return dict(start=START, capital=CAPITAL, risk=RISK, spread=SPREAD, balance=CAPITAL, peak=CAPITAL, maxDD=0.0,
                open=None, closed=[])


def main():
    state = json.load(open(OUT)) if os.path.exists(OUT) else fresh()
    bars = closed_bars(json.load(open(os.path.join(sl.DIR, "1h.json"))))
    if len(bars) <= 120:
        print("not enough candles"); return
    step(state, bars)
    state["updated"], state["bar"] = int(time.time()), bars[-1][0]
    json.dump(state, open(OUT, "w"), separators=(",", ":"))
    print("paper balance", state["balance"], "closed", len(state["closed"]), "open", bool(state["open"]))


if __name__ == "__main__":
    main()
