// Step-by-step guide end to end (Essential): node e2e/guide.mjs [url] [screenshotDir]
// Example bracket answered only through the guide: PLA, not printed, wall screwed (with an undo), 5 kg on the arm
// top picked from the everyday chips plus typed, review, run, result card, follow-up action, pause and resume.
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
await page.getByText('Beispiel laden').click();
const card = page.locator('.guide-card');
const title = () => card.locator('h3').innerText();
const choose = async (name) => { await card.getByRole('button', { name }).first().click(); await page.waitForTimeout(250); };
const primary = () => card.locator('.guide-foot .primary');
const clickAt = async (p, view) => {
  const xy = await page.evaluate(([p, view]) => {
    const v = window.breakpointViewer;
    v.viewFrom(view);
    return v.project(p);
  }, [p, view]);
  await page.waitForTimeout(300);
  await page.mouse.click(xy.x, xy.y);
  await page.waitForTimeout(250);
};
const res = {};
await card.waitFor();
res.start = await title();
// docked, the model stays visible: no backdrop over the 3D view
res.docked = await page.evaluate(() => {
  const g = document.querySelector('.guide').getBoundingClientRect();
  const s = document.querySelector('.stage').getBoundingClientRect();
  return g.width < s.width * 0.5;
});
await page.screenshot({ path: `${out}/guide-start.png` });
// a click into the model during a question must not set anything
await clickAt([0, 10, 20], [-1, -0.4, 0.3]);
await primary().click(); await page.waitForTimeout(250);
res.material = await title();
res.steps = await card.locator('.guide-steps li').count();
res.dunnoOffered = await card.getByRole('button', { name: /Weiß ich nicht/ }).count() === 1;
await page.screenshot({ path: `${out}/guide-material.png` });
await choose(/^PLA/);
res.printed = await title();
await choose(/^Nein/);
res.supType = await title();
await choose(/Angeschraubt/);
res.supPick = await title();
res.pickTag = await card.locator('.guide-tag').count() === 1;
res.noNextBeforeClick = await primary().count() === 0;
// view help
await card.getByText('Ich sehe die Stelle nicht').click();
await card.getByRole('button', { name: 'Vorne' }).click();
await page.waitForTimeout(200);
// wrong click first (arm top), undo, then the wall
await clickAt([55, 10, 40], [0.6, -1, 0.7]);
res.confirm = await title();
await card.getByRole('button', { name: 'Rückgängig' }).click(); await page.waitForTimeout(250);
res.afterUndo = await title();
await clickAt([0, 10, 20], [-1, -0.4, 0.3]); // wall
await page.screenshot({ path: `${out}/guide-support.png` });
res.nextLabel = await primary().innerText();
await primary().click(); await page.waitForTimeout(250);
res.loadType = await title();
await choose(/Auf einer Fläche/);
await clickAt([55, 10, 40], [0.6, -1, 0.7]); // arm top
res.loadValue = await title();
res.marked = await card.locator('.guide-ok').count() === 1;
await card.getByRole('button', { name: /Getränkekiste/ }).click(); await page.waitForTimeout(150);
res.chipKg = await card.getByLabel('Betrag').inputValue();
await card.getByLabel('Betrag').fill('5');
res.normalDefault = await card.getByRole('button', { name: /Drückt auf die Fläche/ }).evaluate((b) => b.classList.contains('on'));
await page.screenshot({ path: `${out}/guide-load.png` });
await primary().click(); await page.waitForTimeout(250);
res.more = await title();
await choose(/^Nein/);
res.review = await title();
res.summary = await card.locator('.guide-summary li').allInnerTexts();
// the click during the first question set nothing: exactly one support (the wall)
res.noStraySupport = res.summary[1].includes('1 × angeschraubt');
await page.screenshot({ path: `${out}/guide-review.png` });
// jump back to step 1 through the step list and return
await card.locator('.guide-steps button', { hasText: 'Material' }).click(); await page.waitForTimeout(200);
res.jumped = await title();
await primary().click(); await page.waitForTimeout(200); // keep material
res.afterJump = await title();
await choose(/^Nein/); // not printed
res.supHave = await title();
await choose(/So lassen/);
res.loadHave = await title();
await choose(/So lassen/);
res.review2 = await title();
res.runLabel = await primary().innerText();
await primary().click();
await card.locator('.guide-verdict').waitFor({ timeout: 300000 });
await page.waitForTimeout(800);
res.verdict = await title();
res.actions = await card.locator('.guide-choice strong').allInnerTexts();
await page.screenshot({ path: `${out}/guide-result.png` });
// follow-up: another material leads back into the editor at step 1
await card.locator('.guide-choice').filter({ hasText: /Material/ }).first().click(); await page.waitForTimeout(400);
res.followUp = await title();
// pause and resume keep the place
await card.getByRole('button', { name: /Pausieren/ }).click(); await page.waitForTimeout(200);
res.paused = await page.locator('.guide-card').count() === 0;
await page.locator('.guide-resume').click(); await page.waitForTimeout(200);
res.resumed = await title();
res.noErrors = errors.length === 0;
console.log(res, errors);
await browser.close();
