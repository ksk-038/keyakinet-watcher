// 横浜市「横浜市市民利用施設予約システム」空き監視 → YANAGIBA・LINE通知（東京拠点）
//   ブラウザを使わずに読む（関内ホールの監視と同じ「新しい型」の読み方。1週間ずつ、午前・午後・夜間それぞれの空き）
//   node yokohama/watch.mjs                 … 監視して、新しい空きがあればLINEに送る
//   DEBUG=1 node yokohama/watch.mjs         … 読み取った中身（利用目的・施設・部屋の一覧）をログに出す
//   TEST_NOTIFY=1 node yokohama/watch.mjs   … LINEにテスト送信だけする
import fs from 'node:fs/promises';
import * as L from '../lib.mjs';
import * as H from '../bunkyo/http.mjs';
import * as Y from '../yanagiba.mjs';

const config = JSON.parse(await fs.readFile(new URL('./config.json', import.meta.url), 'utf8'));
const NAME = '横浜市';
const STATE_DIR = 'state-yokohama';
const STATE_FILE = `${STATE_DIR}/state.json`;
const DEBUG = process.env.DEBUG === '1';

async function line(text) {
  const token = process.env.LINE_CHANNEL_ACCESS_TOKEN;
  const to = process.env.LINE_USER_ID;
  if (!token || !to) { console.log(`[LINE未設定のため表示のみ]\n${text}`); return; }
  const parts = [];
  let cur = '';
  for (const ln of text.split('\n')) { if (cur && cur.length + ln.length + 1 > 4800) { parts.push(cur); cur = ''; } cur = cur ? `${cur}\n${ln}` : ln; }
  if (cur) parts.push(cur);
  const r = await fetch('https://api.line.me/v2/bot/message/push', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ to, messages: parts.slice(0, 5).map((t) => ({ type: 'text', text: t.slice(0, 4990) })) }),
  });
  if (!r.ok) throw new Error(`LINE送信に失敗 ${r.status}: ${await r.text()}`);
}

async function loadState() { try { return JSON.parse(await fs.readFile(STATE_FILE, 'utf8')); } catch { return { notified: [] }; } }
async function saveState(s) { await fs.mkdir(STATE_DIR, { recursive: true }); await fs.writeFile(STATE_FILE, JSON.stringify(s, null, 2)); }

const dec = (x) => String(x || '').replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#x([0-9A-F]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&amp;/g, '&');

// 部屋の条件：広さがわかれば config の広さ以上、わからなければ対象（YANAGIBA の条件・空き検索の広さは別に見る）
function roomOk(area, f = {}) { return area != null ? area >= (f.minArea ?? 150) : f.includeUnlabeled !== false; }

function buildMessage(slots, title = `🎉 ${NAME}に空きが出ました`) {
  const byDate = new Map();
  for (const s of slots) {
    if (!byDate.has(s.date)) byDate.set(s.date, new Map());
    const m = byDate.get(s.date);
    const k = `${s.label}（${s.area ? `${Math.round(s.area)}㎡` : '広さ不明'}）`;
    if (!m.has(k)) m.set(k, []);
    if (!m.get(k).includes(s.time)) m.get(k).push(s.time);
  }
  const lines = [title];
  for (const date of [...byDate.keys()].sort()) {
    lines.push('', `📅 ${L.label(date)}`);
    for (const [room, times] of byDate.get(date)) lines.push(`・${room}`, `  ${L.joinTimes(times)}`);
  }
  lines.push('', `予約: ${config.top}`);
  return lines.join('\n');
}

