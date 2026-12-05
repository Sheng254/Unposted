# Working on Unposted

## Where help is most useful

The hiring study is only partly collected. Running `npm run study:lift` picks up where it stopped, and the
result decides how much each kind of news counts in the score.

Any change to the rules in
`src/lib/signals/extract.ts` or the prompt in `src/server/signals/llm-extract.ts` should be scored with
`npm run eval:headlines` before and after ([accuracy](docs/accuracy.md)). More labelled headlines, especially
outside tech, would make that number more trustworthy.

The app says what kind of person to write to, but not who. Finding a name from public sources (team pages,
press releases, conference talks) without scraping LinkedIn is the biggest missing piece.

Most news sources lean toward startups. Sources for healthcare, logistics, education or government hiring
would make it useful to a lot more people.

Gmail and Outlook sign-in and the IMAP path have never been tried against a real account. If you try one,
open an issue with what broke.

## Before you push

Run:

```bash
npm run verify
```

It runs types, all three linters, every test and a production build. If it fails, the change isn't done.

## Data

**No made-up data in `src/`.** Every company, signal, match and draft the app shows must come from a real
source with a link back to it. When a source is missing, show an empty state that says so. Don't fill the
gap with sample rows. `npm run lint:no-mock` checks for this.

**Business state lives in Postgres**, not in `localStorage` or a client store. The browser holds UI state
only.

**Never send real email** from tests, demos or scripts. Use `example.com` or `example.test` addresses and
don't connect a real mailbox while testing.

## Database

- Schema changes go in a new numbered file in `db/migrations` (`0007_something.sql`). Never edit a
  migration that has already run: the app records applied files in `_migrations` and won't run them again.
- Every new table gets row-level security in the same migration, and a case in `src/server/db/rls.db.test.ts`.
- User data is read and written inside `withUser()`, so Postgres enforces the policies. `withAdmin()` skips
  them. Use it only for ingest, matching, auth, mail tokens and the AI log, and only after `requireUser()` or
  a checked cron secret. The one exception is the public Explore pages, which read shared tables (companies,
  signals, events, jobs) and never anything that belongs to a user.
- Every server action validates its input with zod and calls `requireUser()`.

## AI

- All model calls go through `src/server/llm/client.ts`. It sets the deadline, retries, logs the call and
  enforces the daily budget. Don't call a provider directly.
- Ask for JSON and validate it with a zod schema. Plan for the model being wrong: the code should still
  work when the answer is missing or malformed.
- Prefer rules. If a regex or a lookup can answer the question, use that and keep the AI as the fallback.
- The AI must never state a fact about the user that isn't in their résumé, or claim a link between the
  user and a company that the data doesn't show. Each prompt lives next to the code that uses it (for
  example `src/server/llm/prompts/pitch.ts`, `src/server/signals/llm-extract.ts`). Change one, change its test.

## Writing (UI copy, drafts, docs)

Write the way a helpful person would talk. Short sentences, second person, plain words.

- No em dashes in the UI. Use a comma or a full stop.
- No buzzwords: "AI-powered", "engine", "intelligence", "supercharge", "unlock", "seamless". The design lint
  catches the worst of these.
- Every error says what happened and what to do next.
- Don't claim what the data can't show. If a number isn't measured, don't print it.

## Design

The UI only uses the tokens in `src/app/globals.css`: colours, type sizes, radius. No raw palette classes
(`zinc-500`), no `text-[13px]`, no gradients, glows or glass effects, no emoji. Light mode comes first, and
dark mode has to work too. Every page needs a loading state, an empty state and an error state.
`npm run lint:design` checks the mechanical parts.

## Tests

- Pure logic goes in `src/lib` with a `*.test.ts` next to it.
- Anything that needs the database is a `*.db.test.ts`. It gets a fresh in-memory database, so it never
  touches `.data/`.
- Tests that hit real outside services are `*.live.test.ts`. They only run with `LIVE=1`.
- When you fix a bug, add the case that caught it.

## Research

The hiring study in `research/` follows a protocol that was written before the data existed. If you
change how it's measured after seeing results, list the change and the reason under "Deviations" in the
protocol. Otherwise the numbers mean nothing.

## Commits

Small commits, one change each. Start the message with the area (`fix:`, `research:`, `signals:`) and say
why, not only what. Don't commit `.env.local`, anything in `.data/`, or build output.

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Start the app in development mode |
| `npm run verify` | Everything CI should run: types, lint, tests, production build |
| `npm test` | Unit and database tests (Vitest, with an in-memory database) |
| `npm run lint` | ESLint, plus the two house rules below |
| `npm run lint:design` | Blocks raw colours, odd font sizes, gradients, emoji, em dashes and buzzwords in the UI |
| `npm run lint:no-mock` | Blocks made-up data, hardcoded contacts and business state kept in the browser |
| `npm run db:test-rls` | Proves one user can't read or change another user's data |
| `npm run ingest` | Pull live signals and job boards now and rescore every user (app must be running) |
| `npm run study:lift` | Run or resume the signal lift study |
| `npm run eval:headlines` | Score headline reading against the hand-labelled set |

Tests that call real outside services are skipped unless you set `LIVE=1`.

## Where things are

```
src/app            pages and API routes (Next.js App Router)
src/components     UI, built only from the tokens in src/app/globals.css
src/lib            pure functions: scoring, headline parsing, matching, text checks
src/server         everything that touches the database, the network or the AI
  signals/         news sources and ingest
  jobs/            Greenhouse, Lever and Ashby boards
  matching/        scores and fit summaries
  mail/            Gmail, Microsoft Graph, IMAP/SMTP
  research/        data collection for the lift study
db/migrations      SQL, run in order on startup
scripts            ingest trigger, the two house linters, the study runner, demo recording
docs               how it works, accuracy, case study, demo video
research           headline labels and the hiring study's protocol
```
