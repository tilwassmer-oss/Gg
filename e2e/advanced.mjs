// End-to-end test of the advanced mode: node e2e/advanced.mjs [url] [screenshotDir]
// Example bracket: wall fixed, 50 N down on the arm (load case 1), 20 N sideways on the arm end
// (load case 2), printed upright; checks load cases, support forces, probes, fields, convergence, the circle load,
// the resolution slider and the assignment of several bodies (test object + surroundings with contact suggestion).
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
await page.locator('.header-right').getByRole('button', { name: 'N', exact: true }).click();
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
await clickAt([60, 10, 37], [1, -0.4, 0.3]); // arm end face
const amounts = page.getByLabel('Betrag', { exact: true });
await amounts.nth(0).fill('50');
await amounts.nth(1).fill('20');
await page.getByRole('button', { name: /\+ Lastfall/ }).click();
await page.getByLabel('Richtung', { exact: true }).nth(1).selectOption('+y');
await page.getByLabel('Lastfall', { exact: true }).nth(1).selectOption('1');
await page.getByRole('button', { name: /3D-gedruckt/ }).click();
await page.getByRole('button', { name: /Wie in der Datei/ }).click();
const sliderLabel = await page.locator('.res-value').first().innerText();
console.log('slider:', sliderLabel);
await page.screenshot({ path: `${out}/adv-setup.png` });

await page.getByRole('button', { name: 'Berechnen' }).click();
await page.locator('.result-panel').waitFor({ timeout: 120000 });
await page.waitForTimeout(400);
const verdict = await page.locator('.verdict').innerText();
console.log('verdict:', verdict.replace(/\n+/g, ' | '));
await page.screenshot({ path: `${out}/adv-result.png` });

// load case 1: support forces
await page.locator('.seg.cases').getByRole('button', { name: 'LF 1' }).click();
await page.locator('.fold-btn', { hasText: 'Lagerkräfte' }).click();
const sumRow = await page.locator('tr.sum').innerText();
console.log('support force sum LC1:', sumRow.replace(/\s+/g, ' '));
const fz = Number(sumRow.split('\t')[3].replace(/\./g, '').replace(',', '.'));

// probes
await page.locator('.fold-btn', { hasText: 'Prüfpunkte' }).click();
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
await page.locator('.fold-btn', { hasText: 'Rechendetails' }).click();
// computed automatically in the background: three meshes, then a verdict below the table
await page.locator('table.conv + p').waitFor({ timeout: 180000 });
const convRows = await page.locator('table.conv tbody tr').count();
const conv = (await page.locator('table.conv').innerText()) + ' ' + (await page.locator('table.conv + p').innerText());
const accuracy = await page.locator('.verdict .accuracy').innerText();
const threadsRow = await page.locator('table.values tr', { hasText: 'Rechenkerne' }).innerText();
const threads = Number(threadsRow.replace(/\D+/g, ''));
const refineRow = await page.locator('table.values tr', { hasText: 'Feinrechnung' }).innerText();
console.log('refine:', refineRow.replace(/\s+/g, ' '));
const isolated = await page.evaluate(() => crossOriginIsolated);
console.log('threads:', threads, 'isolated:', isolated);
console.log('accuracy:', accuracy);
console.log('convergence:', conv.replace(/\s+/g, ' '));
await page.screenshot({ path: `${out}/adv-conv.png` });

// back to essential: the advanced extras disappear, the hint chip appears in the editor
await page.getByRole('button', { name: 'Essential' }).click();
const tabsGone = (await page.locator('.probes-fold').count()) === 0;
await page.getByRole('button', { name: /Bearbeiten/ }).click();
const chip = await page.locator('.adv-chip').innerText();
console.log('chip:', chip.replace(/\n+/g, ' '));
await page.getByRole('button', { name: 'Advanced' }).click();

// circle load on the arm top
await page.getByRole('button', { name: /Kreis/ }).click();
await page.locator('label.load', { hasText: 'Durchmesser' }).locator('input').fill('6');
await clickAt([40, 10, 40], [0.6, -1, 0.7]);
const circle = await page.getByText(/Kreis Ø 6/).count();
await page.screenshot({ path: `${out}/adv-circle.png` });

// several bodies: block + touching neighbour block in one STL
const box = (x0, x1) => {
  const v = [[x0,0,0],[x1,0,0],[x1,20,0],[x0,20,0],[x0,0,20],[x1,0,20],[x1,20,20],[x0,20,20]];
  const f = [[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[2,3,7],[2,7,6],[1,2,6],[1,6,5],[3,0,4],[3,4,7]];
  return f.map((t) => `facet normal 0 0 0\nouter loop\n${t.map((i) => `vertex ${v[i].join(' ')}`).join('\n')}\nendloop\nendfacet`).join('\n');
};
const fs = await import('node:fs');
const two = `${out}/two-bodies.stl`;
fs.writeFileSync(two, `solid two\n${box(0, 20)}\n${box(20, 40)}\nendsolid two\n`);
await page.locator('input[type=file]').setInputFiles(two);
await page.locator('.assign').waitFor({ timeout: 20000 });
const rows = await page.locator('.body-row').count();
await page.locator('.body-row').nth(0).getByRole('button', { name: 'Testobjekt' }).click();
await page.locator('.body-row').nth(1).getByRole('button', { name: 'Umgebung' }).click();
await page.screenshot({ path: `${out}/adv-assign.png` });
await page.getByRole('button', { name: 'Übernehmen' }).click();
await page.waitForTimeout(500);
const objects = await page.locator('.objects li').count();
const suggestions = await page.locator('.suggest').count();
await page.screenshot({ path: `${out}/adv-bodies.png` });
console.log('bodies:', rows, 'objects:', objects, 'suggestions:', suggestions);
await browser.close();

const weightN = 14.0 * 9.81 / 1000; // ~14 g PLA bracket
const checks = {
  envelope: /Maßgebend: Lastfall/.test(verdict),
  supportSum: Math.abs(-fz - (50 + weightN)) < 0.5,
  probes: probeRows === 2,
  multiThread: isolated && threads > 1,
  convergence: convRows === 3 && /Netz|konverg|streuen/i.test(conv) && accuracy.length > 0,
  essential: tabsGone && /erweiterte Einstellung/.test(chip),
  slider: /100/.test(sliderLabel),
  circle: circle > 0,
  bodies: rows === 2 && objects === 2 && suggestions >= 1,
  refine: /mm · [\d.]+ Würfel|nicht gemacht/.test(refineRow),
  noErrors: errors.length === 0,
};
console.log(checks, errors);
if (Object.values(checks).some((v) => !v)) process.exit(1);