// 利用目的で検索して、出てきた施設を全部選んだ状態にする（その目的で使える部屋の表になる）
async function openPurpose(re, home, site) {
  const all = [...home.matchAll(/"PurposeCategoryCode":(\d+),"PurposeCode":(\d+),"PurposeName":"([^"]+)"/g)];
  const hit = all.find((m) => new RegExp(re).test(m[3]));
  if (!hit) { console.log(`⚠ 利用目的「${re}」がありません`); return 0; }
  await site.req('Home/SearchByPurpose', site.form([
    ['HomeModel.SelectedPlaceClassCategory', '1'], ['HomeModel.CapacityFromByPlaceClass', ''], ['HomeModel.CapacityToByPlaceClass', ''],
    ['HomeModel.SelectedPurposeCategory', hit[1]], ['HomeModel.SelectedPurpose', hit[2]],
    ['HomeModel.CapacityFromByPurpose', ''], ['HomeModel.CapacityToByPurpose', ''], ['SelectedLanguageCode', '0'],
  ]));
  const html = await site.req('AvailabilityCheckApplySelectFacility');
  const hidden = [...html.matchAll(/<input type="hidden"[^>]*?name="(SelectFacilities\.Facilities\[(\d+)\]\.SelectedFacility\.(?:Value|Text))"[^>]*?value="([^"]*)"/g)].map((m) => [m[1], dec(m[3]), m[2]]);
  const list = [];
  for (const [k, v, idx] of hidden) if (/Value$/.test(k)) list.push({ value: v, idx, name: hidden.find((h) => h[2] === idx && /Text$/.test(h[0]))?.[1] });
  console.log(`利用目的「${hit[3]}」: ${list.length}施設`);
  if (DEBUG) console.log(`  施設の一覧: ${list.map((f) => f.name).join('、')}`);
  if (!list.length) return 0;
  await site.req('AvailabilityCheckApplySelectFacility/Next', site.form([...hidden.map(([k, v]) => [k, v]), ...list.map((f) => [`SelectFacilities.Facilities[${f.idx}].IsChecked`, 'true']), ...list.map((f, i) => [`SelectFacilities.Selected[${i}]`, f.value])]));
  return list.length
}

