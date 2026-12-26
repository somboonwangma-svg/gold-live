"""Forward-test journal: replays the app's signal formula on the archived candles and keeps
a frozen log of every signal from START onwards, with its outcome (target / stop / open).

Mirrors index.html: scoreAt + rawAct + EMA100 trend filter + not >2 ATR from EMA20 + atrPlan (SL 1.5 ATR, TP 2.25 ATR),
and the daily price plan (prev-day high/low breakout, skip counter-trend side, SL 0.5 ADR14, TP 2R).
Only closed candles are used. Writes data/signal-log.json."""
import json, os, time

START = int(time.mktime(time.strptime("2026-12-19", "%Y-%m-%d"))) - time.timezone  # UTC midnight
V3 = 1798329600  # 2026-12-27 00:00 UTC: the >2 ATR extension filter applies to signals from here on
DIR = "data/candles"
OUT = "data/signal-log.json"
IV = {"5m": 300, "15m": 900, "1h": 3600, "1d": 86400}


def ema(a, n):
    out, e, k = [None] * len(a), None, 2 / (n + 1)
    for i, x in enumerate(a):
        if i < n - 1:
            continue
        e = sum(a[:n]) / n if e is None else x * k + e * (1 - k)
        out[i] = e
    return out


def rsi(a, n=14):
    r = [None] * len(a)
    if len(a) <= n:
        return r
    g = l = 0.0
    for i in range(1, n + 1):
        d = a[i] - a[i - 1]
        g += max(d, 0); l += max(-d, 0)
    g /= n; l /= n
    r[n] = 100 if l == 0 else 100 - 100 / (1 + g / l)
    for i in range(n + 1, len(a)):
        d = a[i] - a[i - 1]
        g = (g * (n - 1) + max(d, 0)) / n
        l = (l * (n - 1) + max(-d, 0)) / n
        r[i] = 100 if l == 0 else 100 - 100 / (1 + g / l)
    return r


def macd_hist(a):
    f, s = ema(a, 12), ema(a, 26)
    m = [x - y if x is not None and y is not None else None for x, y in zip(f, s)]
    st = next((i for i, x in enumerate(m) if x is not None), -1)
    sg = [None] * len(a)
    if st >= 0 and len(m) - st >= 9:
        for i, v in enumerate(ema(m[st:], 9)):
            sg[st + i] = v
    return [x - y if x is not None and y is not None else None for x, y in zip(m, sg)]


def analyse(bs):
    c = [b[4] for b in bs]
    tr = [b[2] - b[3] if i == 0 else max(b[2] - b[3], abs(b[2] - bs[i - 1][4]), abs(b[3] - bs[i - 1][4])) for i, b in enumerate(bs)]
    return dict(c=c, f=ema(c, 20), s=ema(c, 50), r=rsi(c), h=macd_hist(c), atr=ema(tr, 14), t=ema(c, 100))


def raw_act(A, i):
    p, f, s, r, h = A["c"][i], A["f"][i], A["s"][i], A["r"][i], A["h"][i]
    if None in (f, s, r, h):
        return "wait"
    sc = (2 if p > f > s else -2 if p < f < s else 1 if p > s else -1)
    sc += -1 if r > 70 else 1 if r < 30 else .5 if r >= 50 else -.5
    sc += 1 if h > 0 else -1
    return "buy" if sc >= 2.5 and r < 72 else "sell" if sc <= -2.5 and r > 28 else "wait"


def not_extended(A, i):
    """v3 (2026-12-26): skip entries more than 2 ATR away from EMA20 (chasing)."""
    f, at = A["f"][i], A["atr"][i]
    return f is None or not at or abs(A["c"][i] - f) < 2 * at


def abnormal_gap(t0, t1):
    """Missing data while the market should be open (>2h, not the weekend close)."""
    if t1 - t0 <= 7200:
        return False
    g = time.gmtime(t0)
    return not (g.tm_wday == 4 and g.tm_hour >= 20 or g.tm_wday in (5, 6))


def signal_trades(bs):
    A, out, prev, op = analyse(bs), [], "wait", None
    intraday = bs[1][0] - bs[0][0] < 86400 if len(bs) > 1 else True
    for i in range(60, len(bs)):
        t, o, hi, lo, cl = bs[i]
        if op and intraday and abnormal_gap(bs[i - 1][0], t):
            op.update(res="void", gap=[bs[i - 1][0], t])  # feed outage: outcome unknown, not counted
            out.append(op); op = None
        if op:
            buy = op["act"] == "buy"
            sl = lo <= op["sl"] if buy else hi >= op["sl"]
            tp = hi >= op["tp"] if buy else lo <= op["tp"]
            if sl or tp:
                win = tp and not sl
                op.update(res="win" if win else "loss", R=1.5 if win else -1.0,
                          usd=round(abs(op["tp"] - op["e"]) if win else -abs(op["e"] - op["sl"]), 2), end=t)
                out.append(op); op = None
        a = raw_act(A, i)
        if not op and a != prev and a != "wait" and A["t"][i] is not None:
            if ((cl > A["t"][i]) if a == "buy" else (cl < A["t"][i])) and (t < V3 or not_extended(A, i)):
                at = A["atr"][i] or cl * .002
                d = 1 if a == "buy" else -1
                op = dict(act=a, t=t, e=cl, sl=round(cl - d * 1.5 * at, 2), tp=round(cl + d * 2.25 * at, 2), res="open")
        prev = a
    if op:
        op["last"] = bs[-1][4]
        out.append(op)
    return out


