// End-to-end smoke test: node e2e/smoke.mjs [url] [screenshotDir]
// Essential mode: loads the example bracket, clamps the wall face, puts 5 kg on the arm, runs "fast", then exercises
// the result screen (plain-language verdict, material comparison, view modes, section, project save/reopen), a point
// load, the print toggle and STEP import.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { declineGuide } = await import('./noguide.mjs');

const url = process.argv[2] ?? 'http://localhost:4173/';
const out = process.argv[3] ?? '.';
const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 860 }, locale: 'de-DE' });
await declineGuide(page);
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await page.goto(new URL('?app=check', url).href);
await page.getByText('Beispiel laden').click();
await page.waitForTimeout(500);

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
// wall face x = 0 (seen from -x), tool "fix" is active by default
await clickAt([0, 10, 20], [-1, -0.4, 0.3]);
// load: top of the arm at x = 55
await page.getByRole('button', { name: /Fläche/ }).first().click();
await clickAt([55, 10, 40], [0.6, -1, 0.7]);
await page.locator('.load input[type=number]').fill('5');
await page.screenshot({ path: `${out}/setup.png` });
const t0 = Date.now();
await page.getByRole('button', { name: 'Berechnen' }).click();
await page.locator('.result-panel').waitFor({ timeout: 120000 });
const secs = (Date.now() - t0) / 1000;
// stress is the default view
const stressDefault = (await page.locator('.viewbar .seg button.on').first().innerText()) === 'Spannung';
await page.waitForTimeout(500);
await page.screenshot({ path: `${out}/result.png` });
const text = await page.locator('.result-panel').innerText();
console.log(text.replace(/\n+/g, ' | '));
console.log(`wall time ${secs.toFixed(1)} s`);
const verdictClass = async () => (await page.locator('.verdict').getAttribute('class')).replace('verdict', '').trim();
const rating0 = await verdictClass();
console.log('rating:', rating0);

const noWhatIf = (await page.locator('.whatif').count()) === 0;
const noSfText = !/Sicherheitsfaktor/.test(text);
// values are hidden until asked for
const valuesHidden = (await page.locator('table.values').count()) === 0;
await page.getByRole('button', { name: /Messwerte/ }).click();
const valuesShown = (await page.locator('table.values').count()) === 1;

// material comparison: only the current material until expanded, then pick ABS
await page.locator('.fold-btn', { hasText: 'Materialvergleich' }).click();
await page.waitForTimeout(200);
const rowsBefore = await page.locator('table.compare:not(.probes):not(.reactions):not(.conv) tbody tr').count();
await page.getByRole('button', { name: /weitere Materialien/ }).click();
await page.locator('table.compare tr', { hasText: 'ABS' }).click();
const current = await page.locator('table.compare tr.current').innerText();
console.log('current material row:', current.replace(/\s+/g, ' '));

// view modes and section
await page.getByRole('button', { name: 'Zug/Druck' }).click();
await page.waitForTimeout(200);
await page.screenshot({ path: `${out}/tc.png` });
const noReserveView = (await page.getByRole('button', { name: 'Reserve', exact: true }).count()) === 0;
// supports and loads are hidden by default, the toggle shows them
const bcHiddenByDefault = !(await page.getByLabel(/Halterungen & Lasten/).isChecked());
await page.getByLabel(/Halterungen & Lasten/).check();
await page.waitForTimeout(200);
await page.screenshot({ path: `${out}/with-bc.png` });
await page.getByLabel(/Halterungen & Lasten/).uncheck();
// stress is the default view, the exaggeration note is advanced only
const noExaggeration = (await page.locator('.deform-info').count()) === 0;
await page.getByRole('button', { name: 'Spannung' }).click();
await page.getByRole('group', { name: 'Schnitt' }).getByRole('button', { name: 'Y' }).click();
await page.waitForTimeout(300);
await page.screenshot({ path: `${out}/section.png` });

// save project, load something else, reopen the project
// save menu: report and values, then the project with result
await page.locator('.result-panel').getByRole('button', { name: 'Speichern' }).click();
const saveOptions = await page.locator('.save-menu .save-item').count();
const [rep] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: /Bericht/ }).click()]);
const reportOk = /report\.html$/.test(rep.suggestedFilename()) && /data:image\/png/.test(require('node:fs').readFileSync(await rep.path(), 'utf8'));
await page.locator('.result-panel').getByRole('button', { name: 'Speichern' }).click();
const [csv] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: /Werte als Tabelle/ }).click()]);
const csvOk = /MPa/.test(require('node:fs').readFileSync(await csv.path(), 'utf8'));
await page.locator('.result-panel').getByRole('button', { name: 'Speichern' }).click();
const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: /Projekt mit Ergebnis/ }).click()]);
const projPath = `${out}/bracket.breakpoint`;
await dl.saveAs(projPath);
await page.getByRole('button', { name: /Bearbeiten/ }).click();
const topButton = await page.getByRole('button', { name: /Ergebnis ansehen/ }).count();
const againLabel = await page.getByRole('button', { name: 'Neu berechnen' }).count();
const noDropzone = (await page.locator('.drop').count()) === 0;
await page.locator('.objects button.icon').first().click();
await page.waitForTimeout(300);
const dropBack = (await page.locator('.drop').count()) === 1;
await page.getByText('Beispiel laden').click();
await page.waitForTimeout(300);
const noResultBefore = (await page.locator('.result-panel').count()) === 0;
await page.locator('input[type=file]').setInputFiles(projPath);
await page.locator('.result-panel').waitFor({ timeout: 20000 });
const reopened = await page.locator('.result-panel').innerText();
console.log('reopened:', reopened.split('\n').slice(0, 6).join(' | '));
await page.screenshot({ path: `${out}/reopened.png` });

