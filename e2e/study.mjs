// End-to-end test of the variant study: node e2e/study.mjs [url] [screenshotDir]
// Example bracket, coarse grid; two variants (25 % and 35 % material), gallery, open a variant, project round trip.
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
  el.value = '0.1';
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
const res = {};
await page.locator('[data-study-toggle]').check();
res.count = await page.locator('[data-study-count]').getAttribute('data-study-count');
res.chips = await page.locator('.study-chip').allInnerTexts();
await page.locator('.study-setup').scrollIntoViewIfNeeded();
await page.screenshot({ path: `${out}/study-setup.png` });
const t0 = Date.now();
await page.locator('[data-study-run]').click();
await page.locator('[data-run-note]').waitFor({ timeout: 60000 });
res.note1 = await page.locator('[data-run-note]').innerText();
await page.locator('.study-panel').waitFor({ timeout: 2400000 });
res.seconds = Math.round((Date.now() - t0) / 1000);
await page.waitForTimeout(800);
res.cards = await page.locator('[data-study-card]').count();
res.points = await page.locator('[data-study-pt]').count();
res.pareto = await page.locator('.study-card.pareto').count();
res.thumbs = await page.locator('.study-card img').count();
res.panel = (await page.locator('.study-panel').innerText()).replace(/\n+/g, ' | ');
await page.screenshot({ path: `${out}/study-gallery.png` });
// open a variant like a single design, then back to the gallery
await page.locator('.study-card-btn:not([disabled])').first().click();
await page.locator('.design-panel').waitFor({ timeout: 60000 });
res.opened = true;
await page.screenshot({ path: `${out}/study-variant.png` });
await page.locator('.design-panel .back').first().click();
res.backToStudy = (await page.locator('.study-panel').count()) === 1;
await page.locator('.study-panel .back').first().click();
res.linkInEdit = (await page.locator('[data-study-open]').count()) === 1;
// project round trip: the study comes back, a variant is rebuilt from its densities
const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Projekt speichern' }).first().click()]);
const file = await dl.path();
res.fileKB = Math.round(require('node:fs').statSync(file).size / 1024);
await page.reload();
await page.getByRole('button', { name: 'Advanced' }).click().catch(() => {});
await page.locator('input[type=file]').first().setInputFiles({ name: 'bracket.breakpoint', mimeType: 'application/octet-stream', buffer: require('node:fs').readFileSync(file) });
await page.waitForTimeout(1500);
await page.locator('[data-study-open]').click();
res.reopenCards = await page.locator('[data-study-card]').count();
await page.locator('.study-card-btn:not([disabled])').first().click();
await page.locator('.design-panel').waitFor({ timeout: 60000 });
res.reopenGeometry = await page.locator('[data-geometry]').count() === 0 ? 'exact' : await page.locator('[data-geometry]').getAttribute('data-geometry');
await page.screenshot({ path: `${out}/study-reopen.png` });
res.noErrors = errors.length === 0;
console.log(res, errors);
await browser.close();