def plan_trades(bs):
    """Daily breakout plan on 1h bars, days split at 22:00 UTC like the app."""
    days = {}
    for b in bs:
        k = time.strftime("%Y-%m-%d", time.gmtime(b[0] + 7200))
        d = days.setdefault(k, dict(k=k, o=b[1], h=b[2], l=b[3], c=b[4], bars=[]))
        d["h"] = max(d["h"], b[2]); d["l"] = min(d["l"], b[3]); d["c"] = b[4]; d["bars"].append(b)
    D, out = list(days.values()), []
    for i in range(15, len(D)):
        adr = sum(x["h"] - x["l"] for x in D[i - 14:i]) / 14
        cl = [x["c"] for x in D[:i]]
        e1, e2, n = ema(cl, 10), ema(cl, 20), len(cl) - 1
        trd = "side" if e2[n] is None else "up" if cl[n] > e1[n] > e2[n] else "down" if cl[n] < e1[n] < e2[n] else "side"
        pd, day, done = D[i - 1], D[i], i < len(D) - 1
        for side in ("buy", "sell"):
            if (side == "buy" and trd == "down") or (side == "sell" and trd == "up"):
                continue
            d = 1 if side == "buy" else -1
            e = pd["h"] if d > 0 else pd["l"]
            if (day["o"] >= e) if d > 0 else (day["o"] <= e):
                continue
            risk = .5 * adr
            sl, tp, inn, r = e - d * risk, e + d * 2 * risk, False, None
            for b in day["bars"]:
                if not inn:
                    if (b[2] >= e) if d > 0 else (b[3] <= e):
                        inn = True; t0 = b[0]
                    else:
                        continue
                if (b[3] <= sl) if d > 0 else (b[2] >= sl):
                    r = dict(res="loss", R=-1.0, usd=round(-risk, 2), end=b[0]); break
                if (b[2] >= tp) if d > 0 else (b[3] <= tp):
                    r = dict(res="win", R=2.0, usd=round(2 * risk, 2), end=b[0]); break
            if not inn:
                continue
            base = dict(act=side, t=t0, day=day["k"], e=round(e, 2), sl=round(sl, 2), tp=round(tp, 2))
            if r is None:
                R = d * (day["c"] - e) / risk
                r = dict(res=("win" if R > 0 else "loss") if done else "open", R=round(R, 2), usd=round(d * (day["c"] - e), 2))
                if not done:
                    r["last"] = day["c"]
            out.append({**base, **r})
    return out


def fetched_at(tf):
    """When this timeframe's candles were last downloaded; a bar still forming then is not closed in the file."""
    p = os.path.join(DIR, "meta.json")
    meta = json.load(open(p)) if os.path.exists(p) else {}
    return meta.get(tf) or meta.get("fetched") or time.time()


def load(tf):
    p = os.path.join(DIR, tf + ".json")
    if not os.path.exists(p):
        return []
    now = fetched_at(tf)
    return [b for b in json.load(open(p)) if b[0] + IV.get(tf, 3600) <= now]  # closed candles only


def main():
    log = json.load(open(OUT)) if os.path.exists(OUT) else {"trades": []}
    keep = {(x["tf"], x["t"], x["act"]): x for x in log["trades"] if x["res"] != "open"}  # closed ones are frozen
    fresh = []
    for tf in IV:
        bs = load(tf)
        if len(bs) > 120:
            fresh += [{**x, "tf": tf} for x in signal_trades(bs) if x["t"] >= START]
    bs = load("1h")
    if bs:
        fresh += [{**x, "tf": "plan"} for x in plan_trades(bs) if x["t"] >= START]
    for x in fresh:
        k = (x["tf"], x["t"], x["act"])
        if k not in keep or x["res"] == "void":
            keep[k] = x
    trades = sorted(keep.values(), key=lambda x: x["t"])
    summ = {}
    for x in trades:
        s = summ.setdefault(x["tf"], dict(n=0, w=0, l=0, open=0, R=0.0, usd=0.0))
        if x["res"] == "open":
            s["open"] += 1; continue
        if x["res"] == "void":
            s["void"] = s.get("void", 0) + 1; continue
        s["n"] += 1; s["w" if x["res"] == "win" else "l"] += 1
        s["R"] = round(s["R"] + x["R"], 2); s["usd"] = round(s["usd"] + x["usd"], 2)
    json.dump(dict(since=START, updated=int(time.time()), summary=summ, trades=trades), open(OUT, "w"),
              ensure_ascii=False, separators=(",", ":"))
    print("signals", len(trades), summ)


if __name__ == "__main__":
    main()
