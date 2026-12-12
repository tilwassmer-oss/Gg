// End-to-end test of the design set-up (generative design v2): node e2e/gdsetup.mjs [url] [screenshotDir]
// Example bracket: wall fixed, load on the arm top; a keep-free box, a kept face, symmetry; project round trip;
// a short optimisation with the set-up.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { declineGuide } = await import('./noguide.mjs');

const url = process.argv[2] ?? 'http://localhost:4173/';
const out = process.argv[3] ?? '.';
const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, locale: 'de-DE', acceptDownloads: true });
await declineGuide(page);
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('dialog', (d) => d.accept());
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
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
const res = {};
// keep-free box, rotate handles
await page.locator('[data-gd-add=box]').click();
await page.waitForTimeout(300);
res.shapeItem = await page.locator('.gd-list li').first().innerText();
await page.getByRole('button', { name: 'Drehen' }).click();
await page.locator('.gd-goal').scrollIntoViewIfNeeded();
await page.waitForTimeout(300);
await page.screenshot({ path: `${out}/gd-setup-box.png` });
// kept face: pick the arm's underside
await page.locator('[data-gd-keep-tool]').click();
await clickAt([55, 10, 30], [0.6, -1, -0.7]);
res.keepFaces = await page.locator('.gd-keep').innerText().then((s) => (s.match(/\d+ Fläche/) ?? [''])[0]);
await page.locator('[data-gd-keep-tool]').click();
await page.locator('.gd-more > summary').click();
await page.getByLabel('quer zu Y').check();
await page.waitForTimeout(300);
await page.screenshot({ path: `${out}/gd-setup-keep.png` });
// project round trip
const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Projekt speichern' }).first().click()]);
const file = await dl.path();
await page.reload();
await page.getByRole('button', { name: 'Advanced' }).click().catch(() => {});
await page.locator('input[type=file]').first().setInputFiles({ name: 'bracket.breakpoint', mimeType: 'application/octet-stream', buffer: require('node:fs').readFileSync(file) });
await page.waitForTimeout(1500);
res.reopenShape = await page.locator('.gd-list li').count();
res.reopenFaces = await page.locator('.gd-keep').innerText().then((s) => (s.match(/\d+ Fläche/) ?? [''])[0]);
await page.locator('.gd-more > summary').click();
res.reopenSym = await page.getByLabel('quer zu Y').isChecked();
// short optimisation with the set-up (coarse resolution, fast mode)
await page.locator('.gd-res input[type=range]').evaluate((el) => {
  el.value = '0';
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
await page.getByRole('button', { name: 'Form optimieren' }).click();
await page.locator('.design-panel').waitFor({ timeout: 900000 });
await page.waitForTimeout(600);
await page.screenshot({ path: `${out}/gd-setup-result.png` });
res.panel = (await page.locator('.design-panel').innerText()).replace(/\n+/g, ' | ').slice(0, 400);
res.noErrors = errors.length === 0;
console.log(res, errors);
await browser.close();
