// End-to-end test of assemblies with a material per body (D2.4): node e2e/parts.mjs [url] [screenshotDir]
// Two touching boxes in one STL: both become test objects, the outer one gets a metal. Clamp x = 0, load x = 100,
// compute; the result lists the materials instead of the material comparison; save and reopen keeps them.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { declineGuide } = await import('./noguide.mjs');
const fs = require('node:fs');

const url = process.argv[2] ?? 'http://localhost:4173/';
const out = process.argv[3] ?? '.';

function boxStl(min, max) {
  const [x0, y0, z0] = min, [x1, y1, z1] = max;
  const v = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
  const f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  return f.map((t) => `facet normal 0 0 0\nouter loop\n${t.map((i) => `vertex ${v[i].join(' ')}`).join('\n')}\nendloop\nendfacet`).join('\n');
}
const stl = `solid two\n${boxStl([0, 0, 0], [50, 10, 10])}\n${boxStl([50, 0, 0], [100, 10, 10])}\nendsolid two\n`;

const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 860 }, locale: 'de-DE', acceptDownloads: true });
await declineGuide(page);
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('dialog', (d) => d.accept());
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await page.goto(new URL('?app=check', url).href);
await page.locator('input[type=file]').first().setInputFiles({ name: 'two.stl', mimeType: 'model/stl', buffer: Buffer.from(stl) });
await page.locator('.assign').waitFor({ timeout: 20000 });
const rows = page.locator('.body-row');
const nBodies = await rows.count();
for (let i = 0; i < nBodies; i++) await rows.nth(i).getByRole('button', { name: 'Testobjekt' }).click();
await page.getByRole('button', { name: 'Übernehmen' }).click();
await page.waitForTimeout(300);
const selects = page.locator('.body-mat select');
const nSelects = await selects.count();
// second body (x 50…100) gets the first metal in the list
const metal = await selects.nth(1).locator('optgroup').last().locator('option').first().getAttribute('value');
await selects.nth(1).selectOption(metal);
const note = (await page.getByText('Bei mehreren Materialien').count()) === 1;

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
await clickAt([0, 5, 5], [-1, -0.4, 0.3]);
await page.getByRole('button', { name: /Fläche/ }).first().click();
await clickAt([100, 5, 5], [1, -0.4, 0.3]);
await page.getByRole('button', { name: 'Berechnen' }).click();
await page.locator('.result-panel').waitFor({ timeout: 120000 });
await page.waitForTimeout(500);
await page.screenshot({ path: `${out}/parts-result.png` });
const partsTable = (await page.locator('table.compare.parts tr').count()) === 2;
const noCompare = (await page.getByText('Materialvergleich').count()) === 0;

// save with result and reopen
await page.locator('.result-panel').getByRole('button', { name: 'Speichern' }).click();
const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: /Projekt mit Ergebnis/ }).click()]);
const projPath = `${out}/two.breakpoint`;
await dl.saveAs(projPath);
await page.reload();
await page.locator('input[type=file]').first().setInputFiles(projPath);
await page.locator('.result-panel').waitFor({ timeout: 20000 });
const reopened = (await page.locator('table.compare.parts tr').count()) === 2;
await page.getByRole('button', { name: /Bearbeiten/ }).click();
const reopenedSelect = (await page.locator('.body-mat select').count()) === 1;

const checks = { twoBodies: nBodies === 2, twoSelects: nSelects === 2, note, partsTable, noCompare, reopened, reopenedSelect, noErrors: errors.length === 0 };
console.log({ errors });
console.log(checks);
fs.rmSync(projPath, { force: true });
await browser.close();
process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
