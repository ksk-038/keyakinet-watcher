import { chromium } from 'playwright';
const b = await chromium.launch();
const p = await b.newPage({ locale: 'ja-JP' });
p.on('dialog', (d) => { console.log('DIALOG', d.message()); d.accept().catch(() => {}); });
const show = async (t) => {
  console.log(`\n### ${t} ${p.url()} turnstile=${!!(await p.$('.cf-turnstile, iframe[src*="challenges.cloudflare"], script[src*="turnstile"], iframe[src*="recaptcha"]'))}\n${(await p.evaluate(() => document.body.innerText.replace(/\s+/g, ' '))).slice(0, 1500)}`);
  console.log('F\n' + (await p.evaluate(() => [...document.querySelectorAll('input,select,button,a')].filter((e) => e.type !== 'hidden' && e.offsetParent).map((e) => `${e.tagName}:${e.type || ''}:${e.name || ''}:${e.id}:${(e.value || e.innerText || '').replace(/\s+/g, ' ').slice(0, 30)}:${(e.getAttribute('href') || e.getAttribute('onclick') || '').slice(0, 80)}`))).slice(0, 60).join('\n'));
};
try {
  await p.goto('https://shisetsu-yoyaku-sagamihara.jp/', { waitUntil: 'load', timeout: 60000 }); await p.waitForTimeout(3000);
  await show('TOP');
  const l = p.locator('a,button,input').filter({ hasText: /空き|施設を探す|空き状況/ });
  console.log('cands', await l.allInnerTexts().catch(() => []));
  if (await l.count()) { await l.first().click(); await p.waitForLoadState('load').catch(() => {}); await p.waitForTimeout(3000); await show('NEXT'); }
  console.log('HALLTEXT', (await p.content()).match(/.{0,80}(グリーンホール|文化会館).{0,80}/g)?.slice(0, 8).join('\n'));
} catch (e) { console.log('SAGA ERR', e.message.slice(0, 300)); }
await b.close();
