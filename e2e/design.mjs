// End-to-end test of the generative design (topology optimisation): node e2e/design.mjs [url] [screenshotDir]
// Example bracket: wall fixed, 50 N down on the arm top; keep 30 % of the material.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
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
await page.getByLabel('Anteil des Materials, der bleibt').fill('0.3');
// coarse resolution: the test is about the workflow, not the figures
await page.locator('.gd-res input[type=range]').evaluate((el) => {
  el.value = '0.15';
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
const res0 = await page.locator('.res-value').first().innerText();
const res = { res0, keepLabel: await page.locator('.gd-goal .res-value').first().innerText() };
await page.getByRole('button', { name: 'Form optimieren' }).click();
// live view in the running window
await page.locator('.rm-density').first().waitFor({ timeout: 120000 });
await page.waitForTimeout(3000);
await page.screenshot({ path: `${out}/design-running.png` });
res.liveText = (await page.locator('.rm-panel').innerText()).replace(/\n+/g, ' | ');
await page.locator('.design-panel').waitFor({ timeout: 900000 });
await page.waitForTimeout(600);
await page.screenshot({ path: `${out}/design-result.png` });
res.panel = (await page.locator('.design-panel').innerText()).replace(/\n+/g, ' | ');
await page.getByLabel('Originalteil durchscheinend zeigen').uncheck();
await page.waitForTimeout(400);
await page.screenshot({ path: `${out}/design-only.png` });
const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Als STL herunterladen' }).click()]);
const file = await dl.path();
const buf = readFileSync(file);
res.stlName = dl.suggestedFilename();
res.stlTris = buf.readUInt32LE(80);
res.stlSizeOk = buf.length === 84 + 50 * res.stlTris;
const [dl3] = await Promise.all([page.waitForEvent('download'), page.locator('[data-3mf]').click()]);
const buf3 = readFileSync(await dl3.path());
res.threeMfName = dl3.suggestedFilename();
res.threeMfZip = buf3.readUInt32LE(0) === 0x04034b50 && buf3.length > 1000;
res.geometry = await page.locator('[data-geometry]').getAttribute('data-geometry').catch(() => 'exact');
// stage 2: compute the optimised shape
await page.getByRole('button', { name: 'Form nachrechnen' }).click();
await page.locator('.result-panel:not(.design-panel)').waitFor({ timeout: 900000 });
await page.waitForTimeout(800);
await page.screenshot({ path: `${out}/design-verified.png` });
res.verdict = await page.locator('.verdict-title').first().innerText();
res.inCheck = await page.locator('[data-app-pill]').getAttribute('data-app-pill');
res.bridgeBack = await page.locator('.result-panel .app-bridge').innerText().then((s) => s.replace(/\n+/g, ' | '));
res.verifyDetails = await page.locator('.result-panel').innerText().then((s) => (s.match(/Würfel[^\n]*/) ?? [''])[0]);
await page.getByRole('button', { name: /Bearbeiten/ }).first().click();
await page.waitForTimeout(300);
res.notice = await page.locator('.design-origin').innerText().then((s) => s.replace(/\n+/g, ' | '));
res.closedMesh = await page.getByText('nicht geschlossen').count() === 0;
res.supportsCarried = await page.locator('.load.support').count();
res.loadsCarried = await page.locator('.load-card').count();
await page.screenshot({ path: `${out}/design-edit.png` });
// bridge back: the generative design with its result
await page.locator('[data-back-gd]').click();
await page.waitForTimeout(400);
res.backInGd = await page.locator('[data-app-pill]').getAttribute('data-app-pill');
res.designShown = await page.locator('.design-panel').count() === 1;
await page.locator('.design-panel .back').first().click();
res.reopen = await page.getByRole('button', { name: 'Optimierte Form öffnen' }).count() === 1;
res.noticeGone = await page.locator('.design-origin').count() === 0;
res.noErrors = errors.length === 0;
console.log(res, errors);
await browser.close();
