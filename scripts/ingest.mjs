// Pulls fresh signals and job boards through the running app, then recomputes every user's matches.
// Usage: npm run ingest   (the app must be running)
const base = (process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000').replace(/\/$/, '');
const secret = process.env.CRON_SECRET;

if (!secret) {
  console.error('CRON_SECRET is not set. Add it to .env.local and try again.');
  process.exit(1);
}

const url = `${base}/api/cron/ingest`;
console.log(`POST ${url} ...`);
try {
  const res = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${secret}` } });
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  console.log(`HTTP ${res.status}`);
  console.log(typeof body === 'string' ? body : JSON.stringify(body, null, 2));
  process.exit(res.ok ? 0 : 1);
} catch (err) {
  console.error(`Could not reach ${url}. Is the app running?`, err instanceof Error ? err.message : err);
  process.exit(1);
}
