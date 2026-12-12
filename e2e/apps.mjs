// End-to-end test of the two programs: node e2e/apps.mjs [url] [screenshotDir]
// Start screen, "Generatives Design" (steps, colours), switch back via the header, bridge from the check into GD.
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
const res = {};
res.startCards = await page.locator('.start-card').count();
await page.screenshot({ path: `${out}/apps-start.png` });
await page.locator('[data-app=gd]').click();
res.pill = await page.locator('[data-app-pill]').getAttribute('data-app-pill');
await page.getByText('Beispiel laden').click();
await page.waitForTimeout(600);
res.noGuideInGd = (await page.locator('.guide').count()) === 0;
res.gdSteps = await page.locator('aside h2').allInnerTexts();
res.accentGd = await page.locator('.app').evaluate((el) => getComputedStyle(el).getPropertyValue('--accent').trim());
res.noStudyInEssential = (await page.locator('[data-study-toggle]').count()) === 0;
await page.getByRole('button', { name: 'Advanced' }).click();
res.accentGdAdv = await page.locator('.app').evaluate((el) => getComputedStyle(el).getPropertyValue('--accent').trim());
res.studyInAdvanced = (await page.locator('[data-study-toggle]').count()) === 1;
await page.screenshot({ path: `${out}/apps-gd.png` });
await page.locator('[data-app-pill]').click();
res.keepsModel = await page.locator('.start p').innerText().catch(() => '');
await page.locator('[data-app=check]').click();
res.checkSteps = await page.locator('aside h2').allInnerTexts();
res.accentCheck = await page.locator('.app').evaluate((el) => getComputedStyle(el).getPropertyValue('--accent').trim());
await page.locator('[data-to-gd]').click();
res.bridged = await page.locator('[data-app-pill]').getAttribute('data-app-pill');
res.noErrors = errors.length === 0;
console.log(res, errors);
await browser.close();
