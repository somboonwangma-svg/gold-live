// node tests/bar_core.test.js
const assert = require('assert'), fs = require('fs'), path = require('path');
const B = require('../bar/core.js'), dir = path.join(__dirname, '..');
const near = (a, b, e = 1e-6) => assert(Math.abs(a - b) < e, `${a} != ${b}`);

// 2 baht-weight at 58,800 + 200 fee, shop buys at 58,600
let l = B.lot({ w: 2, price: 58800, fee: 200 }, 58600);
assert.deepEqual([l.cost, l.value, l.pl, l.even], [117800, 117200, -600, 58900]);
near(B.goalPrice({ w: 2, price: 58800, fee: 200 }, 1000), 59400);
near(B.lot({ w: 2, price: 58800, fee: 200 }, 59400).pl, 1000);
let b = B.budget({ money: 100000, sell: 58800, buy: 58600 });
assert.deepEqual([b.w, b.cost, b.left, b.gap], [1, 58800, 41200, 200]);
b = B.budget({ money: 100000, sell: 58800, buy: 58600, step: .25 }); assert.equal(b.w, 1.5); assert.equal(b.gap, 300);
b = B.budget({ money: 58800 * 3, sell: 58800, buy: 58600 }); assert.equal(b.w, 3); assert.equal(b.left, 0);
assert.equal(B.budget({ money: 1000, sell: 58800, buy: 58600 }).w, 0);
assert.equal(new Date(B.parseAnnounced('24/12/2569 เวลา 13:35') * 1000).toISOString(), '2026-12-24T06:35:00.000Z');
assert.equal(B.parseAnnounced(null), null);

// live-quote rows: old ones dropped, one inside the finished session folded in, one after it kept as forming
const D = Date.UTC(2026, 11, 21, 5) / 1000, bar = (t, c) => ({ t, o: c, h: c + 1, l: c - 1, c });
let r = B.cleanBars([bar(D, 10), bar(D + 3723, 12), bar(D + 7201, 14)], '1d'); assert.equal(r.length, 1); assert.equal(r[0].c, 14); assert.equal(r[0].h, 14);
r = B.cleanBars([bar(D, 10), bar(D + 69029, 12)], '1d'); assert.equal(r.length, 2); assert.equal(B.lastClosed(r, '1d', D + 69100), 0);
assert.equal(B.lastClosed([bar(D, 10)], '1d', D + 3600), -1);

r = B.withSpot([bar(D, 10)], '1d', D + 3600, 20); assert.deepEqual([r.length, r[0].h, r[0].c], [1, 20, 20]);
r = B.withSpot([bar(D, 10)], '1d', D + 72000, 20); assert.deepEqual([r.length, r[1].o, B.lastClosed(r, '1d', D + 72001)], [2, 20, 0]);

// a stop that opens below the stop price fills at the open; no entry on the bar still forming
const up = Array.from({ length: 200 }, (_, i) => { const c = 100 + i * .3 + 6 * Math.sin(i / 5); return { t: D + i * 86400, o: c, h: c + 1, l: c - 1, c }; });
const s1 = B.simulate(up, 199); assert(s1.trades.length + (s1.open ? 1 : 0) > 0);
const first = s1.trades[0] || s1.open, cut = up.slice(0, first.i + 1);
assert(B.simulate(cut, first.i).open); assert.equal(B.simulate(cut, first.i - 1).open, null);
const crash = [...cut, { t: first.t + 86400, o: first.sl - 5, h: first.sl - 4, l: first.sl - 6, c: first.sl - 5 }];
near(B.simulate(crash, first.i).trades.at(-1).x, first.sl - 5);
assert.equal(B.status(B.simulate(cut, first.i), cut).act, 'buy'); assert.equal(B.status(B.simulate(crash, first.i), crash).act, 'sell');

