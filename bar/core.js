// Pure calculations for the gold bar app (no DOM), shared by the page and tests/bar_core.test.js
(function (root) {
  const GRAMS = 15.244, OZ = 31.1035, PURE = 0.965;      // 1 baht-weight of a 96.5% bar
  const PARITY = GRAMS * PURE / OZ;                       // troy ounces of pure gold in it
  const r50 = x => Math.round(x / 50) * 50;

  const ema = (a, n) => { const k = 2 / (n + 1); let e = null; return a.map((x, i) => { if (i < n - 1) return null; e = e == null ? a.slice(0, n).reduce((s, y) => s + y, 0) / n : x * k + e * (1 - k); return e; }); };
  const rsi = (a, n = 14) => {
    const r = a.map(() => null); if (a.length <= n) return r; let g = 0, l = 0;
    for (let i = 1; i <= n; i++) { const d = a[i] - a[i - 1]; d > 0 ? g += d : l -= d; } g /= n; l /= n;
    const v = () => l === 0 ? 100 : 100 - 100 / (1 + g / l); r[n] = v();
    for (let i = n + 1; i < a.length; i++) { const d = a[i] - a[i - 1]; g = (g * (n - 1) + Math.max(d, 0)) / n; l = (l * (n - 1) + Math.max(-d, 0)) / n; r[i] = v(); }
    return r;
  };
  const macdHist = a => { const f = ema(a, 12), s = ema(a, 26), m = a.map((_, i) => s[i] != null ? f[i] - s[i] : null), st = m.findIndex(x => x != null), h = a.map(() => null); if (st >= 0 && m.length - st >= 9) ema(m.slice(st), 9).forEach((v, i) => { if (v != null) h[st + i] = m[st + i] - v; }); return h; };

  // Candle stamps are New York midnight of the session day, which ends 17:00 that day (weekly: Friday 17:00).
  const SESSION = { '1h': 3600, '1d': 17 * 3600, '1wk': 4 * 86400 + 17 * 3600 };
  // The feed appends the live quote as one extra row with an odd timestamp. Older copies of it are dropped;
  // a trailing one is folded into its own session, or kept as the bar that is still forming.
  function cleanBars(rows, tf) {
    const s = rows.filter(b => b && [b.t, b.o, b.h, b.l, b.c].every(Number.isFinite)).sort((a, b) => a.t - b.t), out = s.filter(b => b.t % 1800 === 0).map(b => ({ ...b }));
    const q = s[s.length - 1], p = out[out.length - 1];
    if (q && p && q.t % 1800 !== 0) {
      if (q.t < p.t + SESSION[tf] + 1800) { p.h = Math.max(p.h, q.c); p.l = Math.min(p.l, q.c); p.c = q.c; }
      else out.push({ ...q });
    }
    return out;
  }
  // Move the forming bar with the live price, or start one when the last session has ended
  function withSpot(bars, tf, now, spot) {
    const p = bars[bars.length - 1]; if (!p || !spot) return bars;
    if (p.t % 1800 !== 0 || now < p.t + SESSION[tf]) return [...bars.slice(0, -1), { ...p, c: spot, h: Math.max(p.h, spot), l: Math.min(p.l, spot) }];
    if (spot === p.c) return bars;
    return [...bars, { t: now % 1800 ? now : now + 1, o: spot, h: spot, l: spot, c: spot }];
  }
  // index of the newest bar whose session has ended
  function lastClosed(bars, tf, now) {
    let i = bars.length - 1;
    while (i >= 0 && !(now >= bars[i].t + SESSION[tf] && bars[i].t % 1800 === 0)) i--;
    return i;
  }

  function indicators(bars) {
    const c = bars.map(b => b.c), tr = bars.map((b, i) => i ? Math.max(b.h - b.l, Math.abs(b.h - bars[i - 1].c), Math.abs(b.l - bars[i - 1].c)) : b.h - b.l);
    return { c, e20: ema(c, 20), e50: ema(c, 50), e100: ema(c, 100), rsi: rsi(c), hist: macdHist(c), atr: ema(tr, 14) };
  }
  // Same score as the spot app, buy side only
  function wantsBuy(A, i) {
    const p = A.c[i], f = A.e20[i], s = A.e50[i], r = A.rsi[i], h = A.hist[i]; if (s == null || r == null || h == null) return false;
    const sc = (p > f && f > s ? 2 : p < f && f < s ? -2 : p > s ? 1 : -1) + (r > 70 ? -1 : r < 30 ? 1 : r >= 50 ? .5 : -.5) + (h > 0 ? 1 : -1);
    return sc >= 2.5 && r < 72;
  }
  const WARM = 99; // EMA100 needs 100 bars
  const SL_ATR = 1.5, TP_ATR = 2.25;
  // Buy, then sell back at the target or the stop. Entries only on finished bars; exits may happen on the forming one.
  function simulate(bars, closed, A = indicators(bars)) {
    const trades = []; let open = null, prev = false;
    for (let i = WARM; i < bars.length; i++) {
      const b = bars[i];
      if (open) {
        const stop = b.l <= open.sl, goal = b.h >= open.tp;
        if (stop || goal) { trades.push({ ...open, xi: i, xt: b.t, x: stop ? Math.min(open.sl, b.o) : open.tp, win: !stop }); open = null; }
      }
      if (i > closed) break;
      const want = wantsBuy(A, i);
      if (want && !prev && !open && A.e100[i] != null && A.c[i] > A.e100[i]) open = { i, t: b.t, e: A.c[i], sl: A.c[i] - SL_ATR * A.atr[i], tp: A.c[i] + TP_ATR * A.atr[i] };
      prev = want;
    }
    return { trades, open, A, closed };
  }
  function status(sim, bars) {
    const { open, trades, A, closed: i } = sim, last = trades[trades.length - 1];
    if (open) return { act: open.i === i ? 'buy' : 'hold', open };
    if (last && last.xi >= i) return { act: 'sell', last };
    if (i < 0 || A.e50[i] == null) return { act: 'wait', checks: [] };
    const r = A.rsi[i], full = A.c[i] > A.e20[i] && A.e20[i] > A.e50[i];
    return { act: 'wait', ready: wantsBuy(A, i), checks: [
      { k: 'trend', ok: A.e100[i] != null && A.c[i] > A.e100[i], v: A.e100[i] },
      { k: 'mid', ok: A.c[i] > A.e50[i], v: A.e50[i] },
      { k: 'macd', ok: A.hist[i] > 0, v: A.hist[i] },
      { k: 'rsi', ok: r <= 70 && (r >= 50 || full), v: r }] };
  }

  // Baht per dollar at a past time: monthly table [[yyyymm, rate], ...] joined to today's rate
  function fxAt(table, t, live, now) {
    const pts = table.map(([m, v]) => [Date.UTC(Math.floor(m / 100), m % 100 - 1, 15) / 1000, v]).filter(p => p[0] < now - 15 * 86400); if (live) pts.push([now, live]);
    if (!pts.length) return null; if (t <= pts[0][0]) return pts[0][1];
    for (let i = 1; i < pts.length; i++) if (t <= pts[i][0]) { const [a, x] = pts[i - 1], [b, y] = pts[i]; return x + (y - x) * (t - a) / (b - a); }
    return pts[pts.length - 1][1];
  }
  // Return of one trade in baht: bought at the shop's selling price, sold at its buying price
  function netReturn(tr, spreadPct, fx) { return tr.x * fx(tr.xt) / (tr.e * fx(tr.t)) * (1 - spreadPct) - 1; }
  function summarize(sim, bars, spreadPct, fx) {
    const net = sim.trades.map(t => netReturn(t, spreadPct, fx)), n = net.length, w = net.filter(x => x > 0).length, a = bars[WARM], z = bars[bars.length - 1];
    return { n, w, net, avg: n ? net.reduce((s, x) => s + x, 0) / n : 0, sum: net.reduce((s, x) => s + x, 0), growth: net.reduce((s, x) => s * (1 + x), 1) - 1,
      hold: a && z ? z.c * fx(z.t) / (a.c * fx(a.t)) * (1 - spreadPct) - 1 : 0, from: a && a.t, to: z && z.t };
  }

  function parseAnnounced(s) { const m = /(\d{1,2})\/(\d{1,2})\/(\d{4})\D+(\d{1,2}):(\d{2})/.exec(s || ''); return m ? Date.UTC(m[3] - 543, m[2] - 1, +m[1], m[4] - 7, +m[5]) / 1000 : null; }

  // One purchase: w baht-weight at `price` per baht-weight plus a total fee, against today's shop buying price
  function lot({ w, price, fee = 0 }, barBuy) {
    const cost = w * price + fee, value = w * barBuy;
    return { cost, value, pl: value - cost, pct: cost ? (value - cost) / cost * 100 : 0, even: cost / w };
  }
  const goalPrice = ({ w, price, fee = 0 }, goal) => (w * price + fee + goal) / w;
  // How much a budget buys, in steps of `step` baht-weight; feePer is charged per baht-weight
  function budget({ money, sell, buy, step = 1, feePer = 0 }) {
    const w = Math.floor(money / (sell + feePer) / step + 1e-9) * step, cost = w * (sell + feePer);
    return { w, grams: w * GRAMS, cost, left: money - cost, back: w * buy, gap: cost - w * buy, even: sell + feePer };
  }
  root.Bar = { GRAMS, PARITY, r50, ema, rsi, indicators, cleanBars, withSpot, lastClosed, simulate, status, fxAt, netReturn, summarize, parseAnnounced, lot, goalPrice, budget, SESSION };
  if (typeof module !== 'undefined') module.exports = root.Bar;
})(typeof window !== 'undefined' ? window : globalThis);
