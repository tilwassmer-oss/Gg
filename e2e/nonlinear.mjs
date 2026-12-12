// End-to-end test of buckling and the non-linear analysis: node e2e/nonlinear.mjs [url] [screenshotDir]
// Example bracket: wall fixed, 50 N down on the arm; buckling check on, plasticity + large deformation on.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { declineGuide } = await import('./noguide.mjs');

const url = process.argv[2] ?? 'http://localhost:4173/';
const out = process.argv[3] ?? '.';
const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, locale: 'de-DE' });
await declineGuide(page);
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await page.goto(new URL('?app=check', url).href);
await page.getByRole('button', { name: 'Advanced' }).click();
await page.getByText('Beispiel laden').click();
await page.waitForTimeout(400);
const clickAt = async (p, view) => {
  const xy = await page.evaluate(([p, view]) => {
    const v = window.breakpointViewer;
    v.viewFrom(view);
    return v.project(p);
  }, [p, view]);
  await page.waitForTimeout(300);
  await page.mouse.click(xy.x, xy.y);
  await page.waitForTimeout(200);
};
await clickAt([0, 10, 20], [-1, -0.4, 0.3]); // wall -> fixed
await page.getByRole('button', { name: /Fläche/ }).first().click();
await clickAt([55, 10, 40], [0.6, -1, 0.7]); // arm top
await page.getByLabel('Betrag', { exact: true }).nth(0).fill('5');
const bk = page.getByLabel('Knicken prüfen');
const res = { bucklingDefault: await bk.isChecked() };
await page.getByLabel('Plastizität', { exact: false }).check();
await page.getByLabel('Große Verformungen', { exact: false }).check();
await page.getByRole('button', { name: 'Berechnen' }).click();
// a long non-linear run asks first (estimate, recommended resolution)
await page.locator('.long-run').waitFor({ timeout: 3000 }).catch(() => {});
res.longRunAsked = await page.locator('.long-run').count() === 1;
if (res.longRunAsked) await page.locator('[data-long-anyway]').click();
await page.locator('.result-panel').waitFor({ timeout: 600000 });
await page.waitForTimeout(400);
await page.locator('section.bk .fold-btn').click();
await page.locator('section.nl .fold-btn').click();
res.bucklingSection = await page.locator('section.bk').count() === 1;
res.bucklingText = (await page.locator('section.bk').innerText()).replace(/\n+/g, ' | ');
res.nlSection = await page.locator('section.nl').count() === 1;
res.nlText = (await page.locator('section.nl').innerText()).replace(/\n+/g, ' | ');
res.curve = await page.locator('svg.nl-curve polyline').count() === 1;
await page.screenshot({ path: `${out}/nl-result.png` });
// buckling mode view
const modeBox = page.getByLabel('Knickform zeigen');
if (await modeBox.count()) {
  await modeBox.check();
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${out}/bk-mode.png` });
  await modeBox.uncheck();
}
// a load step
const opts = await page.locator('.nl-view select option').count();
res.steps = opts - 1;
if (opts > 1) {
  await page.locator('.nl-view select').selectOption({ index: opts - 1 });
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${out}/nl-step.png` });
}
res.noErrors = errors.length === 0;
console.log(res, errors);
await browser.close();
