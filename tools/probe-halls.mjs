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
  await go('info');
  console.log('INFO', (await p.evaluate(() => document.body.innerText.replace(/\s+/g, ' '))).match(/.{0,50}グリーンホール.{0,400}/g)?.join('\n'));
  await p.goto('https://shisetsu-yoyaku-sagamihara.jp/', { waitUntil: 'load' }); await p.waitForTimeout(1500);
  await go('sentaku');
  await show('SENTAKU');
} catch (e) { console.log('SAGA ERR', e.message.slice(0, 300)); }
await b.close();
