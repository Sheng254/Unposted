// Records a short, captioned Unposted demo with smooth camera moves.
// The camera never snaps back: it eases from shot to shot (CSS transform on <body>, no scrolling),
// and while a caption is up it keeps a slow push-in so nothing freezes. Sign-up and onboarding run
// off camera. While the AI writes the draft, a 6x6 magenta marker is drawn in the top-left corner so
// the export can cut exactly that stretch. Fictional candidate; no email is sent.
import { chromium } from 'playwright';
import { readFileSync, mkdirSync, renameSync, readdirSync } from 'node:fs';
import path from 'node:path';

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const CAPTIONS = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const RESUME = readFileSync(process.argv[3], 'utf8');
const OUT = path.resolve(process.argv[4] || './out5');
const HERO = process.env.HERO || 'Wise';
/** UNCUT=1: a raw live run. No cut markers, so the export keeps every frame after the start flash. */
const UNCUT = process.env.UNCUT === '1';
const W = 1280;
const H = 800;
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();

// ---------------------------------------------------------------------------
// Off camera: create Rachel (Singapore only) and warm the hero company page.
// ---------------------------------------------------------------------------
const setup = await browser.newContext({ viewport: { width: W, height: H } });
const s = await setup.newPage();
await s.goto(`${BASE}/signup`);
await s.getByLabel('Email').fill(`rachel.demo.${Date.now()}@example.test`);
await s.getByLabel('Password').fill(`demo-${Math.random().toString(36).slice(2, 12)}`);
await s.getByRole('button', { name: 'Create account' }).click();
await s.waitForURL('**/onboarding', { waitUntil: 'commit', timeout: 30000 });
await s.getByRole('button', { name: 'Paste text instead' }).click();
await s.getByLabel('Resume text').fill(RESUME);
await s.getByRole('button', { name: 'Continue' }).click();
await s.waitForURL((u) => u.searchParams.get('step') === '2', { waitUntil: 'commit', timeout: 60000 });
for (const name of ['+ Logistics & Supply chain', '+ Food Manufacturing']) {
  const chip = s.getByRole('button', { name, exact: true });
  if (await chip.count()) await chip.first().click();
}
const remoteBox = s.getByLabel('Open to remote');
if (await remoteBox.isChecked()) await remoteBox.click();
await s.getByRole('button', { name: 'Find companies' }).click();
await s.waitForURL('**/today', { waitUntil: 'commit', timeout: 90000 });
await s.goto(`${BASE}/companies?q=${encodeURIComponent(HERO)}`, { waitUntil: 'networkidle' });
await s.getByText(HERO, { exact: true }).first().click();
await s.waitForURL('**/companies/**', { waitUntil: 'commit' });
await s.getByText('In short', { exact: true }).waitFor();
await s.waitForTimeout(5000); // let the AI summary finish and cache
const state = await setup.storageState();
await setup.close();
console.log('setup done');

// ---------------------------------------------------------------------------
// On camera
// ---------------------------------------------------------------------------
const context = await browser.newContext({ viewport: { width: W, height: H }, recordVideo: { dir: OUT, size: { width: W, height: H } }, colorScheme: 'light', storageState: state });
const page = await context.newPage();
await page.goto(`${BASE}/today`, { waitUntil: 'networkidle' });
const pause = (ms) => page.waitForTimeout(ms);
const readingMs = (text) => Math.max(2000, text.split(/\s+/).length * 220 + 800);

async function overlay() {
  await page.evaluate(() => {
    if (document.getElementById('__cap')) return;
    const cap = document.createElement('div');
    cap.id = '__cap';
    Object.assign(cap.style, {
      position: 'fixed', left: '50%', bottom: '30px', transform: 'translateX(-50%)', zIndex: 2147483647,
      background: 'rgba(17,19,24,0.92)', color: '#fff', font: '500 21px/1.4 -apple-system, "Helvetica Neue", Inter, sans-serif',
      padding: '14px 24px', borderRadius: '14px', maxWidth: '920px', textAlign: 'center', letterSpacing: '-0.01em',
      boxShadow: '0 12px 34px rgba(0,0,0,0.25)', opacity: '0', transition: 'opacity 260ms ease', pointerEvents: 'none',
    });
    document.documentElement.appendChild(cap);
    const cur = document.createElement('div');
    cur.id = '__cur';
    Object.assign(cur.style, {
      position: 'fixed', left: '1150px', top: '720px', width: '18px', height: '18px', marginLeft: '-9px', marginTop: '-9px',
      borderRadius: '50%', background: 'rgba(36,87,197,0.25)', border: '2px solid rgba(36,87,197,0.9)', zIndex: 2147483646,
      pointerEvents: 'none', opacity: '0', transition: 'left 700ms cubic-bezier(.45,0,.25,1), top 700ms cubic-bezier(.45,0,.25,1), opacity 250ms, transform 160ms',
    });
    document.documentElement.appendChild(cur);
    const mark = document.createElement('div');
    mark.id = '__mark';
    Object.assign(mark.style, { position: 'fixed', left: '0', top: '0', width: '6px', height: '6px', background: '#ff00ff', zIndex: 2147483647, display: 'none' });
    document.documentElement.appendChild(mark);
    document.body.style.transformOrigin = '0 0';
    document.body.style.willChange = 'transform';
  });
}
async function caption(key) {
  await overlay();
  await page.evaluate((t) => {
    const el = document.getElementById('__cap');
    el.style.opacity = '0';
    // Hiding keeps the old text while it fades, so no empty pill ever shows.
    if (t) setTimeout(() => { el.textContent = t; el.style.opacity = '1'; }, el.textContent ? 260 : 0);
  }, key ? CAPTIONS[key] : '');
}

