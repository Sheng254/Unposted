// Takes the README screenshots from a running app: one made-up candidate, real data, no email sent.
// Run it against a fresh copy of your database with local mode off, so it can sign up its own account.
// Use a new copy each run: drafts left by an earlier run count toward the per-company cap.
//   LOCAL_MODE=0 DATABASE_DIR=/tmp/unposted-copy npm run dev
//   node screenshots.mjs persona-resume.txt out/shots
// Then frame them: python3 frame-shots.py out/shots ../../docs/screenshots
import { chromium } from 'playwright';
import { readFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const RESUME = readFileSync(process.argv[2], 'utf8');
const OUT = path.resolve(process.argv[3] || './out/shots');
const HERO = process.env.HERO || 'Wise';
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 2, colorScheme: 'light' });
const page = await context.newPage();

// --- Helpers ---------------------------------------------------------------

/** The card that holds a heading. */
const card = (name, p = page) =>
  p
    .getByRole('heading', { name, exact: true })
    .first()
    .locator('xpath=ancestor::div[contains(@class,"rounded-lg") and contains(@class,"border")][1]');

/** Hide cards that would be cut off at the edge of a crop. */
async function hide(...locators) {
  for (const l of locators) if (await l.count()) await l.evaluate((el) => (el.style.visibility = 'hidden'));
}

/** Screenshot the area around one or more elements, with a margin of app background. */
async function shot(name, locators, { pad = 24, maxHeight = 1400, p = page } = {}) {
  await p.waitForLoadState('networkidle').catch(() => {});
  await p.mouse.move(1, 1);
  await p.waitForTimeout(400);
  const boxes = [];
  for (const l of locators) {
    await l.waitFor({ timeout: 60000 });
    await l.scrollIntoViewIfNeeded();
    const b = await l.boundingBox();
    const scroll = await p.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
    if (b) boxes.push({ x: b.x + scroll.x, y: b.y + scroll.y, r: b.x + scroll.x + b.width, b: b.y + scroll.y + b.height });
  }
  if (!boxes.length) throw new Error(`nothing to capture for ${name}`);
  const x = Math.max(0, Math.min(...boxes.map((b) => b.x)) - pad);
  const y = Math.max(0, Math.min(...boxes.map((b) => b.y)) - pad);
  const width = Math.max(...boxes.map((b) => b.r)) + pad - x;
  const height = Math.min(maxHeight, Math.max(...boxes.map((b) => b.b)) + pad - y);
  await p.evaluate(() => window.scrollTo(0, 0));
  await p.screenshot({ path: path.join(OUT, `${name}.png`), clip: { x, y, width, height }, fullPage: true, animations: 'disabled' });
  console.log('shot', name);
}

// --- 1. Sign up and upload the résumé ---------------------------------------

await page.goto(`${BASE}/signup`);
await page.getByLabel('Email').fill(`rachel.shots.${Date.now()}@example.test`);
await page.getByLabel('Password').fill(`shots-${Math.random().toString(36).slice(2, 12)}`);
await page.getByRole('button', { name: 'Create account' }).click();
await page.waitForURL('**/onboarding', { waitUntil: 'commit', timeout: 30000 });
await page.getByRole('button', { name: 'Paste text instead' }).click();
await page.getByLabel('Resume text').fill(RESUME);
await page.getByRole('button', { name: 'Continue' }).click();
await page.waitForURL((u) => u.searchParams.get('step') === '2', { waitUntil: 'commit', timeout: 60000 });
await page.getByRole('button', { name: 'Find companies' }).waitFor();
for (const name of ['+ Logistics & Supply chain', '+ Food Manufacturing']) {
  const chip = page.getByRole('button', { name, exact: true });
  if (await chip.count()) await chip.first().click();
}
const remoteBox = page.getByLabel('Open to remote');
if (await remoteBox.isChecked()) await remoteBox.click();
await shot('profile', [page.locator('main')], { pad: 0, maxHeight: 810 });
await page.getByRole('button', { name: 'Find companies' }).click();
await page.waitForURL('**/today', { waitUntil: 'commit', timeout: 90000 });

