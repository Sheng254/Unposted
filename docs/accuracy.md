# How accurate is it?

Two things have to be true for Unposted to help you. It has to spot the news, and the news has to mean the
company will hire. The first has been tested. The second is still being tested.

## Does it spot the news?

Mostly. 200 real Google News headlines about companies were marked by hand for which ones reported
hiring news: a funding round, a new office, a new leader, a burst of hiring, or buying another company. 20
of them did.

| | Caught | Missed | False alarms |
|---|---|---|---|
| The first version, rules only | 10 | 10 | 0 |
| Today, rules plus an AI model | 16 | 4 | 5 |

The rules alone never raised a false alarm, but they missed half the news. Now headlines the rules can't
read go to an AI model, and code checks its answers. It catches more, and in return about 1 in 4 of the
companies it flags is a false alarm. A false alarm costs you a few seconds to dismiss. A miss is a company
you never hear about.

What it still misses:

- "Fluidstack Begins $4 Billion AI Data Center Project in Cameron County": it didn't recognise the place.
- "Startups Modal, Baseten in Funding Talks to Help Businesses Run AI": talks, not a done deal, read as
  nothing.

What it gets wrong:

- "The Pentagon Is In Talks To Lend AI Startup Fluidstack $5 Billion": a loan, read as a funding round.
- "Fluidstack Abandons $11B France AI Data Center Projects": a pullback, read as an expansion.

Every miss and false alarm is in [research/headline-eval](../research/headline-eval/results.md). To run
the test yourself:

```bash
npm run eval:headlines
```

## Does the news mean they'll hire?

Not known yet, and the app doesn't claim it.

A study is running on 321 companies with public job boards. It checks whether companies that had news went
on to post more jobs than similar companies that didn't. The method was written down before any data came
in ([protocol](../research/signal-lift-protocol.md)), so the result can't be bent to fit. It's partly
collected. When it's done, the news types that don't predict hiring will count for less in
your scores.

## Where it's weaker

- It knows far more about tech startups than healthcare, logistics or government.
- It tells you what kind of person to contact, not who.
