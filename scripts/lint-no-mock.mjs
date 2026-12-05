#!/usr/bin/env node
// Zero-mock lint: the live app may not contain mock data, simulated results, or browser-stored business state.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const RULES = [
  { id: 'mock-word', re: /\b(?:mock|mocked|fake|faker|dummy|lorem ipsum|placeholder data|sample data|fixture)\b/i, msg: 'Mock/fake data is not allowed in src/.' },
  { id: 'simulated', re: /\bsimulat(?:e|ed|es|ing|ion)\b|['"`]sim-/i, msg: 'Simulated results are not allowed.' },
  { id: 'browser-state', re: /\b(?:localStorage|sessionStorage|indexedDB)\b|zustand/i, msg: 'Business state must live in Postgres, not the browser.' },
  { id: 'seed-catalog', re: /seed[-_ ]?catalog|DEFAULT_(?:COMPANIES|CONTACTS|COOLING)|baseline contacts/i, msg: 'No hardcoded catalogs.' },
  { id: 'hardcoded-email', re: /['"`][a-z0-9._%+-]+@(?!example\.(?:com|test)|unposted\.localhost\b)[a-z0-9.-]+\.[a-z]{2,}['"`]/i, msg: 'No hardcoded email addresses.' },
  { id: 'unverified-stat', re: /\b\d{2,3}%\+?\s+(?:reply|response|of jobs)|10,000\+ companies/i, msg: 'No unverifiable statistics.' },
];

const files = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(tsx?|mjs|css)$/.test(name) && !/\.test\.ts$/.test(name)) files.push(p);
  }
};
walk('src');

let failures = 0;
for (const file of files) {
  const rel = relative(process.cwd(), file);
  readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
    for (const rule of RULES) {
      if (rule.re.test(line)) {
        failures++;
        console.error(`${rel}:${i + 1}  [${rule.id}] ${rule.msg}\n    ${line.trim().slice(0, 140)}`);
      }
    }
  });
}

if (failures) {
  console.error(`\nlint:no-mock — ${failures} problem(s).`);
  process.exit(1);
}
console.log(`lint:no-mock — ${files.length} files clean.`);