// short charts: a quote after the hour starts a new bar, exits sit further away, and a buy needs the daily trend
r = B.cleanBars([bar(D, 10), bar(D + 3900, 12)], '1h'); assert.equal(r.length, 2);
assert.deepEqual([B.exits('30m').tp, B.exits('1h').sl, B.exits('1wk').tp], [4, 2, 2.25]);
const trend = B.dailyTrend(up), end = up[150].t + B.SESSION['1d']; assert.equal(trend(end).up, up[150].c > trend(end).v); assert.equal(trend(end - 1).v, B.dailyTrend(up.slice(0, 150))(end).v); assert.equal(trend(D), null);
const free = B.simulate(up, 199, B.exits('1h')), none = B.simulate(up, 199, { ...B.exits('1h'), gate: () => false });
assert(free.trades.length + !!free.open > 0); assert.equal(none.trades.length + !!none.open, 0); assert.deepEqual(B.simulate(up, 199, { ...B.exits('1h'), gate: () => true }).trades, free.trades);
assert.equal(B.forecast(up, none, { steps: 8, blocked: true }).buy, null);

// daily rule: the level is known a day ahead, stays put while the bar forms, and only a close above it buys
const day = B.exits('1d'), flat = [...up.slice(0, 150).map(x => ({ ...x, o: 100, h: 101, l: 99, c: 100 }))], next = c => [...flat, { t: flat.at(-1).t + 86400, o: 100, h: c + .5, l: 99.5, c }];
assert.equal(B.simulate(flat, 149, day).level, 101);
for (const c of [100.9, 103]) assert.deepEqual([B.simulate(next(c), 149, day).level, B.simulate(next(c), 149, day).open], [101, null]);
assert.equal(B.simulate(next(100.9), 150, day).open, null); const got = B.simulate(next(103), 150, day).open; assert(got.e === 103 && got.sl < 101 && got.tp > 103);
// the forecast starts from the last close, so a moving live price does not change it
{ const f = c => { const b = [...up, { ...up[199], t: up[199].t + 86400, c, h: Math.max(up[199].h, c) }]; const x = B.forecast(b, B.simulate(b, 199, day), { steps: 8 }); return [x.range(8), x.chance(8), x.buy]; }; assert.deepEqual(f(up[199].c + .2), f(up[199].c + .9)); }

// archived candles
const fx = JSON.parse(fs.readFileSync(dir + '/bar/fx.json'));
for (const tf of ['1h', '1d', '1wk']) {
  const bars = B.cleanBars(JSON.parse(fs.readFileSync(`${dir}/data/candles/${tf}.json`)).map(([t, o, h, l, c]) => ({ t, o, h, l, c })), tf);
  const now = bars.at(-1).t + 9e5, rule = B.exits(tf), S = B.simulate(bars, B.lastClosed(bars, tf, now), rule), z = B.summarize(S, bars, 200 / 58800, t => B.fxAt(fx, t, 34.2, now));
  for (const t of S.trades) assert(t.sl < t.e && t.e < t.tp && t.xi > t.i);
  if (tf !== '1h') {
    const f = B.forecast(bars, S, { steps: 8 }), g = B.forecast(bars, S, { steps: 8 }), a = f.range(2), z8 = f.range(8), c = bars.at(-1).c;
    assert.deepEqual([a, f.chance(8), f.buy], [g.range(2), g.chance(8), g.buy]);                 // same input, same answer
    assert(z8.lo < a.lo && a.lo < c && c < a.hi && a.hi < z8.hi); assert(f.chance(2) <= f.chance(8) && f.chance(8) <= 1);
    const k = S.trades.at(-1), b = bars.slice(0, k.i + 1), o = B.simulate(b, k.i, rule), e = B.forecast(b, o, { steps: 20 });
    assert(o.open && e.exit.tp > 0 && e.exit.sl > 0 && e.exit.tp + e.exit.sl <= 1 && e.buy === null);
  }
  console.log(tf, `bars ${bars.length} trades ${z.n} win ${(z.w / z.n * 100).toFixed(0)}% avg ${(z.avg * 100).toFixed(2)}% growth ${(z.growth * 100).toFixed(1)}% hold ${(z.hold * 100).toFixed(1)}%`, B.status(S, bars).act);
}
console.log('ok');
