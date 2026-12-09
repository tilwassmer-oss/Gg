// End-to-end test of the advanced mode: node e2e/advanced.mjs [url] [screenshotDir]
// Example bracket: wall fixed, 50 N down on the arm (load case 1), 20 N sideways on the arm end
// (load case 2), print direction Z; checks load cases, support forces, probes, fields, convergence.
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
await page.getByRole('button', { name: 'Advanced' }).click();
await page.locator('.header-right').getByRole('button', { name: 'N', exact: true }).click();
await page.getByText('Beispiel laden').click();
await page.waitForTimeout(400);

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
await clickAt([0, 10, 20], [-1, -0.4, 0.3]); // wall -> fixed
await page.getByRole('button', { name: /Last aufbringen/ }).click();
await clickAt([55, 10, 40], [0.6, -1, 0.7]); // arm top
await clickAt([60, 10, 37], [1, -0.4, 0.3]); // arm end face
const amounts = page.getByLabel('Betrag', { exact: true });
await amounts.nth(0).fill('50');
await amounts.nth(1).fill('20');
await page.getByRole('button', { name: /\+ Lastfall/ }).click();
await page.getByLabel('Richtung', { exact: true }).nth(1).selectOption('+y');
await page.getByLabel('Lastfall', { exact: true }).nth(1).selectOption('1');
await page.locator('.adv-row').getByRole('button', { name: 'Z' }).click();
await page.screenshot({ path: `${out}/adv-setup.png` });

await page.getByRole('button', { name: 'Berechnen' }).click();
await page.locator('.result-panel').waitFor({ timeout: 120000 });
await page.waitForTimeout(400);
const verdict = await page.locator('.verdict').innerText();
console.log('verdict:', verdict.replace(/\n+/g, ' | '));
await page.screenshot({ path: `${out}/adv-result.png` });

// load case 1: support forces
await page.locator('.seg.cases').getByRole('button', { name: 'LF 1' }).click();
await page.getByRole('tab', { name: 'Lagerkräfte' }).click();
const sumRow = await page.locator('tr.sum').innerText();
console.log('support force sum LC1:', sumRow.replace(/\s+/g, ' '));
const fz = Number(sumRow.split('\t')[3].replace(/\./g, '').replace(',', '.'));

// probes
await page.getByRole('tab', { name: 'Prüfpunkte' }).click();
await page.getByRole('button', { name: /Prüfpunkte setzen/ }).click();
await clickAt([30, 10, 40], [0.6, -1, 0.7]);
await clickAt([45, 10, 40], [0.6, -1, 0.7]);
const probeRows = await page.locator('table.probes tbody tr').count();
console.log('probe rows:', probeRows, (await page.locator('table.probes').innerText()).replace(/\s+/g, ' '));
await page.getByRole('button', { name: 'Fertig' }).click();

// fields
await page.locator('.field-select select').selectOption('s1');
await page.getByRole('group', { name: 'Schnitt' }).getByRole('button', { name: 'Y' }).click();
await page.waitForTimeout(300);
await page.screenshot({ path: `${out}/adv-s1-section.png` });
await page.locator('.field-select select').selectOption('layer');
await page.waitForTimeout(200);
await page.screenshot({ path: `${out}/adv-layer.png` });

// convergence
await page.getByRole('tab', { name: 'Details' }).click();
await page.getByRole('button', { name: 'Konvergenz prüfen' }).click();
await page.locator('table.conv').waitFor({ timeout: 180000 });
const conv = await page.locator('table.conv').innerText();
console.log('convergence:', conv.replace(/\s+/g, ' '));
await page.screenshot({ path: `${out}/adv-conv.png` });

// back to essential: the advanced extras disappear, the hint chip appears in the editor
await page.getByRole('button', { name: 'Essential' }).click();
const tabsGone = (await page.locator('.tabs').count()) === 0;
await page.getByRole('button', { name: /Bearbeiten/ }).click();
const chip = await page.locator('.adv-chip').innerText();
console.log('chip:', chip.replace(/\n+/g, ' '));
await browser.close();

const weightN = 14.0 * 9.81 / 1000; // ~14 g PLA bracket
const checks = {
  envelope: /Maßgebend: Lastfall/.test(verdict),
  supportSum: Math.abs(-fz - (50 + weightN)) < 0.5,
  probes: probeRows === 2,
  convergence: /%/.test(conv),
  essential: tabsGone && /erweiterte Einstellung/.test(chip),
  noErrors: errors.length === 0,
};
console.log(checks, errors);
if (Object.values(checks).some((v) => !v)) process.exit(1);