async function scan(dates, G) {
  const tset = new Set(dates);
  const open = [];
  const roomLog = new Map();
  const marks = new Map();
  const seen = new Set(); // 2つの利用目的で同じ部屋が出ても1回だけ
  const starts = [...new Set(dates.map((d) => (L.weekday(d) === '日' ? L.addDays(d, -1) : d)))];
  for (const re of config.purposes) {
    const site = new H.Site(config.base);
    const home = dec(await site.req('Home'));
    if (DEBUG && re === config.purposes[0]) console.log(`利用目的の一覧: ${[...new Set([...home.matchAll(/"PurposeName":"([^"]+)"/g)].map((m) => m[1]))].join('、')}`);
    if (!(await openPurpose(re, home, site))) continue;
    // 1週間ずつ（日曜は前の土曜から）×午前・午後・夜間
    const done = new Set();
    for (const st of starts) {
      if (done.has(st)) continue;
      for (const [tz, zone] of [[1, '午前'], [2, '午後'], [3, '夜間']]) {
        for (const c of await H.weekH(site, st, tz)) {
          done.add(c.date);
          const label = `${c.facility ? `${c.facility} ` : ''}${c.room}`.trim();
          if (L.badRoom(label) || config.excludeRoomWords.some((w) => L.norm(label).includes(L.norm(w)))) continue;
          const ok = roomOk(null, config.roomFilter) || Y.searchHit(G, c.date, null, c.cap);
          Y.saw(NAME, label);
          if (!roomLog.has(label)) roomLog.set(label, `${ok ? '◎' : '　'} ${label}（${c.cap ? `${c.cap}名` : '定員不明'}）`);
          if (!ok || !tset.has(c.date)) continue;
          const k = `${c.date}|${label}|${zone}`;
          if (seen.has(k)) continue;
          seen.add(k);
          const mk = c.disp === 'closed' ? '休' : c.vacant === 'vacant' ? '○' : c.vacant === 'some' ? '△' : '×';
          marks.set(mk, (marks.get(mk) || 0) + 1);
          if (config.notifyMarks.includes(mk)) open.push({ label, area: null, cap: c.cap, date: c.date, time: config.times[zone], usual: true });
        }
      }
    }
  }
  if (DEBUG) console.log(`--- 部屋の一覧（◎が監視対象）---\n${[...roomLog.values()].join('\n')}`);
  console.log(`部屋: ${roomLog.size} / 表のしるし: ${[...marks].map(([k, v]) => `${k}×${v}`).join(' ')} / 通信 ${(H.used() / 1e6).toFixed(1)}MB`);
  return open;
}
async function main() {
  if (process.env.TEST_NOTIFY === '1') { await line(`✅ ${NAME} 空き監視のテスト通知です`); return; }
  const hour = L.jstHour();
  const q = config.quietHours;
  if (q && hour >= q.from && hour < q.to && process.env.FORCE !== '1') { console.log('深夜のためお休み'); return; }

  const today = L.jstToday();
  const G = await Y.load(config.watch, today, NAME);
  // 見張るのは、YANAGIBAのまだ取れていない日と、空き検索の日だけ（LINEもアプリと同じ範囲）
  const dates = [...new Set([...G.dates, ...G.sdates])].sort();
  if (!dates.length) { console.log('見張る日付がありません'); return; }
  console.log(`見張る日付: ${dates.map(L.label).join(' ')}`);

  const state = await loadState();
  let open;
  try {
    open = await scan(dates, G).catch(async (e) => {
      console.log(`1回目は失敗（${e.message.split('\n')[0]}）。30秒後にもう一度やってみます`);
      await new Promise((r) => setTimeout(r, 30000));
      return scan(dates, G);
    });
  } catch (e) {
    console.error(`❌ ${e.message}\n${(e.stack || '').split('\n').slice(1, 4).join('\n')}`);
    const last = state.lastErrorAt ? Date.parse(state.lastErrorAt) : 0;
    const fails = (state.fails || 0) + 1;
    if (fails >= 2 && Date.now() - last > 12 * 3600e3) {
      await line(`⚠️ ${NAME} 空き監視でエラー\n${e.message.slice(0, 300)}\n（12時間に1回だけお知らせします）`).catch(() => {});
      await saveState({ ...state, lastErrorAt: new Date().toISOString(), fails });
    } else await saveState({ ...state, fails });
    process.exitCode = 1;
    return;
  }

  const placed = open.map((s) => ({ ...s, place: s.label }));
  await Y.report(G, { site: 'yokohama', ward: NAME, url: config.top, stateDir: STATE_DIR }, placed);
  open = placed.filter((s) => Y.lineOk(s, G, NAME, placed));
  const key = (s) => `${s.date}|${s.label}|${s.time}`;
  const first = !state.notified.length && !state.lastErrorAt && !state.started;
  const seen = new Set(first ? open.map(key) : state.notified);
  if (first) console.log('初回のため、今ある空きは記録だけします（全部見たいときは notify_all で実行）');
  let fresh = open.filter((s) => !seen.has(key(s)));
  const quiet = fresh.filter((s) => Y.firstLook(s, G, NAME, placed));
  if (quiet.length) { console.log(`作ってすぐの空き検索の結果なので LINE に送らない: ${quiet.length}コマ`); fresh = fresh.filter((s) => !quiet.includes(s)); }
  console.log(`空き ${open.length}コマ（新しく見つかった分 ${fresh.length}コマ）`);
  if (DEBUG && open.length) console.log(`--- 通知文のプレビュー ---\n${buildMessage(open)}`);
  if (process.env.NOTIFY_ALL === '1') await line(open.length ? buildMessage(open, `📋 ${NAME}の今の空き状況`) : `📋 ${NAME}: 今は条件に合う空きがありません`);
  else if (fresh.length) await line(buildMessage(L.widen(fresh, placed)));
  await saveState({ notified: open.map(key), lastErrorAt: state.lastErrorAt, started: true });
}

await main();
