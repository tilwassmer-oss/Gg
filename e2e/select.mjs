// End-to-end test of the brush / lasso selection (D5.2): node e2e/select.mjs [url] [screenshotDir]
// Paints a support on the wall of the example bracket (undo / redo / apply), then lassoes the arm from above as a
// load and checks that only visible triangles were taken (no face pointing down).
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

const project = (pts, view) => page.evaluate(([pts, view]) => {
  const v = window.breakpointViewer;
  if (view) v.viewFrom(view);
  return pts.map((p) => v.project(p));
}, [pts, view]);
const count = async () => {
  const s = await page.locator('.sel-count').innerText();
  const m = s.replace(/\./g, '').match(/(\d+)/);
  return m ? +m[1] : 0;
};

// brush on the wall face x = 0, seen from -x ("Fest" is the active tool)
await page.locator('.sel-modes button', { hasText: 'Pinsel' }).first().click();
const wall = await project([[0, 4, 12], [0, 16, 12], [0, 16, 28]], [-1, -0.4, 0.3]);
await page.waitForTimeout(300);
await page.mouse.move(wall[0].x, wall[0].y);
await page.mouse.down();
for (let i = 1; i <= 10; i++) await page.mouse.move(wall[0].x + ((wall[1].x - wall[0].x) * i) / 10, wall[0].y + ((wall[1].y - wall[0].y) * i) / 10);
await page.mouse.up();
await page.waitForTimeout(200);
const afterStroke1 = await count();
// second stroke = second undo step
await page.mouse.move(wall[1].x, wall[1].y);
await page.mouse.down();
for (let i = 1; i <= 10; i++) await page.mouse.move(wall[1].x + ((wall[2].x - wall[1].x) * i) / 10, wall[1].y + ((wall[2].y - wall[1].y) * i) / 10);
await page.mouse.up();
await page.waitForTimeout(200);
const afterStroke2 = await count();
await page.screenshot({ path: `${out}/brush.png` });
await page.keyboard.press('Control+z');
await page.waitForTimeout(100);
const afterUndo = await count();
await page.getByRole('button', { name: /Wiederholen/ }).click();
await page.waitForTimeout(100);
const afterRedo = await count();
// erase a part with Alt
await page.keyboard.down('Alt');
await page.mouse.move(wall[1].x, wall[1].y);
await page.mouse.down();
await page.mouse.up();
await page.keyboard.up('Alt');
await page.waitForTimeout(200);
const afterErase = await count();
// the view did not turn while painting
const viewKept = await page.evaluate(([p, q]) => {
  const r = window.breakpointViewer.project(p);
  return Math.hypot(r.x - q.x, r.y - q.y) < 1;
}, [[0, 4, 12], wall[0]]);
await page.getByRole('button', { name: /Als Halterung/ }).click();
await page.waitForTimeout(200);
const supportAdded = (await page.locator('.load.support').count()) === 1;
const draftCleared = (await count()) === 0;

// lasso around the whole model from above, as a load
await page.getByRole('button', { name: /Fläche/ }).first().click();
await page.locator('.sel-modes button', { hasText: 'Lasso' }).first().click();
const corners = await project([[-5, -5, 40], [65, -5, 40], [65, 25, 40], [-5, 25, 40]], [0.05, -0.05, 1]);
await page.waitForTimeout(300);
await page.evaluate(() => {
  const v = window.breakpointViewer;
  const orig = v.onLasso;
  v.onLasso = (tris, remove) => { window.__lasso = tris; orig(tris, remove); };
});
await page.mouse.move(corners[0].x, corners[0].y);
await page.mouse.down();
for (const c of [...corners.slice(1), corners[0]]) await page.mouse.move(c.x, c.y, { steps: 8 });
await page.mouse.up();
await page.waitForTimeout(300);
const lassoInfo = await page.evaluate(() => {
  const v = window.breakpointViewer, m = v.mesh, tris = window.__lasso ?? [];
  let down = 0, up = 0;
  for (const t of tris) {
    const P = [0, 1, 2].map((k) => [0, 1, 2].map((d) => m.positions[m.indices[t * 3 + k] * 3 + d]));
    const u = P[1].map((x, d) => x - P[0][d]), w = P[2].map((x, d) => x - P[0][d]);
    const nz = u[0] * w[1] - u[1] * w[0];
    if (nz < -1e-9) down++;
    if (nz > 1e-9) up++;
  }
  return { n: tris.length, down, up };
});
await page.screenshot({ path: `${out}/lasso.png` });
await page.keyboard.press('Enter');
await page.waitForTimeout(200);
await page.waitForTimeout(200);
const loadAdded = (await page.locator('.load-card').count()) === 1;

const checks = {
  brushSelects: afterStroke1 > 0,
  secondStroke: afterStroke2 > afterStroke1,
  undo: afterUndo === afterStroke1,
  redo: afterRedo === afterStroke2,
  erase: afterErase < afterStroke2 && afterErase > 0,
  viewKept,
  supportAdded,
  draftCleared,
  lassoSelects: lassoInfo.n > 0 && lassoInfo.up > 0,
  lassoOnlyVisible: lassoInfo.down === 0,
  loadAdded,
  noErrors: errors.length === 0,
};
console.log({ afterStroke1, afterStroke2, afterUndo, afterRedo, afterErase, lassoInfo, errors });
console.log(checks);
await browser.close();
process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
