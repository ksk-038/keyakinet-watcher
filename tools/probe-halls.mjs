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
  for (const ym of ['202711', '202712']) {
    await p.goto(`https://shisetsu-yoyaku-sagamihara.jp/index.php?op=monthly&UseYM=${ym}`, { waitUntil: 'load' }); await p.waitForTimeout(2000);
    console.log('\nMONTH', ym, (await p.evaluate(() => document.body.innerText.replace(/\s+/g, ' '))).match(/令和.{0,20}月/)?.[0]);
    const cells = await p.evaluate(() => [...document.querySelectorAll('table td')].map((c) => c.outerHTML.replace(/\s+/g, ' ')).filter((h) => /href|onclick|○|△|×|抽選|-/.test(h)).slice(0, 14));
    console.log(cells.join('\n').slice(0, 3000));
  }
  for (const d of ['20271127', '20271201', '20271120']) {
    await p.goto(`https://shisetsu-yoyaku-sagamihara.jp/index.php?op=daily&UseDate=${d}`, { waitUntil: 'load' }); await p.waitForTimeout(2000);
    console.log('\nDAY', d, p.url(), (await p.evaluate(() => document.body.innerText.replace(/\s+/g, ' '))).slice(0, 900));
    console.log('ROWS', (await p.evaluate(() => [...document.querySelectorAll('table tr')].map((r) => [...r.cells].map((c) => (c.innerText.trim() || [...c.querySelectorAll('img')].map((i) => i.alt || i.title).join('/')).replace(/\s+/g, ' ')).join(' | ')))).slice(0, 25).join('\n'));
  }
} catch (e) { console.log('SAGA ERR', e.message.slice(0, 300)); }
await b.close();
