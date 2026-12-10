// 文の京 施設予約ねっと（文京区）を、ブラウザを使わずに読む
//   画面の裏でやりとりしているデータを直接読む。見るのは「練習日・検索日」の1日分ずつだけ（1か月分の表は読まない）
//   流れ：Home → 利用目的で検索 → 施設を選ぶ → 日ごとの空き（1日表示）→ 空いている部屋だけ「時間帯別空き状況」
import * as L from '../lib.mjs';

const BASE = 'https://www.shisetsu.city.bunkyo.lg.jp/user/';
const DEBUG = process.env.DEBUG === '1';
let bytes = 0;

export class Site {
  // relay: { url, secret } を渡すと、日本の中継（jp-relay の1回ずつモード）を通して開く（日本の外から開けないサイト用）
  constructor(base = BASE, relay = null) { this.base = base; this.relay = relay; this.jar = new Map(); this.token = null; }
  async _fetch(url, init) {
    if (!this.relay) return fetch(url, init);
    const headers = { ...init.headers };
    let body = init.body;
    if (body instanceof FormData) { body = new URLSearchParams([...body].map(([k, v]) => [k, String(v)])).toString(); headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8'; }
    const r = await fetch(this.relay.url, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-region': 'ap-northeast-1' }, signal: init.signal,
      body: JSON.stringify({ secret: this.relay.secret, raw: { url: String(url), method: init.method, headers, body: body ?? null } }),
    });
    const j = await r.json().catch(async () => ({ error: `${r.status}` }));
    if (j.error) throw new Error(`中継でエラー（${j.error}）`);
    return { status: j.status, ok: j.status >= 200 && j.status < 300, url: String(url), headers: { get: (k) => (k.toLowerCase() === 'location' ? j.location : null), getSetCookie: () => j.setCookie }, text: async () => j.body };
  }
  cookie() { return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '); }
  async req(path, form = null) {
    for (let i = 0; i < 3; i++) {
      try {
        const r = await this._fetch(new URL(path, this.base), {
          method: form ? 'POST' : 'GET',
          headers: { Cookie: this.cookie(), 'User-Agent': 'Mozilla/5.0', 'Accept-Language': 'ja', ...(form ? { 'X-Requested-With': 'XMLHttpRequest' } : {}) },
          body: form || undefined,
          redirect: 'manual',
          signal: AbortSignal.timeout(180000),
        });
        for (const c of r.headers.getSetCookie?.() || []) { const kv = c.split(';')[0]; const k = kv.indexOf('='); this.jar.set(kv.slice(0, k).trim(), kv.slice(k + 1)); }
        const text = await r.text();
        bytes += text.length;
        if (DEBUG) console.log(`      [通信] ${path.split('/').pop()} ${(text.length / 1e3).toFixed(0)}KB`);
        if (r.status >= 300 && r.status < 400) return this.req(r.headers.get('location'));
        if (!r.ok) throw new Error(`${path} が ${r.status}`);
        const tk = text.match(/name="__RequestVerificationToken"[^>]*value="([^"]+)"/);
        if (tk) this.token = tk[1];
        if (/\/Error/.test(r.url) || /<title>[^<]*エラー/.test(text)) throw new Error(`${path} でエラー画面`);
        return text;
      } catch (e) {
        if (i === 2) throw e;
        await new Promise((x) => setTimeout(x, 5000 * (i + 1)));
      }
    }
  }
  form(fields) {
    const f = new FormData();
    for (const [k, v] of fields) f.append(k, v == null ? '' : String(v));
    f.append('__RequestVerificationToken', this.token || '');
    return f;
  }
}
const dec = (s) => s.replace(/&#x([0-9A-F]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&amp;/g, '&');

// 利用目的で検索して、施設を選び、日ごとの空き状況の画面まで
// facilities が null のときは、「体操・ダンス」で借りられる施設を全部見る
export async function open(site, purpose, facilities) {
  await site.req('Home');
  await site.req('Home/SearchByPurpose', site.form([
    ['HomeModel.SelectedPlaceClassCategory', '1'], ['HomeModel.CapacityFromByPlaceClass', ''], ['HomeModel.CapacityToByPlaceClass', ''],
    ['HomeModel.SelectedPurposeCategory', purpose.categoryCode], ['HomeModel.SelectedPurpose', purpose.useCode],
    ['HomeModel.CapacityFromByPurpose', ''], ['HomeModel.CapacityToByPurpose', ''], ['SelectedLanguageCode', '0'],
  ]));
  const html = await site.req('AvailabilityCheckApplySelectFacility');
  const hidden = [...html.matchAll(/<input type="hidden" name="(SelectFacilities\.Facilities\[\d+\]\.SelectedFacility\.(?:Value|Text))" value="([^"]*)"/g)].map((m) => [m[1], dec(m[2])]);
  const list = [];
  for (let i = 0; i < hidden.length; i += 2) if (/Value$/.test(hidden[i][0])) list.push({ value: hidden[i][1], name: hidden[i + 1]?.[1] });
  const want = facilities ? new Set(facilities.map(L.norm)) : null;
  const picked = want ? list.filter((f) => want.has(L.norm(f.name))) : list;
  if (!picked.length) throw new Error(`施設の一覧が読めません（${list.length}件）`);
  const missing = (facilities || []).filter((n) => !list.some((f) => L.norm(f.name) === L.norm(n)));
  if (missing.length) console.warn(`⚠ 一覧に見つからなかった施設: ${missing.join('、')}`);
  await site.req('AvailabilityCheckApplySelectFacility/Next', site.form([...hidden, ...picked.map((f, i) => [`SelectFacilities.Selected[${i}]`, f.value])]));
  await site.req('AvailabilityCheckApplySelectDays');
  return picked.map((f) => f.name);
}

const cond = (date) => [['SearchCondition.StartDate', date], ['SearchCondition.DisplayTerm', '1'], ['SearchCondition.DisplayCalendar', '0'], ['SearchCondition.TimeZone', '2147483647']];
const tf = (v) => (v === true ? 'true' : v === false ? 'false' : v);
const TF = (v) => (v === true ? 'True' : v === false ? 'False' : v);

// 画面が持っている空き状況のデータを、画面と同じ形の入力欄にして送り返す（サイトがこれを見て動く）
function flat(model, checked = new Set(), key = 'AvailabilitySelectDays') {
  const out = [];
  model.forEach((f, i) => {
    const a = `${key}[${i}]`;
    (f.FacilityNotificationList || []).forEach((n, k) => out.push([`${a}.FacilityNotificationList[${k}].Subject`, n.Subject], [`${a}.FacilityNotificationList[${k}].Body`, n.Body], [`${a}.FacilityNotificationList[${k}].NewsFrom`, n.NewsFrom]));
    (f.Rows || []).forEach((r, ri) => {
      const rr = `${a}.Rows[${ri}]`;
      (r.Cells || []).forEach((c, ci) => {
        const cc = `${rr}.Cells[${ci}]`;
        out.push([`${cc}.IsChecked`, checked.has(c) ? 'true' : 'false'], [`${cc}.FacilityCode`, c.FacilityCode], [`${cc}.DisplayGroupCode`, c.DisplayGroupCode], [`${cc}.UseDate`, c.UseDate],
          [`${cc}.Status`, c.Status], [`${cc}.ClosedDateName`, c.ClosedDateName], [`${cc}.Disabled`, TF(c.Disabled)]);
        (c.ObjectCode || []).forEach((o, k) => out.push([`${cc}.ObjectCode[${k}]`, o]));
      });
      out.push([`${rr}.FacilityCode`, r.FacilityCode], [`${rr}.DisplayGroupCode`, r.DisplayGroupCode], [`${rr}.ObjectName`, r.ObjectName], [`${rr}.ObjectDescription`, r.ObjectDescription], [`${rr}.Capacity`, r.Capacity]);
      (r.ObjectCodeList || []).forEach((o, k) => out.push([`${rr}.ObjectCodeList[${k}]`, o]));
    });
    out.push([`${a}.FacilityCode`, f.FacilityCode], [`${a}.FacilityName`, f.FacilityName], [`${a}.FacilityGuideUrl`, f.FacilityGuideUrl], [`${a}.FacilityDescription`, f.FacilityDescription],
      [`${a}.StartDate`, f.StartDate], [`${a}.DisplayTerm`, f.DisplayTerm], [`${a}.TimeZone`, f.TimeZone]);
    (f.Dates || []).forEach((d, k) => out.push([`${a}.Dates[${k}].Item1`, d?.Item1 ?? '']));
  });
  return out.map(([k, v]) => [k, tf(v)]);
}
const lists = () => {
  const o = [];
  ['1日', '1週間', '2週間', '1ヶ月'].forEach((t, i) => o.push([`SearchCondition.DisplayTermList[${i}].Value`, i + 1], [`SearchCondition.DisplayTermList[${i}].Text`, t]));
  ['横表示', 'カレンダー表示'].forEach((t, i) => o.push([`SearchCondition.DisplayCalendarList[${i}].Value`, i], [`SearchCondition.DisplayCalendarList[${i}].Text`, t]));
  o.push(['SearchCondition.TimeZoneList[0].Value', '2147483647'], ['SearchCondition.TimeZoneList[0].Text', '全日']);
  ['月', '火', '水', '木', '金', '土', '日'].forEach((t, i) => o.push([`SearchCondition.WeekList[${i}].Value`, i + 1], [`SearchCondition.WeekList[${i}].Text`, `${t}曜日`]));
  o.push(['SearchCondition.WeekList[7].Value', 8], ['SearchCondition.WeekList[7].Text', '祝日'], ['SearchCondition.Week', 'System.Collections.Generic.List`1[System.Int32]'], ['MessageNoDataUserModel', '']);
  return o;
};
// 日ごとの空き状況の返事から、施設の一覧を取り出す（多くは AvailabilitySelectDays。横浜市などは Horizontal）
const pickModel = (site, j) => {
  for (const x of Array.isArray(j) ? j : [j]) {
    if (x?.AvailabilitySelectDays) { site.modelKey = 'AvailabilitySelectDays'; return x.AvailabilitySelectDays; }
    if (Array.isArray(x?.Horizontal)) { site.modelKey = 'Horizontal'; return x.Horizontal; }
  }
  return undefined;
};
const parse = (txt, what) => { try { return JSON.parse(txt); } catch { throw new Error(`${what}が読めません（${String(txt).slice(0, 120)}）`); } };

// 1日分の空き状況 → [{ facility, facilityCode, room, cap, status, row, cell }]
export async function day(site, date) {
  const search = async () => {
    const j = parse(await site.req('AvailabilityCheckApplySelectDays/SearchCondition', site.form([...cond(date), ...lists(), ...flat(site.model || [], new Set(), site.modelKey)])), '日ごとの空き状況');
    if (j?.[0]?.Result === 'Error') return j[0].Information;
    site.model = pickModel(site, j);
    return site.model ? null : `中身が空（${JSON.stringify(j).slice(0, 80)}）`;
  };
  // まずはそのまま見たい日を読む。だめなら、画面を開き直したときと同じ最初の読み込みをしてから
  let err = await search();
  if (err) {
    if (DEBUG) console.log(`      そのままでは読めないので開き直します（${err}）`);
    await site.req('AvailabilityCheckApplySelectDays');
    const j = parse(await site.req('AvailabilityCheckApplySelectDays/GetAvailability', site.form([...cond(date), ...lists()])), '最初の空き状況');
    site.model = pickModel(site, j);
    if (!site.model) throw new Error(`最初の空き状況が空です（${Array.isArray(j) ? j.map((x) => Object.keys(x || {}).join('/')).join(' | ') : JSON.stringify(j).slice(0, 120)}）`);
    if (!site.model.some((f) => (f.Rows || []).some((r) => (r.Cells || []).some((c) => c.UseDate?.slice(0, 10) === date)))) {
      err = await search();
      if (err) throw new Error(`日ごとの空き状況でエラー ${err}（${date}）`);
    }
  }
  const out = [];
  for (const f of site.model) for (const row of f.Rows || []) for (const cell of row.Cells || []) {
    if (cell.UseDate?.slice(0, 10) !== date) continue;
    out.push({ facility: f.FacilityName, facilityCode: f.FacilityCode, room: (row.ObjectName || '').trim(), cap: row.Capacity || null, status: cell.Status, row, cell });
  }
  return { cells: out };
}

// 選んだ部屋（同じ日）の時間帯別空き状況 → [{ facility, room, cap, date, time, status }]
export async function times(site, date, picks) {
  const j = parse(await site.req('AvailabilityCheckApplySelectDays/Next', site.form([...cond(date), ...lists(), ...flat(site.model, new Set(picks.map((p) => p.cell)), site.modelKey)])), '次へ進むの返事');
  const r = typeof j === 'string' ? JSON.parse(j) : j;
  if (r?.Result === 'Error') throw new Error(`時間帯の画面へ進めません ${JSON.stringify(r.Information).slice(0, 100)}`);
  const html = await site.req('AvailabilityCheckApplySelectTime');
  const m = html.match(/model: JSON\.parse\("((?:[^"\\]|\\.)*)"\)/);
  if (!m) throw new Error('時間帯別空き状況が読めません');
  const d = JSON.parse(JSON.parse(`"${m[1]}"`));
  const hm = (n) => { const v = Math.round(Number(n)); return `${Math.floor(v / 100)}:${String(v % 100).padStart(2, '0')}`; };
  const out = [];
  for (const f of d.AvailabilityTime?.FacilityList || []) for (const t of f.Tables || []) for (const p of t.Places || []) for (const c of p.Cells || []) {
    out.push({ facility: f.FacilityName, room: (p.ObjectName || '').trim(), cap: p.Capacity || null, date: t.UseDate.slice(0, 10), time: [L.norm(c.FrameName || ''), `${hm(c.TimeFrom)}〜${hm(c.TimeTo)}`].filter(Boolean).join(' '), status: c.Status });
  }
  return out;
}

