// 吹田市「公共施設予約・照会システム」空き監視 → YANAGIBA・LINE通知（板橋区と同じ仕組みのサイトなので、画面操作は itabashi/scrape.mjs を使う）
//   node suita/watch.mjs                  … 監視して、新しい空きがあればLINEに送る
//   DEBUG=1 node suita/watch.mjs          … 読み取った中身をログに出し、画面を debug-suita/ に保存
//   TEST_NOTIFY=1 node suita/watch.mjs    … LINEにテスト送信だけする
import { chromium } from 'playwright';
import * as B from '../browser.mjs';
import fs from 'node:fs/promises';
import * as L from '../lib.mjs';
import * as S from '../itabashi/scrape.mjs';
import * as Y from '../yanagiba.mjs';

const config = JSON.parse(await fs.readFile(new URL('./config.json', import.meta.url), 'utf8'));
const ROOMS = JSON.parse(await fs.readFile(new URL('./rooms.json', import.meta.url), 'utf8'));
const NAME = '吹田市';
const BASE = '大阪';
const TOP = config.top;
const STATE_DIR = 'state-suita';
const STATE_FILE = `${STATE_DIR}/state.json`;
const DEBUG = process.env.DEBUG === '1';

async function line(text) {
  // 長い通知は吹き出しを分ける（1回の送信に最大5つ。LINEの通数は1回分）
  const parts = [];
  let cur = '';
  for (const ln of text.split('\n')) {
    if (cur && cur.length + ln.length + 1 > 4800) { parts.push(cur); cur = ''; }
    cur = cur ? `${cur}\n${ln}` : ln;
  }
  if (cur) parts.push(cur);
  if (parts.length > 5) parts.splice(4, Infinity, `${parts[4].slice(0, 4700)}\n…（長いので省略しました。サイトで確認してください）`);
  const token = process.env.LINE_CHANNEL_ACCESS_TOKEN;
  const to = process.env.LINE_USER_ID;
  if (!token || !to) { console.log(`[LINE未設定のため表示のみ]\n${text}`); return; }
  const r = await fetch('https://api.line.me/v2/bot/message/push', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ to, messages: parts.map((t) => ({ type: 'text', text: t.slice(0, 4990) })) }),
  });
  if (!r.ok) throw new Error(`LINE送信に失敗 ${r.status}: ${await r.text()}`);
}

async function loadState() {
  try { return JSON.parse(await fs.readFile(STATE_FILE, 'utf8')); } catch { return { notified: [] }; }
}
async function saveState(s) {
  await fs.mkdir(STATE_DIR, { recursive: true });
  await fs.writeFile(STATE_FILE, JSON.stringify(s, null, 2));
}

// 部屋名「仲宿地域センターレクホール（１４０名）」「仲町地域センター第１レクホール　１７０名」→ 名前と定員
export function splitRoom(raw) {
  const t = (raw || '').normalize('NFKC').trim();
  const m = t.match(/[\s(（【]*(\d+)名[)）】]?\s*$/);
  return { name: (m ? t.slice(0, m.index) : t).trim(), cap: m ? Number(m[1]) : null };
}

// 施設の見出し（地域センター・集会所など）と部屋名から、通知で見せる名前
function display(building, name) {
  if (['地域センター', '集会所'].includes(building) || L.norm(name).includes(L.norm(building))) return name;
  return `${building} ${name}`;
}

// 部屋の広さ(㎡)を rooms.json から（通知に出る部屋名で探す）。わからなければ null
export function areaOf(label) {
  const k = Object.keys(ROOMS).find((k) => k !== '_説明' && L.norm(k) === L.norm(label));
  return k ? ROOMS[k] : null;
}

// 部屋の条件: 広さが分かれば150㎡以上。広さ不明なら対象
//   ただし広さ不明でも、定員が minCapacityIfUnknown（100名）未満なら小部屋として外す
export function roomOk({ cap, area }, f = {}) {
  if (area != null) return area >= (f.minArea ?? 150);
  if (cap != null && f.minCapacityIfUnknown && cap < f.minCapacityIfUnknown) return false;
  return f.includeUnlabeled !== false;
}

export function markOf(raw) {
  const t = L.norm(raw);
  if (/予約済|休館|利用できません|[×✕]/.test(t)) return '×';
  if (/一部|△/.test(t)) return '△';
  if (/空いて|空き|[○◯〇]/.test(t)) return '○';
  return t || '?';
}

