"""Fetch the Gold Traders Association (Thailand) announced 96.5% gold prices and write data/gold-th.json."""
import json, re, html, os, sys, urllib.request
from datetime import datetime, timezone, timedelta

URL = "https://www.goldtraders.or.th/"
OUT = "data/gold-th.json"
HIST = "data/gold-th-history.json"
TH = timezone(timedelta(hours=7))
NUM = r"(\d{2},\d{3}(?:\.\d{1,2})?)"


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (gold-live price reader)", "Accept-Language": "th,en"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.read().decode("utf-8", "replace")


def num(s):
    return float(s.replace(",", ""))


def by_ids(page):
    out = {}
    for key, pat in {"barSell": "lblBLSell", "barBuy": "lblBLBuy", "ornSell": "lblOMSell", "ornBuy": "lblOMBuy"}.items():
        m = re.search(pat + r'[^>]*>\s*' + NUM, page)
        if m:
            out[key] = num(m.group(1))
    return out if len(out) == 4 else None


def plain(page):
    page = re.sub(r"(?is)<(script|style)[^>]*>.*?</\1>", " ", page)
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", page)))


def by_text(page):
    text, out = plain(page), {}
    for label, pre in (("ทองคำแท่ง", "bar"), ("ทองรูปพรรณ", "orn")):
        i = text.find(label)
        if i < 0:
            return None
        nums = [num(x) for x in re.findall(NUM, text[i:i + 300])[:2]]
        if len(nums) < 2:
            return None
        out[pre + "Buy"], out[pre + "Sell"] = min(nums), max(nums)
    return out


def meta(page):
    text = plain(page)
    m = re.search(r"ครั้งที่\s*(\d+)", text)
    d = re.search(r"(\d{1,2}/\d{1,2}/\d{4}\s*(?:เวลา)?\s*\d{1,2}:\d{2})", text)
    return {"round": int(m.group(1)) if m else None, "announced": d.group(1) if d else None}


def main():
    page = get(URL)
    p = by_ids(page) or by_text(page)
    if not p or not (10000 < p["barSell"] < 200000) or p["barSell"] < p["barBuy"]:
        print("could not parse prices", p)
        print(plain(page)[:3000])
        sys.exit(1)
    p.update(meta(page))
    old = json.load(open(OUT, encoding="utf-8")) if os.path.exists(OUT) else {}
    if all(old.get(k) == p[k] for k in ("barBuy", "barSell", "ornBuy", "ornSell", "round")):
        print("no change"); return
    now = datetime.now(TH).isoformat(timespec="seconds")
    p.update({"changedAt": now, "source": "สมาคมค้าทองคำ goldtraders.or.th"})
    try:
        d = json.load(urllib.request.urlopen(urllib.request.Request("https://xaus.com/api/v1/spot?currency=THB", headers={"User-Agent": "Mozilla/5.0 (gold-live)"}), timeout=20))
        p["spotTHB"] = float(d["xau"]["price"])
    except Exception as e:
        print("spot THB fetch failed", e)
    os.makedirs("data", exist_ok=True)
    json.dump(p, open(OUT, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    hist = json.load(open(HIST, encoding="utf-8")) if os.path.exists(HIST) else []
    hist.append({k: p[k] for k in ("changedAt", "round", "barBuy", "barSell", "ornBuy", "ornSell")})
    json.dump(hist[-1000:], open(HIST, "w", encoding="utf-8"), ensure_ascii=False)
    print("updated", p)


if __name__ == "__main__":
    main()
