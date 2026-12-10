import { chromium } from 'playwright';
const b = await chromium.launch();
const p = await b.newPage({ locale: 'ja-JP' });
p.on('dialog', (d) => { console.log('DIALOG', d.message()); d.accept().catch(() => {}); });
const calls = () => p.evaluate(() => [...document.querySelectorAll('[onclick],a[href^="javascript"]')].map((e) => `${(e.innerText || e.value || e.alt || e.title || '').replace(/\s+/g, ' ').trim().slice(0, 30)} => ${(e.getAttribute('onclick') || e.getAttribute('href')).slice(0, 120)}`));
const show = async (t) => { console.log(`\n### ${t} ${p.url()}\n${(await p.evaluate(() => document.body.innerText.replace(/\s+/g, ' '))).slice(0, 1200)}`); console.log('CALLS\n' + (await calls()).slice(0, 50).join('\n')); console.log('SEL', JSON.stringify(await p.evaluate(() => [...document.querySelectorAll('select')].map((s) => ({ n: s.name || s.id, o: [...s.options].map((o) => o.text.trim()).slice(0, 40) }))))); };
try {
  await p.goto('https://shisetsu-yoyaku-sagamihara.jp/', { waitUntil: 'load', timeout: 60000 }); await p.waitForTimeout(2000);
  await show('TOP');
  const go = async (page) => { await p.evaluate((pg) => gotoPage(pg, '', ''), page); await p.waitForLoadState('load').catch(() => {}); await p.waitForTimeout(3000); };
  await go('sentaku');
  await go('shisetsu');
  await show('SHISETSU');
  const step = async (re, tag) => {
    const c = (await calls()).find((x) => re.test(x.split(' => ')[0]));
    console.log('PICK', tag, c);
    if (!c) return false;
    await p.evaluate(c.split(' => ')[1].replace(/^javascript:/i, '').replace(/return false;?/g, ''));
    await p.waitForLoadState('load').catch(() => {}); await p.waitForTimeout(3000);
    await show(tag);
    return true;
  };
  (await step(/グリーンホール/, 'GH')) && (await step(/1,240/, 'MAIN'));
  const html = await p.content();
  console.log('NAV', [...html.matchAll(/<a[^>]*>(?:\s|<[^>]+>)*(\d+月|令和[^<]*月|次|前)[\s\S]{0,40}?<\/a>/g)].map((m) => m[0].replace(/\s+/g, ' ').slice(0, 200)).slice(0, 10).join('\n'));
  console.log('DAYS', [...html.matchAll(/<(td|a)[^>]*(onclick|href)="[^"]*"[^>]*>[\s\S]{0,80}?<\/(td|a)>/g)].map((m) => m[0].replace(/\s+/g, ' ').slice(0, 200)).slice(0, 12).join('\n'));
  console.log('SCRIPTS', [...html.matchAll(/function (\w+)\(([^)]*)\)/g)].map((m) => `${m[1]}(${m[2]})`).join(' '));
  console.log('TABLE', (await p.evaluate(() => [...document.querySelectorAll('table tr')].map((r) => [...r.cells].map((c) => (c.innerText.trim() || [...c.querySelectorAll('img')].map((i) => i.alt || i.title).join('/')).replace(/\s+/g, ' ')).join(' | ')))).slice(0, 30).join('\n'));
} catch (e) { console.log('SAGA ERR', e.message.slice(0, 300)); }
await b.close();
