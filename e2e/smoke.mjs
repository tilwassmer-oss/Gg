// End-to-end smoke test: node e2e/smoke.mjs [url] [screenshotDir]
// Loads the example bracket, clamps the wall face, puts 5 kg on the arm, runs "fast" and checks the result.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const url = process.argv[2] ?? 'http://localhost:4173/';
const out = process.argv[3] ?? '.';
const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 860 }, locale: 'de-DE' });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await page.goto(url);
await page.getByText('Beispiel laden').click();
await page.waitForTimeout(500);

const clickAt = async (p, view) => {
  const xy = await page.evaluate(([p, view]) => {
    const v = window.printcheckViewer;
    v.viewFrom(view);
    return v.project(p);
  }, [p, view]);
  await page.waitForTimeout(300);
  await page.mouse.click(xy.x, xy.y);
  await page.waitForTimeout(200);
};
// wall face x = 0 (seen from -x), tool "fix" is active by default
await clickAt([0, 10, 20], [-1, -0.4, 0.3]);
// load: top of the arm at x = 55
await page.getByRole('button', { name: /Last aufbringen/ }).click();
await clickAt([55, 10, 40], [0.6, -1, 0.7]);
await page.locator('.load input[type=number]').fill('5');
await page.screenshot({ path: `${out}/setup.png` });
const t0 = Date.now();
await page.getByRole('button', { name: 'Berechnen' }).click();
await page.locator('.result').waitFor({ timeout: 120000 });
const secs = (Date.now() - t0) / 1000;
await page.waitForTimeout(500);
await page.screenshot({ path: `${out}/result.png` });
const text = await page.locator('.result').innerText();
console.log(text.replace(/\n+/g, ' | '));
console.log(`wall time ${secs.toFixed(1)} s`);
// language switch
await page.getByRole('button', { name: 'English' }).click();
const en = await page.locator('.result h2').innerText();
console.log('EN title:', en);
await page.screenshot({ path: `${out}/result-en.png` });

// STEP import (OpenCascade WASM in a worker)
await page.getByRole('button', { name: 'Deutsch' }).click();
const stepPath = new URL('./fixtures/bracket.step', import.meta.url).pathname;
await page.locator('input[type=file]').setInputFiles(stepPath);
await page.getByText(/bracket\.step:/).waitFor({ timeout: 60000 });
const stepInfo = await page.locator('.info').innerText();
console.log('STEP:', stepInfo.replace(/\n+/g, ' | '));
await page.screenshot({ path: `${out}/step.png` });
await browser.close();
if (!/11,3 cm³/.test(stepInfo) || /offene Kanten|getrennte/.test(stepInfo)) {
  console.error('STEP import check failed');
  process.exit(1);
}
if (errors.length) {
  console.error('page errors:', errors);
  process.exit(1);
}
if (!/Sicherheitsfaktor/.test(text) || en !== 'Result') process.exit(1);
