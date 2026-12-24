"""Send phone alerts for the app's signals while the app is closed, through ntfy.sh or Telegram.

Alerts: new signal, re-entry point reached, daily breakout plan entry, target hit, stop hit, and a changed
Thai gold bar price. Reads the files the earlier workflow steps refresh, and remembers what it has already
sent in data/alert-state.json (public, so it never holds the topic, the token or the chat id).

Uses ntfy when the repo secret NTFY_TOPIC is set (whoever knows the topic can read and post), else Telegram with
TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID; without either it does nothing.
DRY_RUN=1 prints the messages instead of sending them and leaves the state file alone."""
import json, os, time, urllib.error, urllib.request

import signal_log as sl

STATE = "data/alert-state.json"
RE_WIN = 30      # bars a re-entry price stays valid, same as index.html
FRESH = 3        # a signal older than this many bars is too late to act on
NAME = {"5m": "กราฟ 5 นาที", "15m": "กราฟ 15 นาที", "1h": "กราฟ 1 ชม.", "1d": "กราฟรายวัน", "plan": "แผนรายวัน"}
IV = {**sl.IV, "plan": 3600}


def on_grid(tf, t):
    """The price API appends the live quote as an extra bar with an odd timestamp; those are not candles."""
    return t % 86400 in (14400, 18000) if tf == "1d" else t % IV[tf] == 0


def candles(tf):
    """(closed bars, bars still forming)"""
    p = os.path.join(sl.DIR, tf + ".json")
    if not os.path.exists(p):
        return [], []
    bs, seen_at = [b for b in json.load(open(p)) if on_grid(tf, b[0])], sl.fetched_at(tf)
    return [b for b in bs if b[0] + IV[tf] <= seen_at], [b for b in bs if b[0] + IV[tf] > seen_at]


def levels(e, at, act):
    d = 1 if act == "buy" else -1
    return dict(e=e, sl=round(e - d * 1.5 * at, 2), tp=round(e + d * 2.25 * at, 2))


def touched(act, price, b):
    return b[3] <= price if act == "buy" else b[2] >= price


def closes(o, b):
    """'loss' / 'win' / None; a bar that spans both levels counts as a loss, as in the app."""
    buy = o["act"] == "buy"
    if (b[3] <= o["sl"]) if buy else (b[2] >= o["sl"]):
        return "loss"
    if (b[2] >= o["tp"]) if buy else (b[3] <= o["tp"]):
        return "win"


def open_signals(bs, forming):
    """Port of simTrades() in index.html: the open signal and the open re-entry, if any."""
    A = sl.analyse(bs)
    prev, op, ro, pend = "wait", None, None, None

    def trend_ok(i, act):
        t = A["t"][i]
        return t is None or ((A["c"][i] > t) if act == "buy" else (A["c"][i] < t))

    def reenter(b, i):
        return dict(kind="re", act=pend["act"], t=b[0], **levels(pend["e"], A["atr"][i] or pend["e"] * .002, pend["act"]))

    for i in range(60, len(bs)):
        b = bs[i]
        res = closes(op, b) if op else None
        if res:
            if res == "win":
                pend = dict(act=op["act"], e=op["e"], x=i)
            op = None
        if ro and closes(ro, b):
            ro = None
        elif not ro and pend and i > pend["x"]:
            if op or i - pend["x"] >= RE_WIN:
                pend = None
            elif touched(pend["act"], pend["e"], b) and trend_ok(i - 1, pend["act"]):
                ro, pend = reenter(b, i - 1), None
        a = sl.raw_act(A, i)
        if not op and a != prev and a != "wait" and trend_ok(i, a):
            op, pend = dict(kind="sig", act=a, t=b[0], **levels(b[4], A["atr"][i] or b[4] * .002, a)), None
        prev = a
    n = len(bs) - 1
    if forming and not ro and not op and pend and n + 1 - pend["x"] < RE_WIN and trend_ok(n, pend["act"]):
        if touched(pend["act"], pend["e"], forming[0]):  # a touch counts at once, no need to wait for the close
            ro = reenter(forming[0], n)
    return [x for x in (op, ro) if x]


def plan_day(t):
    return time.strftime("%Y-%m-%d", time.gmtime(t + 7200))


def current_trades():
    out = []
    for tf in sl.IV:
        bs, forming = candles(tf)
        if len(bs) > 120:
            out += [{**x, "tf": tf} for x in open_signals(bs, forming)]
    bs, forming = candles("1h")
    if bs:
        out += [dict(kind="plan", tf="plan", **{k: x[k] for k in ("act", "t", "e", "sl", "tp")})
                for x in sl.plan_trades(bs + forming) if x["res"] == "open"]
    for x in out:
        x["id"] = f"{x['tf']}:{x['kind']}:{x['t']}:{x['act']}"
    return out


