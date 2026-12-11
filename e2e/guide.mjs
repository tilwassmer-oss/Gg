// Step-by-step guide end to end (Essential): node e2e/guide.mjs [url] [screenshotDir]
// Example bracket answered only through the guide: PLA, not printed, wall screwed, 5 kg on the arm top, fast.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const url = process.argv[2] ?? 'http://localhost:4173/';
const out = process.argv[3] ?? '.';
const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, locale: 'de-DE' });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await page.goto(url);
await page.getByText('Beispiel laden').click();
const card = page.locator('.guide-card');
const title = () => card.locator('h3').innerText();
const choose = async (name) => { await card.getByRole('button', { name }).first().click(); await page.waitForTimeout(250); };
const clickAt = async (p, view) => {
  const xy = await page.evaluate(([p, view]) => {
    const v = window.breakpointViewer;
    v.viewFrom(view);
    return v.project(p);
  }, [p, view]);
  await page.waitForTimeout(300);
  await page.mouse.click(xy.x, xy.y);
  await page.waitForTimeout(250);
};
const res = {};
await card.waitFor();
res.offer = await title();
await page.screenshot({ path: `${out}/guide-offer.png` });
await choose(/^Ja/);
res.material = await title();
await page.screenshot({ path: `${out}/guide-material.png` });
await choose(/^PLA/);
res.printed = await title();
await choose(/^Nein/);
res.supType = await title();
await choose(/Angeschraubt/);
res.supPick = await title();
res.pickAtTop = await page.locator('.guide.pick').count() === 1;
res.nextDisabled = await card.getByRole('button', { name: 'Weiter', exact: true }).isDisabled();
await clickAt([0, 10, 20], [-1, -0.4, 0.3]); // wall
await page.screenshot({ path: `${out}/guide-support.png` });
res.supCount = await card.locator('p').first().innerText();
await card.getByRole('button', { name: 'Weiter', exact: true }).click(); await page.waitForTimeout(250);
res.loadType = await title();
await choose(/Auf einer Fläche/);
await clickAt([55, 10, 40], [0.6, -1, 0.7]); // arm top
res.loadValue = await title();
await card.getByLabel('Betrag').fill('5');
res.normalDefault = await card.getByRole('button', { name: /senkrecht/ }).evaluate((b) => b.classList.contains('on'));
await page.screenshot({ path: `${out}/guide-load.png` });
await card.getByRole('button', { name: 'Weiter', exact: true }).click(); await page.waitForTimeout(250);
res.more = await title();
await choose(/^Nein/);
res.mode = await title();
await choose(/Schnell/);
res.go = await title();
await choose('Berechnen');
await page.locator('.result-panel, .verdict').first().waitFor({ timeout: 300000 });
await page.waitForTimeout(800);
await page.screenshot({ path: `${out}/guide-result.png` });
res.guideGone = await page.locator('.guide').count() === 0;
res.noErrors = errors.length === 0;
console.log(res, errors);
await browser.close();