// language switch
await page.getByRole('button', { name: 'English' }).click();
const en = (await page.locator('.back').innerText()).replace('←', '').trim();
console.log('EN back button:', en);
await page.screenshot({ path: `${out}/result-en.png` });
await page.getByRole('button', { name: 'Deutsch' }).click();
await page.getByRole('button', { name: /Bearbeiten/ }).click();

// point load + print toggle on a fresh example
await page.locator('.objects button.icon').first().click();
await page.getByText('Beispiel laden').click();
await page.waitForTimeout(400);
await clickAt([0, 10, 20], [-1, -0.4, 0.3]);
await page.getByRole('button', { name: /Punkt/ }).click();
await clickAt([55, 10, 40], [0.6, -1, 0.7]);
const pointLoad = await page.getByText('Punktlast').count();
await page.getByRole('button', { name: /3D-gedruckt/ }).click();
await page.getByRole('button', { name: /Auf der Seite \(X\)/ }).click();
await page.waitForTimeout(300);
// walls & infill: an explicit experimental option, off by default
const fillHidden = (await page.locator('.fill-row').count()) === 0;
const expBadge = await page.locator('.print-box .exp-badge', { hasText: 'Experimentell' }).isVisible();
await page.getByLabel(/Wände & Infill/).check();
const fillShown = (await page.locator('.fill-row').count()) === 1;
await page.getByLabel(/Wände & Infill/).uncheck();
// metals: no 3D printing – the print area disappears and comes back with a plastic
const pickMaterial = async (cat, name) => {
  await page.locator('.mat-pick').click();
  const head = page.locator('.mat-cat-head', { hasText: cat });
  if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click();
  await page.locator('.mat-item', { hasText: name }).first().click();
  await page.waitForTimeout(200);
};
await pickMaterial(/^Metalle/, 'Baustahl S235');
const steelNoPrint = (await page.locator('.print-toggle').count()) === 0 && (await page.locator('.print-box').count()) === 0;
await pickMaterial(/FDM/, /^PLA/);
const plaPrintBack = (await page.locator('.print-box').count()) === 1;
await page.screenshot({ path: `${out}/point-print.png` });
await page.getByRole('button', { name: 'Berechnen' }).click();
await page.locator('.result-panel').waitFor({ timeout: 120000 });
const pointText = await page.locator('.result-panel').innerText();
const solidResult = (await page.locator('.exp-note').count()) === 0;
console.log('point/print:', pointText.split('\n').slice(0, 5).join(' | '));
await page.screenshot({ path: `${out}/point-result.png` });
await page.getByRole('button', { name: /Bearbeiten/ }).click();

// STEP import (OpenCascade WASM in a worker)
await page.locator('.objects button.icon').first().click();
const stepPath = new URL('./fixtures/bracket.step', import.meta.url).pathname;
await page.locator('input[type=file]').setInputFiles(stepPath);
await page.getByText(/cm³/).waitFor({ timeout: 60000 });
const stepInfo = await page.locator('aside section').first().innerText();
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
const checks = {
  verdict: /Hält|Reserve|Bricht/.test(text),
  noWhatIf, noSfText, valuesHidden, valuesShown,
  oneMaterialRow: rowsBefore === 1,
  topButton: topButton === 1, againLabel: againLabel === 1, noDropzone, dropBack,
  pointLoad: pointLoad > 0, pointResult: /Hält|Reserve|Bricht/.test(pointText),
  absSelected: /ABS/.test(current),
  reopened: noResultBefore && /Hält|Reserve|Bricht/.test(reopened),
  english: en === 'Edit',
  noReserveView, bcHiddenByDefault, stressDefault, noExaggeration, saveMenu: saveOptions === 5, reportOk, csvOk, fillHidden, expBadge, fillShown, solidResult, steelNoPrint, plaPrintBack,
};
console.log(checks);
if (Object.values(checks).some((v) => !v)) process.exit(1);