def outcome(o, m5):
    """How a trade ended, judged on 5-minute bars so a hit is seen before the larger bar closes."""
    if o["kind"] == "sig":  # entered at the close of its bar
        bars = [b for b in m5 if b[0] >= o["t"] + IV[o["tf"]]]
    else:                   # entered when price touched the level
        bars = [b for b in m5 if b[0] >= o["t"]]
        # a plan entry is a breakout, a re-entry is a pullback: opposite sides
        side = o["act"] if o["kind"] == "re" else ("sell" if o["act"] == "buy" else "buy")
        i = next((i for i, b in enumerate(bars) if touched(side, o["e"], b)), len(bars))
        bars = bars[i + 1:]
    for b in bars:
        if o["kind"] == "plan" and plan_day(b[0]) != plan_day(o["t"]):
            return dict(res="expired", t=b[0])
        res = closes(o, b)
        if res:
            return dict(res=res, t=b[0])


def clock(t):
    return time.strftime("%d/%m %H:%M", time.gmtime(t + 7 * 3600)) + " น."


class Money:
    """Formats a USD price with the approximate Thai bar price beside it."""

    def __init__(self, usd, th):
        self.k = None
        try:
            req = urllib.request.Request("https://xaus.com/api/v1/spot?currency=THB", headers={"User-Agent": "Mozilla/5.0 (gold-live)"})
            thb = float(json.load(urllib.request.urlopen(req, timeout=20))["xau"]["price"])
            self.k = thb / usd * th["barSell"] / th["spotTHB"]
        except Exception as e:
            print("no baht estimate:", type(e).__name__)

    def __call__(self, x):
        return f"{x:,.2f}" + (f" (≈{round(x * self.k / 50) * 50:,.0f} บาท)" if self.k else "")


def entry_text(o, now_px, wb):
    buy, word = o["act"] == "buy", "ซื้อ" if o["act"] == "buy" else "ขาย"
    head = {"sig": f"สัญญาณ{word}", "re": f"ถึงจุดเข้าซ้ำ ({word})", "plan": f"แผนรายวัน: ราคาทะลุจุด{word}"}[o["kind"]]
    at = o["t"] + (IV[o["tf"]] if o["kind"] == "sig" else 0)
    return "\n".join([
        f"{'🟢' if buy else '🔴'} {head}" + ("" if o["tf"] == "plan" else f" · {NAME[o['tf']]}"),
        f"จุดเข้า {wb(o['e'])}", f"🎯 เป้า {wb(o['tp'])}", f"🛑 ตัดขาดทุน {wb(o['sl'])}",
        f"ราคาล่าสุด {wb(now_px)}", f"เกิดเมื่อ {clock(at)}"]
        + (["เข้าซ้ำยังเป็นสูตรทดลอง"] if o["kind"] == "re" else []))


def exit_text(o, r, now_px, wb):
    word = "ซื้อ" if o["act"] == "buy" else "ขาย"
    head = {"win": "✅ ถึงเป้าแล้ว" + (" ขายทำกำไรได้" if o["act"] == "buy" else ""), "loss": "🛑 ถึงจุดตัดขาดทุน",
            "expired": "⏱ จบวันแล้ว แผนรายวันยังไม่ถึงเป้าหรือจุดตัดขาดทุน"}[r["res"]]
    lines = [f"{head} · {NAME[o['tf']]}", f"{word}ที่ {wb(o['e'])}"]
    if r["res"] != "expired":
        lines.append(f"{'เป้า' if r['res'] == 'win' else 'ตัดขาดทุน'} {wb(o['tp'] if r['res'] == 'win' else o['sl'])}")
    lines += [f"ราคาล่าสุด {wb(now_px)}", f"เกิดเมื่อ {clock(r['t'])}"]
    if r["res"] == "win" and o["kind"] == "sig":
        lines.append(f"↩️ ถ้าราคากลับมาที่ {o['e']:,.2f} ภายใน {RE_WIN} แท่ง อาจเป็นจุดเข้าซ้ำ (สูตรทดลอง)")
    return "\n".join(lines)


def thai_text(th, old):
    d = th["barSell"] - old["barSell"]
    return "\n".join([
        f"{'🔺' if d > 0 else '🔻'} ทองไทย{'ขึ้น' if d > 0 else 'ลง'} {abs(d):,.0f} บาท",
        f"ทองแท่ง รับซื้อ {th['barBuy']:,.0f} · ขายออก {th['barSell']:,.0f}",
        f"รูปพรรณ ขายออก {th['ornSell']:,.0f}",
        f"สมาคมค้าทองคำ {th.get('announced') or ''}" + (f" (ครั้งที่ {th['round']})" if th.get("round") else "")])


