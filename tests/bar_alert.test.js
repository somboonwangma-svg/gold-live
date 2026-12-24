// node tests/bar_alert.test.js: replays the archive day by day and checks every buy and sell is announced once
const assert = require('assert'), fs = require('fs'), path = require('path');
const B = require('../bar/core.js'), { run, shop, lock } = require('../scripts/bar_alert.js'), D = path.join(__dirname, '..', 'data');
const load = tf => B.cleanBars(JSON.parse(fs.readFileSync(`${D}/candles/${tf}.json`)).map(([t, o, h, l, c]) => ({ t, o, h, l, c })), tf);
const count = (m, s) => m.filter(x => x.startsWith(s)).length;
(async () => {
  const all = { '1d': load('1d'), '1wk': load('1wk') }, th = { barBuy: 58600, barSell: 58800, announced: '01/01/2560 เวลา 09:00' }; // announced long ago: only candles decide
  for (const tf of ['1d', '1wk']) {
    const bars = all[tf], full = B.simulate(bars, bars.length - 1, B.exits(tf)), S = B.SESSION[tf], from = 140, msgs = []; let state = {};
    const px = shop(th, [], 3600), step = (now, raw, spot) => run(state, { raw: { [tf]: raw }, spot, th, px, now }, async t => { msgs.push(t); return true; });
    for (let i = from; i < bars.length; i++) {
      const b = bars[i], before = bars.slice(0, i), mid = b.t + 3600;
      await step(mid, before, b.o); await step(mid + 60, before, b.o);              // during the session, twice
      await step(b.t + S + 60, bars.slice(0, i + 1), null); const n = msgs.length;
      await step(b.t + S + 120, bars.slice(0, i + 1), null); assert.equal(msgs.length, n); // nothing sent twice
    }
    const tr = full.trades.filter(t => t.i >= from), open0 = B.simulate(bars.slice(0, from), from - 1, B.exits(tf)).open, ended = full.trades.filter(t => t.i >= from || open0 && t.i === open0.i);
    assert.equal(count(msgs, '🤖'), 1); assert.equal(count(msgs, '🟢'), tr.length + (full.open ? 1 : 0));
    assert.equal(count(msgs, '✅'), ended.filter(t => t.win).length); assert.equal(count(msgs, '🛑'), ended.filter(t => !t.win).length);
    console.log(tf, 'buys', count(msgs, '🟢'), 'targets', count(msgs, '✅'), 'stops', count(msgs, '🛑'), 'early', count(msgs, '🟡'), 'not confirmed', count(msgs, '⚪'));
  }
  // a failed send is retried; an announced price at the target ends the round even without new candles
  const bars = all['1d'], px = shop(th, [], 3600), k = B.simulate(bars, bars.length - 1, B.exits('1d')).trades.at(-1), raw = { '1d': bars.slice(0, k.i + 1) }, now = bars[k.i].t + B.SESSION['1d'] + 60;
  const st = { follow: [], sent: [], near: {} }; await run(st, { raw, spot: null, th, px, now }, async () => false); assert.deepEqual(st, { follow: [], sent: [], near: {} });
  await run(st, { raw, spot: null, th, px, now }, async () => true); assert.equal(st.follow.length, 1);
  const out = [], up = { ...th, barBuy: st.follow[0].goal, barSell: st.follow[0].goal + 200, announced: '01/01/2571 เวลา 09:00' };
  await run(st, { raw, spot: null, th: up, px, now: now + 3600 }, async t => { out.push(t); return true; }); assert.equal(out.length, 1); assert(out[0].startsWith('✅')); assert.equal(st.follow.length, 0);
  // prices are set once per candle: a later rate changes neither the kept factor nor the message
  const L = lock({}, raw, 16, now), again = lock(JSON.parse(JSON.stringify(L)), raw, 17, now + 600); assert.deepEqual(L, again); assert.equal(L['1d'][bars[k.i].t], 16);
  const s2 = { follow: [], sent: [], near: {} }; await run(s2, { raw, spot: null, th, px: shop(th, [], 3000), now, locks: L }, async () => true); assert.equal(s2.follow[0].pay, B.r50(k.e * 16));
  // price passing the daily level before the close: the warning quotes the level the app shows, not the live price
  const sm = B.simulate(bars, bars.length - 1, B.exits('1d')), t9 = bars.at(-1).t + 86400 + 3600, m9 = [];
  await run({ follow: [], sent: [], near: {} }, { raw: { '1d': bars }, spot: sm.level * 1.01, th, px, now: t9 }, async t => { m9.push(t); return true; });
  assert.equal(m9.length, 1); assert(m9[0].startsWith('🟡') && m9[0].includes(px.sell(sm.level).toLocaleString('en-US')));
  console.log(out[0]); console.log('ok');
})().catch(e => { console.error(e); process.exit(1); });
