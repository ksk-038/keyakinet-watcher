import { chromium } from 'playwright';
const b = await chromium.launch();
const p = await b.newPage({ locale: 'ja-JP' });
p.on('dialog', (d) => { console.log('DIALOG', d.message()); d.accept().catch(() => {}); });
const calls = () => p.evaluate(() => [...document.querySelectorAll('[onclick],a[href^="javascript"]')].map((e) => `${(e.innerText || e.value || e.alt || e.title || '').replace(/\s+/g, ' ').trim().slice(0, 30)} => ${(e.getAttribute('onclick') || e.getAttribute('href')).slice(0, 120)}`));
const show = async (t) => { console.log(`\n### ${t} ${p.url()}\n${(await p.evaluate(() => document.body.innerText.replace(/\s+/g, ' '))).slice(0, 1200)}`); console.log('CALLS\n' + (await calls()).slice(0, 50).join('\n')); console.log('SEL', JSON.stringify(await p.evaluate(() => [...document.querySelectorAll('select')].map((s) => ({ n: s.name || s.id, o: [...s.options].map((o) => o.text.trim()).slice(0, 40) }))))); };
try {
  await p.goto('https://shisetsu-yoyaku-sagamihara.jp/', { waitUntil: 'load', timeout: 60000 }); await p.waitForTimeout(2000);
  await show('TOP');
  const c = (await calls()).find((x) => /空き|施設|検索/.test(x));
  console.log('PICK', c);
  if (c) { await p.evaluate(c.split(' => ')[1].replace(/^javascript:/i, '')); await p.waitForLoadState('load').catch(() => {}); await p.waitForTimeout(3000); await show('NEXT'); }
} catch (e) { console.log('SAGA ERR', e.message.slice(0, 300)); }
await b.close();
