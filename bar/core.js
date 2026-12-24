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
  const SESSION = { '30m': 1800, '1h': 3600, '1d': 17 * 3600, '1wk': 4 * 86400 + 17 * 3600 };
  // The feed appends the live quote as one extra row with an odd timestamp. Older copies of it are dropped;
  // a trailing one is folded into its own session, or kept as the bar that is still forming.
  function cleanBars(rows, tf) {
    const s = rows.filter(b => b && [b.t, b.o, b.h, b.l, b.c].every(Number.isFinite)).sort((a, b) => a.t - b.t), out = s.filter(b => b.t % 1800 === 0).map(b => ({ ...b }));
    const q = s[s.length - 1], p = out[out.length - 1];
    if (q && p && q.t % 1800 !== 0) {
      if (q.t < p.t + SESSION[tf] + (SESSION[tf] > 3600 ? 1800 : 0)) { p.h = Math.max(p.h, q.c); p.l = Math.min(p.l, q.c); p.c = q.c; }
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
  function wantsBuy(A, i) { return score(A.c[i], A.e20[i], A.e50[i], A.rsi[i], A.hist[i]); }
  function score(p, f, s, r, h) {
    if (s == null || r == null || h == null) return false;
    const sc = (p > f && f > s ? 2 : p < f && f < s ? -2 : p > s ? 1 : -1) + (r > 70 ? -1 : r < 30 ? 1 : r >= 50 ? .5 : -.5) + (h > 0 ? 1 : -1);
    return sc >= 2.5 && r < 72;
  }
  const WARM = 99; // EMA100 needs 100 bars
  const SL_ATR = 1.5, TP_ATR = 2.25;
  // Rule per chart. Daily buys a close above the highest price of the 20 days before (look), so the buy price is known in
  // advance; the others use the score. On short charts the shop's spread is about one ATR, so the target sits further away.
  const RULE = { '1d': { sl: 2, tp: 4, look: 20 }, '1wk': { sl: SL_ATR, tp: TP_ATR }, '1h': { sl: 2, tp: 4 }, '30m': { sl: 2, tp: 4 } };
  const exits = tf => RULE[tf];
  // Short charts buy only while the daily trend is up: was the last finished daily close above its EMA50 at time t?
  function dailyTrend(daily) {
    const e = ema(daily.map(b => b.c), 50);
    return t => { let i = daily.length - 1; while (i >= 0 && !(daily[i].t % 1800 === 0 && daily[i].t + SESSION['1d'] <= t)) i--; return i < 0 || e[i] == null ? null : { up: daily[i].c > e[i], v: e[i] }; };
  }
  // Buy, then sell back at the target or the stop. Entries only on finished bars; exits may happen on the forming one.
  function simulate(bars, closed, { sl = SL_ATR, tp = TP_ATR, gate, look } = {}) {
    const A = indicators(bars), top = i => Math.max(...bars.slice(Math.max(0, i - look), i).map(b => b.h)); // highest price of the bars before i
    const wants = i => (look ? A.c[i] > top(i) : wantsBuy(A, i)) && (!gate || gate(i));
    const trades = []; let open = null, prev = false;
    for (let i = WARM; i < bars.length; i++) {
      const b = bars[i];
      if (open) {
        const stop = b.l <= open.sl, goal = b.h >= open.tp;
        if (stop || goal) { trades.push({ ...open, xi: i, xt: b.t, x: stop ? Math.min(open.sl, b.o) : open.tp, win: !stop }); open = null; }
      }
      if (i > closed) break;
      const want = wants(i);
      if (want && !prev && !open && (look || A.c[i] > A.e100[i])) open = { i, t: b.t, e: A.c[i], sl: A.c[i] - sl * A.atr[i], tp: A.c[i] + tp * A.atr[i] };
      prev = want;
    }
    return { trades, open, A, closed, look, ready: closed >= WARM && wants(closed), level: look && closed >= look ? top(closed + 1) : null }; // level: what the next bar must close above
  }
  function status(sim, bars) {
    const { open, trades, A, closed: i } = sim, last = trades[trades.length - 1];
    if (open) return { act: open.i === i ? 'buy' : 'hold', open };
    if (last && last.xi >= i) return { act: 'sell', last };
    if (i < 0 || A.e50[i] == null) return { act: 'wait', checks: [] };
    if (sim.look) return { act: 'wait', ready: sim.ready, checks: [{ k: 'high', ok: sim.ready, v: sim.level }] };
    const r = A.rsi[i], full = A.c[i] > A.e20[i] && A.e20[i] > A.e50[i];
    return { act: 'wait', ready: wantsBuy(A, i), checks: [
      { k: 'trend', ok: A.e100[i] != null && A.c[i] > A.e100[i], v: A.e100[i] },
      { k: 'mid', ok: A.c[i] > A.e50[i], v: A.e50[i] },
      { k: 'macd', ok: A.hist[i] > 0, v: A.hist[i] },
      { k: 'rsi', ok: r <= 70 && (r >= 50 || full), v: r }] };
  }

  // Forecast: replay past bars at random (sizes in ATR, average direction removed) on top of today's state and
  // run the same buy rule on every path. Says how likely a buy is, at what price, and how far price may move.
  function forecast(bars, sim, { steps = 20, paths = 600, look = 250, blocked = false } = {}) {
    const n0 = sim.closed, A = sim.A; if (n0 < WARM + 30) return null;
    const pool = [];
    for (let i = Math.max(30, n0 - look + 1); i <= n0; i++) { const p = bars[i - 1].c, a = A.atr[i - 1]; pool.push([(bars[i].c - p) / a, (bars[i].h - p) / a, (bars[i].l - p) / a]); }
    const mean = pool.reduce((s, x) => s + x[0], 0) / pool.length;
    const last = (a, n) => ema(a, n)[n0], c0 = A.c.slice(0, n0 + 1), k = n => 2 / (n + 1);
    const m = c0.map((_, i) => i), f12 = ema(c0, 12), f26 = ema(c0, 26), md = m.map(i => f26[i] != null ? f12[i] - f26[i] : null);
    let g = 0, l = 0; for (let i = 1; i <= 14; i++) { const d = c0[i] - c0[i - 1]; d > 0 ? g += d : l -= d; } g /= 14; l /= 14;
    for (let i = 15; i <= n0; i++) { const d = c0[i] - c0[i - 1]; g = (g * 13 + Math.max(d, 0)) / 14; l = (l * 13 + Math.max(-d, 0)) / 14; }
    const S0 = { e20: last(c0, 20), e50: last(c0, 50), e100: last(c0, 100), a: f12[n0], b: f26[n0], sg: md[n0] - A.hist[n0], g, l, atr: A.atr[n0] };
    let seed = 20261224; const rnd = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
    const start = c0[n0], prev0 = sim.ready, tops = sim.look ? bars.slice(n0 + 1 - sim.look, n0 + 1).map(b => b.h) : null, ends = Array.from({ length: steps }, () => []), buys = [], open = sim.open; let tp = 0, sl = 0; const tpAt = [];
    for (let q = 0; q < paths; q++) {
      let p = start, z = { ...S0 }, pc = c0[n0], prev = prev0, bought = false, out = !open, win = tops && tops.slice();
      for (let j = 0; j < steps; j++) {
        const x = pool[Math.floor(rnd() * pool.length)], c = p + (x[0] - mean) * z.atr, h = p + (x[1] - mean) * z.atr, w = p + (x[2] - mean) * z.atr, d = c - pc, U = (o, n) => o + (c - o) * k(n);
        const e20 = U(z.e20, 20), e50 = U(z.e50, 50), e100 = U(z.e100, 100), a = U(z.a, 12), b = U(z.b, 26), sg = z.sg + (a - b - z.sg) * k(9);
        const g = (z.g * 13 + Math.max(d, 0)) / 14, l = (z.l * 13 + Math.max(-d, 0)) / 14, atr = z.atr + (Math.max(h - w, Math.abs(h - pc), Math.abs(w - pc)) - z.atr) * k(14);
        z = { e20, e50, e100, a, b, sg, g, l, atr }; pc = p = c; ends[j].push(c);
        if (!out) { if (w <= open.sl) { sl++; out = true; } else if (h >= open.tp) { tp++; tpAt.push(j + 1); out = true; } }
        const want = win ? c > Math.max(...win) : score(c, e20, e50, l === 0 ? 100 : 100 - 100 / (1 + g / l), a - b - sg);
        if (!blocked && !open && !bought && want && !prev && (win || c > e100)) { bought = true; buys.push({ j: j + 1, e: c, atr }); }
        prev = want; if (win) { win.shift(); win.push(h); }
      }
    }
    const qt = (a, x) => { const s = a.slice().sort((u, v) => u - v); return s.length ? s[Math.min(s.length - 1, Math.floor(x * s.length))] : null; };
    const range = j => ({ lo: qt(ends[j - 1], .1), hi: qt(ends[j - 1], .9) });
    return { steps, range, chance: j => buys.filter(b => b.j <= j).length / paths,
      buy: buys.length ? { lo: qt(buys.map(b => b.e), .2), mid: qt(buys.map(b => b.e), .5), hi: qt(buys.map(b => b.e), .8), atr: qt(buys.map(b => b.atr), .5), when: qt(buys.map(b => b.j), .5) } : null,
      exit: open ? { tp: tp / paths, sl: sl / paths, when: qt(tpAt, .5) } : null };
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
  root.Bar = { GRAMS, PARITY, r50, ema, rsi, indicators, cleanBars, withSpot, lastClosed, simulate, status, forecast, exits, dailyTrend, fxAt, netReturn, summarize, parseAnnounced, lot, goalPrice, budget, SESSION };
  if (typeof module !== 'undefined') module.exports = root.Bar;
})(typeof window !== 'undefined' ? window : globalThis);
