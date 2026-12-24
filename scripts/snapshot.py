"""Keep a growing archive of XAU/USD candles per timeframe (used to backtest the app's signal formula)."""
import json, os, time, urllib.request

TF = {"1m": ("1d", "1m"), "5m": ("5d", "5m"), "15m": ("1mo", "15m"), "30m": ("1mo", "30m"), "1h": ("3mo", "60m"), "1d": ("2y", "1d"), "1wk": ("10y", "1wk")}
DIR = "data/candles"
FAST = {"5m", "15m", "1h"}  # signal timeframes: refreshed every run, the rest hourly
GRID = {"1m": 60, "5m": 300, "15m": 900}
os.makedirs(DIR, exist_ok=True)
meta_p = os.path.join(DIR, "meta.json")
meta = json.load(open(meta_p)) if os.path.exists(meta_p) else {}
for k, (rng, iv) in TF.items():
    if time.time() - meta.get(k, 0) < (200 if k in FAST else 3000):
        print(k, "fresh"); continue
    try:
        asked = int(time.time())
        url = f"https://xaus.com/api/v1/chart?symbol=xau&range={rng}&interval={iv}"
        d = json.load(urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (gold-live)"}), timeout=30))
        new = [[p["t"], p["o"], p["h"], p["l"], p["c"]] for p in d.get("points", []) if p and p.get("c") is not None and p.get("o") is not None]
        new = [r for r in new if r[0] % GRID.get(k, 1800) == 0]  # drop the live quote the API appends as a last bar
        f = os.path.join(DIR, k + ".json")
        old = json.load(open(f)) if os.path.exists(f) else []
        m = {r[0]: r for r in old}
        m.update({r[0]: r for r in new})
        rows = sorted(m.values())[-20000:]
        json.dump(rows, open(f, "w"), separators=(",", ":"))
        meta[k] = meta["fetched"] = asked
        print(k, len(new), "->", len(rows))
        time.sleep(4)
    except Exception as e:
        print("fail", k, e)
json.dump(meta, open(meta_p, "w"))
