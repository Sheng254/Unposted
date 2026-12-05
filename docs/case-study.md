# Unposted: case study

Unposted finds companies that are about to hire before they post the job. It reads public news, filings
and job boards, scores each company against your résumé, and drafts a short note to someone there.
[How it works](how-it-works.md) covers the pipeline. This is about what was measured and what turned out
to be wrong.

The bet is that news like a funding round or a new office shows up before the job post. That only helps
if the app catches the news and the news predicts hiring. The first is measured. The second isn't yet.

## Catching the news

The first version read headlines with hand-written rules, patterns like "X raises $40M Series B". Rules
are free, fast and easy to trace. Nobody had checked how much they missed.

So 600 random Google News headlines were labelled by hand. 400 were for practice while changing the
pipeline. The other 200 were labelled first and kept aside as the test.

| Test set: 200 headlines, 20 real signals | Caught | False alarms |
|---|---|---|
| Rules only | 10 | 0 |
| Rules, then the model | 17 | 8 |
| Rules, then the model, then two checks | 16 | 5 |

The rules never raised a false alarm, but they missed half the signals. The misses were ordinary
headlines: "Cognition AI valued at $48bn after $2bn Series E financing", or "Ketan Khatri joins Baseten as
head of compute supply operations". Every new phrasing needs a new pattern, and reporters don't run out of
phrasings.

There was supposed to be a model fallback for exactly this. It turned out the news source threw away any
headline the rules couldn't parse before ingest ever saw it, so the model only rechecked headlines the
rules had already caught. Of 373 news signals in the database, 5 had come from the model.

Once the model did see those headlines, it had a different problem. The prompt listed seven kinds of
signal and no way to say "none". So it called earnings calls growth and interviews leadership changes.

The fix:

1. Headlines the rules can't read go to the model if they mention money, a deal, an office, a hire or a
   senior title. About a quarter of headlines go.
2. The prompt allows "none" and lists what doesn't count: earnings, stock moves, interviews, partnerships,
   layoffs, being acquired.
3. Two checks in code: a new office has to name a known place, and a new leader needs a hiring verb.

On the test set the checks removed three false alarms and lost one real signal, because "Cameron County"
isn't in the place list. Overall the app went from catching half the news with no false alarms to catching
four in five, with one false alarm for every three catches.

The first live run found something the labels couldn't. Of 65 signals the model produced, 20 used a
description as the company name, like "Bengaluru startup" or just "startup", which piled six unrelated
headlines onto one company page. The model's company names now go through the same checks the rules use,
and names ending in words like "startup" are rejected. Of the other 45, 40 were right, all of which the
old pipeline would have dropped.

More examples and how to rerun the test: [accuracy.md](accuracy.md).

## Does the news predict hiring?

Not known yet. A study on 321 companies compares hiring at companies with each kind of news against
similar companies with none at the same time. It also runs a fake version with every news date moved back
three months. If the fake shows the same effect, the news isn't predicting anything: those companies were
hiring anyway.

The method was written down before any data came in ([protocol](../research/signal-lift-protocol.md)).
One thing to fix before trusting it: the study reads headlines with
the old rules, so it sees about half the news.

## Bugs only the output showed

Two bugs passed every unit test.

A fit summary for Wise mentioned "Wise's Singapore HQ". The news said Wise was growing its Singapore
office. The model had filled a gap with something plausible. The prompt now tells it to read each signal
literally.

A draft for Agoda pitched an operations manager for a "Head of Security Engineering, Operations" role. The
model had several signals with equal weight and picked the one with a word from the résumé. Now the newest
signal is the subject of the note, and the résumé point it leads with has to fit that signal and the
candidate's field.

## Choices

**Row-level security.** Users are kept apart by Postgres policies, not only by filters in code, so a buggy
query can't return someone else's rows. A test logs in as one user and tries to read and edit another's
data. Every attempt has to fail.

**PGlite.** Postgres runs inside the Node process, so `npm run dev` is the whole setup. The cost is one
process per data folder, so it runs on a single server.

**No sample data.** An early demo account full of sample companies made the app look finished and hid
whether the real pipeline worked. It was removed, and a lint rule now fails the build if sample data shows
up in app code.

**The model never sends email.** It writes a draft. You choose to save it to your Drafts, send it, or copy
it.

**A cap per company, not just per user.** On a shared server, ten candidates could all write to the same
company in the same week, and each of them would look like part of a crowd. Once three people are writing
to a company, it's paused for everyone else. Postgres counts them with a function that returns only a
number, so the cap works without anyone seeing who else wrote.

## Still open

- Finish the hiring study, then rerun it with the model reading headlines.
- Each ingest sends at most 100 headlines to the model (4 batches of 25), to stay inside Groq's free tier.
  The rest are dropped.

The rest of the open work is in [CONTRIBUTING](../CONTRIBUTING.md#where-help-is-most-useful).