def ntfy(text):
    title, _, rest = text.partition("\n")
    chunks = [""]
    for line in rest.split("\n"):  # ntfy turns a message over 4,096 bytes into an attachment
        if len((chunks[-1] + line).encode()) > 3800:
            chunks.append("")
        chunks[-1] += line + "\n"
    for c in chunks:
        body = json.dumps({"topic": os.environ["NTFY_TOPIC"].strip(), "title": title, "message": c.strip() or title}).encode()
        try:
            urllib.request.urlopen(urllib.request.Request("https://ntfy.sh/", body, {"Content-Type": "application/json"}), timeout=20).close()
        except urllib.error.HTTPError as e:  # never the topic: this log is public
            print(f"::warning::ntfy refused the message: {e.code}")
            return False
        except Exception as e:
            print(f"::warning::ntfy not reachable: {type(e).__name__}")
            return False
    return True


def send(text):
    if os.environ.get("DRY_RUN"):
        print("--- would send\n" + text)
        return True
    if os.environ.get("NTFY_TOPIC"):
        return ntfy(text)
    body = json.dumps({"chat_id": os.environ["TELEGRAM_CHAT_ID"].strip(), "text": text}).encode()
    url = f"https://api.telegram.org/bot{os.environ['TELEGRAM_BOT_TOKEN'].strip()}/sendMessage"
    try:
        urllib.request.urlopen(urllib.request.Request(url, body, {"Content-Type": "application/json"}), timeout=20).close()
        return True
    except urllib.error.HTTPError as e:  # Telegram's reason, never the URL: this log is public
        try:
            why = json.load(e).get("description", "")
        except ValueError:
            why = ""
        print(f"::warning::Telegram refused the message: {e.code} {why}")
    except Exception as e:
        print(f"::warning::Telegram not reachable: {type(e).__name__}")
    return False


def run(state, trades, m5, th, wb, now, deliver):
    """Send what is new. State changes only after a message went out, so a failed one is retried next run."""
    px = m5[-1][4]
    if "follow" not in state:
        live = [o for o in trades if not outcome(o, m5)]
        text = ["🤖 บอทแจ้งเตือนทองพร้อมทำงานแล้ว", f"ราคาล่าสุด {wb(px)}"]
        if th:
            text.append(f"ทองแท่งไทย ขายออก {th['barSell']:,.0f} บาท")
        text += [f"\nสัญญาณที่ค้างอยู่: {'ซื้อ' if o['act'] == 'buy' else 'ขาย'} · {NAME[o['tf']]}\n"
                 f"เข้า {wb(o['e'])}\nเป้า {wb(o['tp'])}\nตัดขาดทุน {wb(o['sl'])}" for o in live] or ["ตอนนี้ไม่มีสัญญาณค้างอยู่"]
        text.append("\nสัญญาณมาจากสูตรคำนวณ ไม่ใช่การรับประกันกำไร และอาจส่งช้ากว่าราคาจริง")
        if deliver("\n".join(text)):
            state.update(follow=live, sent=[o["id"] for o in trades], th=th and {"barSell": th["barSell"]})
        return
    if th and not state.get("th"):
        state["th"] = {"barSell": th["barSell"]}
    elif th and th["barSell"] != state["th"]["barSell"] and deliver(thai_text(th, state["th"])):
        state["th"] = {"barSell": th["barSell"]}
    for o in list(state["follow"]):
        r = outcome(o, m5)
        if r and deliver(exit_text(o, r, px, wb)):
            state["follow"].remove(o)
    for o in trades:
        age = now - o["t"] - (IV[o["tf"]] if o["kind"] == "sig" else 0)
        if o["id"] in state["sent"] or age > FRESH * IV[o["tf"]] or outcome(o, m5):
            continue
        if deliver(entry_text(o, px, wb)):
            state["sent"] = (state["sent"] + [o["id"]])[-300:]
            state["follow"].append(o)


def main():
    dry = os.environ.get("DRY_RUN")
    if not dry and not os.environ.get("NTFY_TOPIC") and not (os.environ.get("TELEGRAM_BOT_TOKEN") and os.environ.get("TELEGRAM_CHAT_ID")):
        print("No ntfy topic or Telegram secrets set, no alerts sent")
        return
    state = json.load(open(STATE)) if os.path.exists(STATE) else {}
    th = json.load(open("data/gold-th.json", encoding="utf-8")) if os.path.exists("data/gold-th.json") else None
    closed, forming = candles("5m")
    m5 = closed + forming
    if not m5:
        print("no candles yet")
        return
    run(state, current_trades(), m5, th, Money(m5[-1][4], th), time.time(), send)
    if not dry and state:
        json.dump(state, open(STATE, "w"), separators=(",", ":"))
    print("following", len(state.get("follow", [])))


if __name__ == "__main__":
    main()
