"""Fetch this week's economic calendar (free Forex Factory JSON feed) and keep USD high/medium impact events."""
import json, os, sys, time, urllib.request

URLS = ["https://nfs.faireconomy.media/ff_calendar_thisweek.json"]
OUT = "data/events.json"

if os.path.exists(OUT) and time.time() - os.path.getmtime(OUT) < 3600 and "--force" not in sys.argv:
    old = json.load(open(OUT, encoding="utf-8"))
    if time.time() - old.get("fetched", 0) < 3600:
        print("fresh enough"); sys.exit(0)

for url in URLS:
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (gold-live calendar reader)"})
        data = json.load(urllib.request.urlopen(req, timeout=30))
        break
    except Exception as e:
        print("fetch failed", url, e)
else:
    sys.exit(0)

ev = [{"title": e.get("title"), "date": e.get("date"), "impact": e.get("impact"),
       "forecast": e.get("forecast") or "", "previous": e.get("previous") or ""}
      for e in data if e.get("country") == "USD" and e.get("impact") in ("High", "Medium")]
old = json.load(open(OUT, encoding="utf-8")) if os.path.exists(OUT) else {}
if old.get("events") == ev and time.time() - old.get("fetched", 0) < 6 * 3600:
    print("no change"); sys.exit(0)
os.makedirs("data", exist_ok=True)
json.dump({"fetched": int(time.time()), "source": "Forex Factory calendar", "events": ev}, open(OUT, "w", encoding="utf-8"), ensure_ascii=False, indent=0)
print("events", len(ev))
