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
  const link = await p.evaluate(() => [...document.querySelectorAll('table td a')].map((a) => a.getAttribute('href') || a.getAttribute('onclick')).filter(Boolean));
  console.log('LINKS', link.slice(0, 10).join('\n'));
  if (link[0]) {
    const l = link[0];
    if (/^index|^\?/.test(l)) await p.goto(new URL(l, 'https://shisetsu-yoyaku-sagamihara.jp/').href, { waitUntil: 'load' }); else await p.evaluate(l.replace(/return false;?/g, ''));
    await p.waitForLoadState('load').catch(() => {}); await p.waitForTimeout(2500);
    console.log('DAY', p.url(), (await p.evaluate(() => document.body.innerText.replace(/\s+/g, ' '))).slice(0, 1500));
    console.log('DAYHTML', (await p.evaluate(() => [...document.querySelectorAll('table')].map((t) => t.outerHTML.replace(/\s+/g, ' ')).join('\n'))).slice(0, 3000));
  }
} catch (e) { console.log('SAGA ERR', e.message.slice(0, 300)); }
await b.close();