// --- 2. The news it watches (public Explore page, signed out) ---------------

const visitor = await browser.newContext({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 2, colorScheme: 'light' });
const vp = await visitor.newPage();
await vp.goto(`${BASE}/explore`, { waitUntil: 'networkidle' });
await shot('explore', [vp.locator('main')], { pad: 0, maxHeight: 640, p: vp });
await visitor.close();

// --- 3. Today, and why one company fits -------------------------------------

await page.goto(`${BASE}/today`, { waitUntil: 'networkidle' });
await shot('today', [page.getByRole('heading', { name: /best moves? today/ }).locator('..')]);

await page.goto(`${BASE}/companies?q=${encodeURIComponent(HERO)}`, { waitUntil: 'networkidle' });
await page.getByText(HERO, { exact: true }).first().click();
await page.waitForURL('**/companies/**', { waitUntil: 'commit' });
await page.getByText('In short', { exact: true }).waitFor();
await page.waitForFunction(() => !document.querySelector('[aria-busy="true"]'), null, { timeout: 60000 }).catch(() => {});
await page.waitForTimeout(3000);
await hide(card('Company facts'));
await shot('company', [page.getByRole('heading', { level: 1 }), card('Why it fits'), card('Who to contact')]);

// --- 4. The draft -----------------------------------------------------------

await page.getByRole('button', { name: 'Draft outreach' }).first().click();
await page.locator('#draft-body').waitFor({ timeout: 90000 });
await page.locator('#recipient-name').fill('Daniel Ng');
await page.locator('#recipient-email').fill('daniel@example.com');
const role = page.locator('#recipient-role');
if (await role.count()) await role.fill('Head of Operations');
await page.locator('#draft-subject').focus().catch(() => page.locator('body').click({ position: { x: 5, y: 5 } }));
await page.keyboard.press('Meta+s');
await page.getByText(/Saving/).waitFor({ state: 'detached', timeout: 15000 }).catch(() => {});
await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : null));
await page.waitForTimeout(800);
await hide(card('Status'));
await shot('draft', [card('Your note'), card('Before you send')]);

// --- Also in it -------------------------------------------------------------

// Two more drafts from Today's best moves, so the tracker isn't a single row.
const drafted = [];
for (let i = 0; i < 2; i++) {
  await page.goto(`${BASE}/today`, { waitUntil: 'networkidle' });
  const move = page.getByRole('heading', { name: /best moves? today/ }).locator('..').getByRole('listitem').first();
  if (!(await move.count())) break;
  drafted.push(await move.getByRole('heading', { level: 3 }).innerText());
  await move.getByRole('button', { name: 'Draft outreach' }).click();
  await page.locator('#draft-body').waitFor({ timeout: 90000 });
}
await page.goto(`${BASE}/outreach`, { waitUntil: 'networkidle' });
await shot('tracker', [page.getByRole('heading', { level: 1 }), ...(await page.locator('main a[href^="/outreach/"]').all())], { pad: 28 });

// Every signal links to its source.
const evidence = drafted[1] || drafted[0];
if (evidence) {
  await page.goto(`${BASE}/companies?q=${encodeURIComponent(evidence)}`, { waitUntil: 'networkidle' });
  await page.getByText(evidence, { exact: true }).first().click();
  await page.waitForURL('**/companies/**', { waitUntil: 'commit' });
  await card('Signals').waitFor();
  await shot('signals', [card('Signals')], { maxHeight: 900 });
}

await page.goto(`${BASE}/settings`, { waitUntil: 'networkidle' });
await shot('limits', [card('Sending')]);

await page.goto(`${BASE}/today`, { waitUntil: 'networkidle' });
await page.emulateMedia({ colorScheme: 'dark' });
await page.evaluate(() => localStorage.setItem('theme', 'dark'));
await page.reload({ waitUntil: 'networkidle' });
await shot('dark', [page.locator('main')], { pad: 0, maxHeight: 622 });

await browser.close();