/** Smoothly scroll so `loc` sits a little above the middle of the screen. No zoom. */
async function camera(loc, _k = 1, ms = 1100) {
  await overlay();
  const top = await loc.evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
  await page.evaluate(({ top, ms, H }) => {
    const el = document.scrollingElement;
    const max = el.scrollHeight - H;
    const to = Math.max(0, Math.min(max, top - H * 0.22));
    const from = el.scrollTop;
    if (Math.abs(to - from) < 4) return;
    const start = performance.now();
    const step = (now) => {
      const k = Math.min(1, (now - start) / ms);
      const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      el.scrollTop = from + (to - from) * e;
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }, { top, ms, H });
  await pause(ms + 80);
}

/** Hold for reading time. */
async function read(key, extra = 0) {
  await pause(Math.max(0, readingMs(CAPTIONS[key]) + extra));
}

/** Point and click where the element is on screen right now (camera stays put). */
async function click(loc, { cutFromHere = false } = {}) {
  const b = await loc.evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.x + Math.min(r.width / 2, 60), y: r.y + r.height / 2 }; });
  await page.evaluate(({ x, y }) => { const c = document.getElementById('__cur'); c.style.opacity = '1'; c.style.left = `${x}px`; c.style.top = `${y}px`; }, b);
  await pause(550);
  await page.evaluate(() => { const c = document.getElementById('__cur'); c.style.transform = 'scale(0.65)'; setTimeout(() => (c.style.transform = 'scale(1)'), 170); });
  await pause(220);
  // Start the cut in the same frame as the click, before any loading state can render.
  if (cutFromHere && !UNCUT) await page.evaluate(() => { const m = document.getElementById('__mark'); m.style.background = '#ff00ff'; m.style.display = 'block'; });
  await loc.click();
  await pause(200);
  await page.evaluate(() => { document.getElementById('__cur').style.opacity = '0'; });
}
/** Corner marker read by the export: cyan = start here, magenta = cut this stretch. */
const marker = (color) =>
  page.evaluate((c) => {
    if (c === '#ff00ff' && window.__uncut) return;
    const m = document.getElementById('__mark');
    m.style.display = c ? 'block' : 'none';
    if (c) m.style.background = c;
  }, color);

try {
  await overlay();
  if (UNCUT) await page.evaluate(() => { window.__uncut = true; });
  await marker('#00ffff');
  await pause(300);
  await marker(null);
  await pause(300);

  // 1. Today
  await caption('today');
  await camera(page.getByRole('heading', { name: 'Your 3 best moves today' }).locator('..'), 1, 1000);
  await read('today', -800);

  // 2. Into the company, without leaving the shot
  const view = page.getByRole('link', { name: `View ${HERO}` });
  await click((await view.count()) ? view.first() : page.getByText(HERO, { exact: true }).first(), { cutFromHere: true });
  await page.waitForURL('**/companies/**', { waitUntil: 'commit' });
  await page.getByRole('heading', { name: 'Why it fits' }).waitFor();
  await page.waitForLoadState('networkidle');
  await page.waitForFunction(() => !document.querySelector('.animate-pulse'), null, { timeout: 15000 }).catch(() => {});
  await pause(700);
  await marker(null);
  await overlay();
  await caption('why');
  await camera(page.getByRole('heading', { name: 'Why it fits' }).locator('..').locator('..'), 1, 1000);
  await read('why');

  await caption('angle');
  await camera(page.getByText('In short', { exact: true }).locator('..'), 1, 1000);
  await read('angle');

  await caption('nopost');
  const none = page.getByText(/None of their .* open roles? (is|are) in/).first();
  await camera((await none.count()) ? none : page.getByText('Open roles').first(), 1, 1000);
  await read('nopost');

  // 3. Draft: glide to the button, click, cut the wait
  await caption('');
  const draftBtn = page.getByRole('button', { name: 'Draft outreach' }).first();
  await camera(draftBtn, 1, 1000);
  await click(draftBtn, { cutFromHere: true });
  await page.waitForURL('**/outreach/**', { waitUntil: 'commit', timeout: 90000 });
  await page.locator('#draft-body').waitFor();
  await page.waitForLoadState('networkidle');
  await page.waitForFunction(() => !document.querySelector('.animate-pulse'), null, { timeout: 15000 }).catch(() => {});
  await pause(700);
  await marker(null);
  await overlay();
  await caption('draft');
  await camera(page.locator('#draft-body'), 1, 1000);
  await read('draft');

  // 4. Recipient, then the checks and delivery
  await caption('send');
  await camera(page.locator('#recipient-name').locator('..').locator('..'), 1, 1000);
  await click(page.locator('#recipient-name'));
  await page.locator('#recipient-name').pressSequentially('Daniel Ng', { delay: 30 });
  await click(page.locator('#recipient-email'));
  await page.locator('#recipient-email').pressSequentially('daniel@example.com', { delay: 20 });
  await page.locator('#recipient-email').blur();
  await pause(300);
  await camera(page.getByText('Before you send', { exact: true }).locator('..').locator('..'), 1, 1000);
  await pause(1600);

  // 5. Pull back for the end line
  await caption('end');
  await camera(page.locator('main').first(), 1, 1000);
  await pause(readingMs(CAPTIONS.end));
  console.log('done');
} catch (err) {
  console.log(`FAILED: ${err instanceof Error ? err.message : err}`);
  await page.screenshot({ path: path.join(OUT, 'failure.png') });
  process.exitCode = 1;
} finally {
  await context.close();
  await browser.close();
  const webm = readdirSync(OUT).filter((f) => f.endsWith('.webm') && f !== 'raw.webm');
  if (webm.length) renameSync(path.join(OUT, webm[0]), path.join(OUT, 'raw.webm'));
  console.log(`saved ${path.join(OUT, 'raw.webm')}`);
}
