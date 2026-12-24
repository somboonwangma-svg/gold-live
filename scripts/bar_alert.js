// Phone alerts for the gold bar app: a buy point coming up, a confirmed buy, and the sell points (target or stop).
// Runs the app's own rules (bar/core.js) on the candles the earlier workflow steps refresh, and remembers what it has
// sent in data/bar-alert-state.json (public, so it never holds the topic, the token or the chat id).
// Sends through ntfy.sh when the repo secret NTFY_TOPIC is set (whoever knows the topic can read and post, so it stays
// out of this public repo), else through Telegram with TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID, else does nothing.
// DRY_RUN=1 prints the messages instead of sending them and leaves the state file alone.
const fs = require('fs'), path = require('path'), B = require('../bar/core.js');
const DATA = path.join(__dirname, '..', 'data'), STATE = path.join(DATA, 'bar-alert-state.json');
const NAME = { '1d': 'กราฟรายวัน', '1wk': 'กราฟรายสัปดาห์' }, BAR = { '1d': 'วันนี้', '1wk': 'สัปดาห์นี้' };
const FRESH = 2 * 3600; // an older price is not "now"
const LINK = 'https://somboonwangma-svg.github.io/gold-live/bar/';

const read = f => { try { return JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8')); } catch (e) { return null; } };
const candles = tf => B.cleanBars((read(`candles/${tf}.json`) || []).map(([t, o, h, l, c]) => ({ t, o, h, l, c })), tf);
const baht = x => x.toLocaleString('en-US', { maximumFractionDigits: 0 }) + ' บาท';
const clock = t => new Date(t * 1000).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) + ' น.';

// Dollar levels as shop prices: what we pay (sell) and what we get back (buy)
function shop(th, m5, spot) {
  const at = B.parseAnnounced(th.announced) || Date.parse(th.changedAt) / 1000, ref = m5.filter(b => b[0] <= at).pop();
  const base = ref && at - ref[0] < 4 * 86400 ? ref[4] : spot; if (!base) return null;
  return atRate(th.barSell / base, th);
}
const atRate = (k, th) => { const sell = u => B.r50(u * k), gap = th.barSell - th.barBuy; return { k, sell, buy: u => sell(u) - gap }; };
// Prices are set once per candle: the baht-per-dollar factor first seen after each close is kept, and the app reads the same file
function lock(locks, raw, k, now) {
  for (const tf of Object.keys(raw)) {
    const i = B.lastClosed(raw[tf], tf, now); if (i < 0) continue;
    const L = locks[tf] || (locks[tf] = {}), t = raw[tf][i].t; if (!L[t]) L[t] = k;
    for (const old of Object.keys(L).sort((a, b) => a - b).slice(0, -40)) delete L[old];
  }
  return locks;
}
const levels = (o, px) => ({ pay: px.sell(o.e), goal: px.buy(o.tp), stop: px.buy(o.sl) });
const plan = v => [`ซื้อเมื่อร้านขายออกราว ${baht(v.pay)}`, `🎯 ขายทำกำไรเมื่อร้านรับซื้อถึง ${baht(v.goal)} (กำไร ${baht(v.goal - v.pay)} ต่อ 1 บาททอง)`, `🛑 ตัดขาดทุนเมื่อร้านรับซื้อลงถึง ${baht(v.stop)} (เสีย ${baht(v.pay - v.stop)} ต่อ 1 บาททอง)`];
const shopNow = th => `ประกาศล่าสุด: ขายออก ${baht(th.barSell)} · รับซื้อ ${baht(th.barBuy)}`;

// How a followed buy ended: on world-gold candles after the buy, or because the announced price reached the level we gave
function ended(f, bars, th) {
  for (const b of bars) if (b.t > f.t) { if (b.l <= f.sl) return 'loss'; if (b.h >= f.tp) return 'win'; }
  const said = B.parseAnnounced(th.announced) || Date.parse(th.changedAt) / 1000;
  if (said > f.at) { if (th.barBuy <= f.stop) return 'loss'; if (th.barBuy >= f.goal) return 'win'; }
  return null;
}

// Works out what is new and sends it. State changes only after a message went out, so a failed one is retried next run.
async function run(state, { raw, spot, th, px: live, now, locks = {} }, send) {
  const pxAt = (tf, bar) => locks[tf]?.[bar.t] ? atRate(locks[tf][bar.t], th) : live;
  const V = Object.keys(NAME).filter(tf => raw[tf]?.length > 130).map(tf => {
    const bars = spot ? B.withSpot(raw[tf], tf, now, spot) : raw[tf], closed = B.lastClosed(bars, tf, now); return { tf, bars, closed, sim: B.simulate(bars, closed, B.exits(tf)), px: pxAt(tf, bars[closed]) };
  });
  if (!state.follow) {
    const lines = ['🤖 บอทเตือนจุดซื้อขายทองแท่งพร้อมทำงานแล้ว', shopNow(th), ''], follow = [], sent = [];
    for (const { tf, bars, sim, px } of V) {
      if (sim.open) { const v = levels(sim.open, px); follow.push({ tf, ...pick(sim.open), ...v, at: now }); sent.push(tf + sim.open.t); lines.push(`${NAME[tf]}: มีรอบที่ซื้อไว้แล้วเมื่อ ${clock(sim.open.t)}`, ...plan(v), ''); continue; }
      const b = sim.level ? { mid: sim.level } : B.forecast(bars, sim, { steps: 8 })?.buy;
      lines.push(`${NAME[tf]}: รอ ยังไม่ซื้อ` + (b ? ` จุดซื้อที่คาดไว้คือร้านขายออกราว ${baht(px.sell(b.mid))}` : ''));
    }
    lines.push('', 'บอทจะเตือนเมื่อใกล้ครบเงื่อนไขซื้อ เมื่อยืนยันซื้อ และเมื่อถึงจุดขาย', 'เป็นผลจากสูตรคำนวณ ไม่รับประกันกำไร และอาจส่งช้ากว่าราคาจริง', LINK);
    if (await send(lines.join('\n'))) Object.assign(state, { follow, sent, near: {} });
    return state;
  }
  for (const f of [...state.follow]) {
    const v = V.find(x => x.tf === f.tf), r = v && ended(f, v.bars, th); if (!r) continue;
    const win = r === 'win', net = (win ? f.goal : f.stop) - f.pay;
    if (await send([`${win ? '✅ ถึงจุดขายทำกำไร' : '🛑 ถึงจุดตัดขาดทุน'} · ทองแท่ง ${NAME[f.tf]}`, `ซื้อไว้ราว ${baht(f.pay)} · จุดขายคือร้านรับซื้อ ${baht(win ? f.goal : f.stop)}`,
      `${win ? 'กำไร' : 'ขาดทุน'}ราว ${baht(Math.abs(net))} ต่อ 1 บาททอง`, shopNow(th), 'เช็กราคาร้านก่อนขายทุกครั้ง', LINK].join('\n'))) state.follow.splice(state.follow.indexOf(f), 1);
  }
  for (const { tf, bars, closed, sim, px } of V) {
    const o = sim.open, last = bars[closed].t, near = state.near[tf];
    if (o && o.i === closed && !state.sent.includes(tf + o.t)) {
      const v = levels(o, px);
      if (await send([`🟢 สัญญาณซื้อทองแท่ง · ${NAME[tf]}`, 'แท่งปิดแล้ว ครบเงื่อนไขซื้อ', ...plan(v), shopNow(th), LINK].join('\n'))) {
        state.sent = [...state.sent, tf + o.t].slice(-100); state.follow.push({ tf, ...pick(o), ...v, at: now }); delete state.near[tf];
      }
    } else if (near && near !== last) {
      if (o || await send(`⚪ ยังไม่ต้องซื้อทองแท่ง · ${NAME[tf]}\nแท่งปิดแล้วแต่ไม่ครบเงื่อนไข บอทจะเฝ้าต่อ`)) delete state.near[tf];
    }
    if (!o && spot && !state.near[tf] && bars.length - 1 === closed + 1) { // would the bar be a buy if it closed at this price?
      const w = B.simulate(bars, closed + 1, B.exits(tf)).open, a = sim.A.atr[closed], x = B.exits(tf);
      const at = sim.level ? { e: sim.level, tp: sim.level + x.tp * a, sl: sim.level - x.sl * a } : w; // the prices the app has been showing
      if (w && w.i === closed + 1 && await send([`🟡 ราคาถึงจุดที่รอซื้อแล้ว · ทองแท่ง ${NAME[tf]}`, `ถ้าแท่ง${BAR[tf]}ปิดที่ราคานี้จะเป็นสัญญาณซื้อ รอบอทยืนยันก่อน`, ...plan(levels(at, px)), shopNow(th), LINK].join('\n'))) state.near[tf] = last;
    }
  }
  return state;
}
const pick = ({ t, e, sl, tp }) => ({ t, e, sl, tp });

async function ntfy(text) {
  const [title, ...rest] = text.split('\n');
  try {
    const r = await fetch('https://ntfy.sh/', { method: 'POST', signal: AbortSignal.timeout(20000), headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topic: process.env.NTFY_TOPIC.trim(), title, message: rest.filter(x => x !== LINK).join('\n').trim(), click: LINK, priority: 4 }) });
    if (r.ok) return true;
    console.log(`::warning::ntfy refused the message: ${r.status}`); // never the topic: this log is public
  } catch (e) { console.log(`::warning::ntfy not reachable: ${e.name}`); }
  return false;
}
async function deliver(text) {
  if (process.env.DRY_RUN) { console.log('--- would send\n' + text); return true; }
  return process.env.NTFY_TOPIC ? ntfy(text) : telegram(text);
}
async function telegram(text) {
  try {
    const r = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN.trim()}/sendMessage`, { method: 'POST', signal: AbortSignal.timeout(20000),
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: process.env.TELEGRAM_CHAT_ID.trim(), text, disable_web_page_preview: true }) });
    if (r.ok) return true;
    console.log(`::warning::Telegram refused the message: ${r.status} ${(await r.json().catch(() => ({}))).description || ''}`); // never the URL: this log is public
  } catch (e) { console.log(`::warning::Telegram not reachable: ${e.name}`); }
  return false;
}

async function main() {
  if (!process.env.DRY_RUN && !process.env.NTFY_TOPIC && !(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID)) return console.log('No ntfy topic or Telegram secrets set, no gold bar alerts sent');
  const now = Math.floor(Date.now() / 1000), th = read('gold-th.json'), m5 = read('candles/5m.json') || [], q = m5[m5.length - 1];
  let spot = q && now - q[0] < FRESH ? q[4] : null;
  if (!spot) try { // the candle feed is behind; second free source for the price alone
    const d = await (await fetch('https://api.gold-api.com/price/XAU', { signal: AbortSignal.timeout(15000) })).json();
    if (d.price > 500 && now - Date.parse(d.updatedAt) / 1000 < FRESH) spot = +d.price;
  } catch (e) { console.log('no second price:', e.name); }
  console.log('candles until', q && new Date(q[0] * 1000).toISOString(), 'spot', spot);
  const px = th && shop(th, m5, spot); if (!px) return console.log('no Thai price yet');
  const raw = Object.fromEntries(['1d', '1wk', '1h', '30m'].map(tf => [tf, candles(tf)])), locks = lock(read('bar-locks.json') || {}, raw, px.k, now);
  if (!process.env.DRY_RUN) fs.writeFileSync(path.join(DATA, 'bar-locks.json'), JSON.stringify(locks));
  const state = await run(read('bar-alert-state.json') || {}, { raw, spot, th, px, now, locks }, deliver);
  if (!process.env.DRY_RUN && state.follow) fs.writeFileSync(STATE, JSON.stringify(state));
  console.log('following', (state.follow || []).length);
}
module.exports = { run, shop, ended, lock };
if (require.main === module) main();
