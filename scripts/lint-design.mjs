#!/usr/bin/env node
// Design-system lint: bans off-token styling and AI-template tropes in UI code.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOTS = ['src/app', 'src/components'];
const UI_PRIMITIVES = 'src/components/ui/';

const RULES = [
  { id: 'raw-palette', re: /\b(?:bg|text|border|ring|from|to|via|fill|stroke|outline|divide|shadow|decoration|placeholder)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|white|black)(?:-\d{2,3})?\b/, msg: 'Use semantic tokens (bg-surface, text-fg-muted, ...) instead of raw palette colours.' },
  { id: 'arbitrary-font-size', re: /\btext-\[\d+(?:\.\d+)?(?:px|rem|em)\]/, msg: 'Use the type scale (text-xs … text-3xl).' },
  { id: 'arbitrary-color', re: /\b(?:bg|text|border)-\[(?:#|rgb|hsl|oklch)/, msg: 'Arbitrary colours are not allowed; add a token.' },
  { id: 'gradient', re: /\bbg-(?:gradient|linear|radial|conic)-|\bbg-clip-text\b/, msg: 'No gradients.' },
  { id: 'glow-glass', re: /\b(?:glow|glass)-[a-z]+|\bbackdrop-blur(?:-[a-z0-9]+)?\b/, msg: 'No glow or glass effects.' },
  { id: 'font-mono', re: /\bfont-mono\b/, msg: 'Monospace is reserved for <Kbd> / <code> primitives.', allowIn: [UI_PRIMITIVES] },
  { id: 'emoji', re: /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F000}-\u{1F2FF}]/u, msg: 'No emoji in the UI.' },
  { id: 'em-dash', re: /—/, msg: 'No em dashes in UI copy. Use a comma or a full stop.' },
  { id: 'jargon', re: /\b(?:engine|intelligence|autonomous|AI-powered|supercharge|unleash|revolutioni[sz]e|cutting-edge|game-?changer|synergy)\b/i, msg: 'Plain language only.' },
];

const files = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(tsx?|css)$/.test(name) && !name.endsWith('.test.ts')) files.push(p);
  }
};
ROOTS.forEach(walk);

let failures = 0;
for (const file of files) {
  const rel = relative(process.cwd(), file);
  const lines = readFileSync(file, 'utf8').split('\n');
  lines.forEach((line, i) => {
    if (line.trim().startsWith('//') || line.trim().startsWith('*')) return;
    for (const rule of RULES) {
      if (rule.allowIn?.some((p) => rel.startsWith(p))) continue;
      if (rel.endsWith('globals.css') && rule.id !== 'emoji') continue;
      if (rule.re.test(line)) {
        failures++;
        console.error(`${rel}:${i + 1}  [${rule.id}] ${rule.msg}\n    ${line.trim().slice(0, 140)}`);
      }
    }
  });
}

if (failures) {
  console.error(`\nlint:design — ${failures} problem(s) in ${files.length} files.`);
  process.exit(1);
}
console.log(`lint:design — ${files.length} files clean.`);