function buildMessage(slots, title = `🎉 ${NAME}に空きが出ました`) {
  const byDate = new Map();
  for (const s of slots) {
    const info = [s.area ? `${Math.round(s.area)}㎡` : '広さ不明', s.cap ? `${s.cap}名` : ''].filter(Boolean).join('・');
    const k = `${s.label}（${info}）`;
    if (!byDate.has(s.date)) byDate.set(s.date, new Map());
    const m = byDate.get(s.date);
    if (!m.has(k)) m.set(k, []);
    if (!m.get(k).includes(s.time)) m.get(k).push(s.time);
  }
  const lines = [title];
  for (const date of [...byDate.keys()].sort()) {
    lines.push('', `📅 ${L.label(date)}`);
    for (const [room, times] of byDate.get(date)) lines.push(`・${room}`, `  ${L.joinTimes(times)}`);
  }
  lines.push('', `予約: ${TOP}`);
  return lines.join('\n');
}

async function scan(browser, targets, G) {
  const ctx = await B.light(await browser.newContext({ locale: 'ja-JP', timezoneId: 'Asia/Tokyo', viewport: { width: 1280, height: 900 } }), { images: true });
  const page = await ctx.newPage();
  page.on('dialog', async (d) => { console.warn(`ダイアログ: ${d.message()}`); await d.accept().catch(() => {}); });
  const weekdays = [...new Set([...targets.map(L.weekday), '祝'])];
  const tset = new Set(targets);
  const seenCell = new Set(); // 2つの検索で同じ部屋が出ても1回だけ数える
  const marks = new Map();
  const open = [];
  const roomLog = new Map();
  const hitBy = new Map(); // 部屋ごとに、どの利用目的の検索で出てきたか
  try {
    for (const s of config.searches) {
      const n = await S.open(page, { ...s, top: TOP });
      let start = targets[0];
      let pages = 0;
      while (start && pages++ < 10) {
        await S.show(page, start, weekdays);
        const cells = await S.read(page, start);
        if (pages === 1) {
          // 表に出た施設と、ページを切り替える押しボタン（施設が多いと表が何ページかに分かれることがある）
          const nav = await page.evaluate(() => [...document.querySelectorAll('a, img, input[type=button], input[type=image]')].map((e) => (e.alt || e.value || e.textContent || '').trim()).filter((t) => /次|前|ページ/.test(t) && t.length < 30));
          console.log(`  表に出た施設: ${[...new Set(cells.map((c) => c.building))].join('・')} / 切り替え: ${[...new Set(nav)].join('・') || 'なし'}`);
          if (DEBUG) for (const b of new Set(cells.map((c) => c.building))) console.log(`    ${b}: ${[...new Set(cells.filter((c) => c.building === b).map((c) => c.room))].join('・')}`);
        }
        const dates = [...new Set(cells.map((c) => c.date).filter(Boolean))].sort();
        console.log(`【${s.category} → ${s.genre}】${n}部屋を選択 / ${start}〜 表示: ${dates.map(L.label).join(' ')}`);
        if (!dates.length) break;
        for (const c of cells) {
          const { name, cap } = splitRoom(c.room);
          const label = display(c.building, name);
          // 外す言葉があっても、keepRoomWords にある部屋（内本町の多目的ホールの半面など、半面でしか借りられない部屋）は見る
          const keep = (config.keepRoomWords || []).some((w) => L.norm(label).includes(L.norm(w)));
          if (L.badRoom(label) || (!keep && (config.excludeRoomWords || []).some((w) => L.norm(label).includes(L.norm(w))))) continue;
          // 部屋が多い検索は、名前に決めた言葉がある部屋だけ（小さい会議室を外す）
          if (s.only && !s.only.some((w) => L.norm(label).includes(L.norm(w)))) continue;
          const area = areaOf(label);
          // いつもの条件（config の広さか広さ不明）。YANAGIBAのまだ取れていない日は大阪の条件（平日70㎡・休日120㎡以上）も
          const usual = roomOk({ cap, area }, config.roomFilter) || (G.dates.has(c.date) && Y.bigEnough(area, c.date, cap ?? null, BASE));
          // 空き検索の日は、その広さの部屋も
          const ok = usual || Y.searchHit(G, c.date, area, cap ?? null);
          if (!hitBy.has(label)) hitBy.set(label, new Set());
          hitBy.get(label).add(`${s.category} → ${s.genre}`);
          Y.saw(NAME, label);
          if (!roomLog.has(label)) roomLog.set(label, `${ok ? '◎' : '　'} ${label}（${cap ?? '定員不明'}${cap ? '名' : ''}${area ? ` ${area}㎡` : ''}）`);
          if (!ok || !tset.has(c.date)) continue;
          const time = L.fmtTime(c.time);
          const k = `${c.date}|${label}|${time}`;
          if (seenCell.has(k)) continue;
          seenCell.add(k);
          const mk = markOf(c.sym);
          marks.set(c.sym, (marks.get(c.sym) || 0) + 1);
          if (config.notifyMarks.includes(mk)) open.push({ label, cap, area, date: c.date, time, usual });
        }
        const last = dates.at(-1);
        start = targets.find((d) => d > last);
      }
    }
  } catch (e) {
    await S.snap(page, 'error', true);
    throw e;
  } finally {
    await ctx.close();
  }
  if (DEBUG) console.log(`--- 部屋ごとの利用目的 ---\n${[...hitBy].map(([k, v]) => `${k}\t${[...v].join(' / ')}`).join('\n')}`);
  if (DEBUG) console.log(`--- 部屋の一覧（◎が監視対象）---\n${[...roomLog.values()].join('\n')}`);
  console.log(`監視対象の部屋: ${[...roomLog.values()].filter((v) => v.startsWith('◎')).length} / 表のアイコン: ${[...marks].map(([k, v]) => `${k || '(空)'}×${v}`).join(' ')}`);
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
  const browser = await chromium.launch();
  let open;
  try {
    // サイトが一時的に重くて止まったときは、30秒待ってもう一度だけやり直す
    open = await scan(browser, dates, G).catch(async (e) => {
      console.log(`1回目は失敗（${e.message.split('\n')[0]}）。30秒後にもう一度やってみます`);
      await new Promise((r) => setTimeout(r, 30000));
      return scan(browser, dates, G);
    });
  } catch (e) {
    console.error(`❌ ${e.message}\n${(e.stack || '').split('\n').slice(1, 4).join('\n')}`);
    const last = state.lastErrorAt ? Date.parse(state.lastErrorAt) : 0;
    // 1回だけのエラー（サイトが一時的に重い・つながりにくいなど）はお知らせしない。2回続けて失敗したらお知らせ
    const fails = (state.fails || 0) + 1;
    if (fails >= 2 && Date.now() - last > 12 * 3600e3) {
      await line(`⚠️ ${NAME} 空き監視でエラー\n${e.message.slice(0, 300)}\n（12時間に1回だけお知らせします）`).catch(() => {});
      await saveState({ ...state, lastErrorAt: new Date().toISOString(), fails });
    } else await saveState({ ...state, fails });
    process.exitCode = 1;
    return;
  } finally {
    await browser.close();
  }

  const placed = open.map((s) => ({ ...s, place: s.label }));
  await Y.report(G, { site: 'suita', ward: NAME, url: TOP, stateDir: STATE_DIR }, placed);
  // LINE: アプリのお知らせと同じ範囲（まだ取れていない日の練習の時間に重なる空き・空き検索に当てはまる空き）
  // 予約サイトで○でも、先着予約がまだ始まっていない空きは送らない（始まったら送る）
  open = placed.filter((s) => Y.lineOk(s, G, NAME, placed));
  const key = (s) => `${s.date}|${s.label}|${s.time}`;
  // 初めて動いたとき（通知記録がないとき）は、今ある空きを記録するだけにする（全部が一度に届くのを防ぐ）
  const first = !state.notified.length && !state.lastErrorAt && !state.started;
  const seen = new Set(first ? open.map(key) : state.notified);
  if (first) console.log('初回のため、今ある空きは記録だけします（全部見たいときは notify_all で実行）');
  const fresh = open.filter((s) => !seen.has(key(s)));
  // 空き検索を作ってすぐの最初の結果は LINE に送らない（送ったことにして、あとで同じ空きを送らない）
  const quiet = fresh.filter((s) => Y.firstLook(s, G, NAME, placed));
  if (quiet.length) { console.log(`作ってすぐの空き検索の結果なので LINE に送らない: ${quiet.length}コマ`); fresh.splice(0, fresh.length, ...fresh.filter((s) => !quiet.includes(s))); }
  console.log(`空き ${open.length}コマ（新しく見つかった分 ${fresh.length}コマ）`);
  if (DEBUG && open.length) console.log(`--- 通知文のプレビュー ---\n${buildMessage(open)}`);
  if (process.env.NOTIFY_ALL === '1') await line(open.length ? buildMessage(open, `📋 ${NAME}の今の空き状況（大きい部屋）`) : `📋 ${NAME}: 今は条件に合う空きがありません`);
  // 新しく空いたコマに、つながる今の空きも足して「13:00〜17:30」のように送る
  else if (fresh.length) await line(buildMessage(L.widen(fresh, placed)));
  await saveState({ notified: open.map(key), lastErrorAt: state.lastErrorAt, started: true });
}

await main();
