// Step-by-step guide end to end (Essential): node e2e/guide.mjs [url] [screenshotDir]
// Example bracket answered only through the guide: welcome in the middle, PLA (selected, then confirmed), not
// printed, wall screwed (with an undo), no second mounting, 5 kg on the arm top, review, a cancelled run reported,
// run, result card, follow-up action, pause and resume.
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
await page.goto(new URL('?app=check', url).href);
await page.getByText('Beispiel laden').click();
const card = page.locator('.guide-card');
const title = () => card.locator('h3').innerText();
const primary = () => card.locator('.guide-foot .primary');
const pickOpt = async (name) => { await card.locator('.guide-choices .guide-choice').filter({ hasText: name }).first().click(); await page.waitForTimeout(150); };
const confirm = async () => { await primary().click(); await page.waitForTimeout(300); };
const answer = async (name) => { await pickOpt(name); await confirm(); };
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
const centre = async () => page.evaluate(() => {
  const g = document.querySelector('.guide-card').getBoundingClientRect();
  const s = document.querySelector('.stage').getBoundingClientRect();
  return { cx: (g.left + g.width / 2 - s.left) / s.width, w: g.width };
});
res.welcomeCentred = Math.abs((await centre()).cx - 0.5) < 0.05;
res.welcomeShort = (await card.innerText()).length < 160;
res.yesLeftOfNo = await page.evaluate(() => {
  const [a, b] = [...document.querySelectorAll('.guide-welcome .guide-choice')].map((x) => x.getBoundingClientRect().left);
  return a < b;
});
await page.screenshot({ path: `${out}/guide-start.png` });
// a click into the model during a question must not set anything
await clickAt([0, 10, 20], [-1, -0.4, 0.3]);
await card.getByRole('button', { name: 'Ja, führ mich' }).click();
await page.waitForTimeout(600);
const docked = await centre();
res.docked = docked.cx > 0.6 && docked.w >= 470;
res.material = await title();
// clicking an answer only selects it
await pickOpt('PETG');
res.selectOnly = (await title()) === res.material;
await pickOpt(/^PLA/);
await page.screenshot({ path: `${out}/guide-material.png` });
await confirm();
res.printed = await title();
res.yesNoOrder = await page.evaluate(() => {
  const bs = [...document.querySelectorAll('.guide-choices.yesno .guide-choice')];
  const x = (s) => bs.find((b) => b.innerText.startsWith(s)).getBoundingClientRect().left;
  return x('Ja') < x('Nein');
});
res.instantNoNext = await primary().count() === 0;
await pickOpt(/^Nein/);
res.supType = await title();
await pickOpt('Angeschraubt');
res.supPick = await title();
res.pickTag = await card.locator('.guide-tag').count() === 1;
res.noNextBeforeClick = await primary().count() === 0;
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
await confirm();
res.moreSups = await title();
await pickOpt(/^Nein/);
res.loadType = await title();
res.circleOffered = await card.locator('.guide-choice').filter({ hasText: 'runden Stelle' }).count() === 1;
await pickOpt('Auf einer Fläche');
await clickAt([55, 10, 40], [0.6, -1, 0.7]); // arm top
res.loadValue = await title();
res.marked = await card.locator('.guide-ok').count() === 1;
await card.getByRole('button', { name: /Getränkekiste/ }).click(); await page.waitForTimeout(150);
res.chipKg = await card.getByLabel('Betrag').inputValue();
await card.getByLabel('Betrag').fill('5');
res.normalDefault = await card.getByRole('button', { name: /Drückt auf die Fläche/ }).evaluate((b) => b.classList.contains('on'));
await page.screenshot({ path: `${out}/guide-load.png` });
await confirm();
res.more = await title();
await pickOpt(/^Nein/);
res.review = await title();
res.summary = await card.locator('.guide-summary li').allInnerTexts();
res.noStraySupport = res.summary[1].includes('1 × angeschraubt');
// jump back to step 1 through the step list and return
await card.locator('.guide-steps button', { hasText: 'Material' }).click(); await page.waitForTimeout(200);
res.jumped = await title();
res.presetMaterial = !(await primary().isDisabled());
await confirm(); // keep PLA
await pickOpt(/^Nein/); // not printed
res.supHave = await title();
await answer('So lassen');
res.loadHave = await title();
await answer('So lassen');
res.review2 = await title();
await page.screenshot({ path: `${out}/guide-review.png` });
// a cancelled run is reported in the review
await primary().click();
await page.locator('.rm-foot button').click({ timeout: 10000 }).catch(() => {});
res.cancelAsks = await page.locator('.dialog.confirm').count() === 1;
await page.locator('[data-confirm-yes]').click({ timeout: 3000 }).catch(() => {});
await page.waitForTimeout(500);
res.cancelReported = (await card.locator('.guide-failed').count()) === 1 ? await card.locator('.guide-failed').innerText() : 'none (run too fast?)';
res.runLabel = await primary().innerText();
await primary().click();
await card.locator('.guide-verdict').waitFor({ timeout: 300000 });
await page.waitForTimeout(800);
res.verdict = await title();
res.actions = await card.locator('.guide-choice strong').allInnerTexts();
await page.screenshot({ path: `${out}/guide-result.png` });
// follow-up: another material leads back into the editor at step 1
await answer('Anderes Material vergleichen');
res.followUp = await title();
// pause and resume keep the place
await card.getByRole('button', { name: /Pausieren/ }).click(); await page.waitForTimeout(200);
res.paused = await page.locator('.guide-card').count() === 0;
await page.locator('.guide-resume').click(); await page.waitForTimeout(200);
res.resumed = await title();
res.noErrors = errors.length === 0;
console.log(res, errors);
await browser.close();
