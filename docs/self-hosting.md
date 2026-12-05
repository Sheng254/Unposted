# Running and hosting Unposted

## On your own machine

Under `npm run dev` there's no sign-up. The app opens straight into one local account, which never leaves
your computer. This only works for requests to `localhost`, so another device on your network still gets
the sign-in page. Set `LOCAL_MODE=0` in `.env.local` if you want a password anyway.

PGlite allows one process per data folder, so run one server at a time. To start over, stop the server and
delete `.data/`.

Signals refresh when you run `npm run ingest`, press Refresh in the app, or call `POST /api/cron/ingest`
with `Authorization: Bearer $CRON_SECRET`. Pages never fetch from outside sources while you're looking at
them.

## Optional settings

- `SEC_USER_AGENT` (a contact string SEC asks for) turns on SEC filings. `GITHUB_PAT` raises GitHub's
  rate limit from 60 to 5,000 requests an hour.
- `GEMINI_API_KEY` adds Gemini as a backup when Groq is down.
- Mailboxes: every user connects their own in Settings. The IMAP/SMTP option works with iCloud, Yahoo,
  Fastmail, Proton Mail Bridge and others, using an app password, and needs nothing from you. Gmail and
  Outlook need OAuth apps. `.env.example` lists the redirect URIs and scopes for each.

## Putting it online

The database is a folder on disk, so the app needs a host that keeps its disk between restarts: a small
VPS, or Fly.io or Railway with a volume attached. Point `DATABASE_DIR` at a folder on that disk, run
`npm run build` and `npm start`, and run a single instance, since PGlite allows only one process per
folder. Under `npm start` local mode is off, so visitors browse Explore and create an account to get
matches. Change `NEXT_PUBLIC_APP_URL`, `GOOGLE_REDIRECT_URI` and `MICROSOFT_REDIRECT_URI` from localhost to the
server's address, and register the new redirect URIs in your OAuth apps. Don't set `LOCAL_MODE=1` on a server other people can reach: it would let anyone in as one shared
account.

Serverless hosts such as Vercel and Netlify won't work as they are. They wipe the disk between requests, so
every account and match would disappear. `vercel.json` only holds the two refresh schedules; any scheduler
can do the same job by calling these with the `Authorization: Bearer $CRON_SECRET` header:

- `POST /api/cron/ingest` every three hours, for signals, job boards and new scores
- `POST /api/cron/replies` every two hours, to pick up replies in connected mailboxes
