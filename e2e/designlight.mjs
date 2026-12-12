// End-to-end test of generative design mode B ("as light as possible"): node e2e/designlight.mjs [url] [screenshotDir]
// Example bracket: wall fixed, 50 N down on the arm top; least material for safety factor 2, then the automatic check.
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
page.on('dialog', (d) => d.accept());
await page.goto(new URL('?app=gd', url).href);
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
await page.locator('.gd-res input[type=range]').evaluate((el) => {
  el.value = '0.15';
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
const res = {};
await page.locator('[data-gd-mode=light]').click();
res.sliderGone = (await page.locator('.gd-goal .res-slider').count()) === 0;
res.sfOptions = await page.locator('[data-gd-sf]').allInnerTexts();
await page.locator('[data-gd-sf="2"]').click();
await page.screenshot({ path: `${out}/light-setup.png` });
await page.getByRole('button', { name: 'Form optimieren' }).click();
await page.locator('[data-topo-sf]').waitFor({ timeout: 120000 });
await page.waitForTimeout(4000);
res.liveSF = await page.locator('[data-topo-sf]').innerText();
await page.screenshot({ path: `${out}/light-running.png` });
await page.locator('.design-panel').waitFor({ timeout: 1800000 });
await page.locator('.design-check[data-check=done], .design-check[data-check=error]').waitFor({ timeout: 900000 });
await page.waitForTimeout(500);
res.check = await page.locator('.design-check').getAttribute('data-check');
res.checkSF = await page.locator('[data-check-sf]').getAttribute('data-check-sf').catch(() => null);
res.panel = (await page.locator('.design-panel').innerText()).replace(/\n+/g, ' | ');
res.short = (await page.locator('[data-design-short]').count()) > 0;
await page.screenshot({ path: `${out}/light-result.png` });
if (res.short) {
  // the stricter target starts a new optimisation with the raised target
  res.retargetText = await page.locator('[data-retarget]').innerText();
  await page.locator('[data-retarget]').click();
  await page.locator('[data-topo-sf]').waitFor({ timeout: 120000 });
  res.retargetRuns = true;
  res.newTarget = await page.locator('[data-topo-sf]').innerText();
  await page.locator('.run-modal-backdrop').getByRole('button', { name: 'Abbrechen' }).click();
  await page.locator('[data-confirm-yes]').click().catch(() => {});
  await page.waitForTimeout(500);
  res.newOption = await page.locator('[data-gd-sf]').allInnerTexts();
}
res.noErrors = errors.length === 0;
console.log(res, errors);
await browser.close();