export const used = () => bytes;

// 横浜市のような新しい型（返事が Horizontal）：1週間分を、時間帯（1=午前 2=午後 3=夜間 0=全日）ごとに読む
//   → [{ room, date, vacant: 'vacant'|'some'|'full', disp: 画面の表示（receptionClosed＝申込期間外 など） }]
export async function weekH(site, start, tz) {
  const lists2 = () => {
    const o = [];
    ['1日', '1週間', '2週間', '1ヶ月'].forEach((t, i) => o.push([`SearchCondition.DisplayTermList[${i}].Value`, i + 1], [`SearchCondition.DisplayTermList[${i}].Text`, t]));
    ['横表示', 'カレンダー表示'].forEach((t, i) => o.push([`SearchCondition.DisplayCalendarList[${i}].Value`, i], [`SearchCondition.DisplayCalendarList[${i}].Text`, t]));
    [['1', '午前'], ['2', '午後'], ['3', '夜間'], ['0', '全日']].forEach(([v, t], i) => o.push([`SearchCondition.TimeZoneList[${i}].Value`, v], [`SearchCondition.TimeZoneList[${i}].Text`, t]));
    ['月', '火', '水', '木', '金', '土', '日'].forEach((t, i) => o.push([`SearchCondition.WeekList[${i}].Value`, i + 1], [`SearchCondition.WeekList[${i}].Text`, `${t}曜日`]));
    o.push(['SearchCondition.WeekList[7].Value', 8], ['SearchCondition.WeekList[7].Text', '祝日']);
    return o;
  };
  const head = (d, z) => [['SearchCondition.StartDate', d], ['SearchCondition.DisplayTerm', '2'], ['SearchCondition.DisplayCalendar', '0'], ['SearchCondition.TimeZone', String(z)]];
  if (!site.modelH) {
    await site.req('AvailabilityCheckApplySelectDays');
    const j = parse(await site.req('AvailabilityCheckApplySelectDays/GetAvailability', site.form([...head(start, 0), ...lists2()])), '最初の空き状況');
    site.modelH = (Array.isArray(j) ? j : [j]).find((x) => Array.isArray(x?.Horizontal))?.Horizontal;
    if (!site.modelH) throw new Error('最初の空き状況が読めません（横浜型）');
  }
  const cur = [];
  site.modelH.forEach((f, i) => (f.Common?.Rows || []).forEach((r, ri) => {
    const a = `Horizontal[${i}].Common.Rows[${ri}]`;
    (r.Cells || []).forEach((c, ci) => cur.push([`${a}.Cells[${ci}].IsChecked`, 'false'], [`${a}.Cells[${ci}].UseDate`, c.UseDate]));
    cur.push([`${a}.Code`, r.Code], [`${a}.IsDisplayGroup`, r.IsDisplayGroup ? 'true' : 'false']);
  }));
  const j = parse(await site.req('AvailabilityCheckApplySelectDays/SearchCondition', site.form([...head(start, tz), ...lists2(), ...cur])), '日ごとの空き状況');
  if (j?.[0]?.Result === 'Error') throw new Error(`日ごとの空き状況でエラー ${j[0].Information}（${start}）`);
  site.modelH = (Array.isArray(j) ? j : [j]).find((x) => Array.isArray(x?.Horizontal))?.Horizontal || site.modelH;
  const out = [];
  if (DEBUG && !site.loggedKeys) { site.loggedKeys = true; const f0 = site.modelH[0] || {}; console.log(`      [横型の中身] 施設のキー: ${Object.keys(f0).join(',')} / Common: ${Object.keys(f0.Common || {}).join(',')} / 部屋: ${Object.keys(f0.Common?.Rows?.[0] || {}).join(',')}`); }
  // 施設の名前（横浜市のように施設がたくさんあるとき、部屋名だけでは区別できないため）
  const facName = (f) => String(f.FacilityName ?? f.Name ?? f.Common?.FacilityName ?? f.Common?.Name ?? f.Title ?? '').trim();
  for (const f of site.modelH) for (const r of f.Common?.Rows || []) for (const c of r.Cells || []) out.push({ facility: facName(f), room: (r.Name || '').trim(), cap: Number(r.Capacity) || null, date: c.UseDate.slice(0, 10), vacant: c.VacantStatus, disp: c.DisplayStatusForUser });
  return out;
}
