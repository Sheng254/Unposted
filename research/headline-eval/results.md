# Headline check: results

This file is written by `npm run eval:headlines`. It counts a headline as caught only when the app finds
the right company and the right kind of news. Layoffs count as no signal. Reading real news as the wrong kind
counts twice: as a miss and as a false alarm. For what these numbers mean, see
[docs/accuracy.md](../../docs/accuracy.md).

## Test set

These 200 headlines were labelled before any change to the app, and kept aside for scoring.

200 headlines, 20 of them real hiring signals. 56 went to the AI model.

| How headlines are read | Caught | Missed | False alarms | Precision | Recall |
|---|---|---|---|---|---|
| Rules only (the old way) | 10 | 10 | 0 | 100% | 50% |
| Rules, then AI | 17 | 3 | 8 | 68% | 85% |
| Rules, then AI, then code checks (today) | 16 | 4 | 5 | 76.2% | 80% |

### Missed

- Fluidstack Begins $4 Billion AI Data Center Project in Cameron County (expansion)
- Ex-Google chief scientist Jeff Dean targets $50B valuation for new AI startup Discovery Loop (funding)
- Alembic Pharmaceuticals Incorporates German Subsidiary Under SEBI Regulation 30 (expansion)
- Startups Modal, Baseten in Funding Talks to Help Businesses Run AI (funding)

### False alarms

- Alembic Pharma Secures USFDA Approval For $110M Market Otic Suspension (read as growth)
- Baseten's $13B bet on 100x inference demand, and open source as the antidote to centralised AI (read as funding)
- The Pentagon Is In Talks To Lend AI Startup Fluidstack $5 Billion (read as funding)
- Oxford dropout and two Fluidstack co-founders become billionaires after AI startup reaches $18B valuation (read as funding)
- Fluidstack Abandons $11B France AI Data Center Projects, Pivoting to US expansion (read as expansion)

## Practice set

These 400 headlines were used while improving the app, so it does a little better on them than it would on
new headlines.

400 headlines, 65 of them real hiring signals. 71 went to the AI model.

| How headlines are read | Caught | Missed | False alarms | Precision | Recall |
|---|---|---|---|---|---|
| Rules only (the old way) | 30 | 35 | 0 | 100% | 46.2% |
| Rules, then AI | 57 | 8 | 13 | 81.4% | 87.7% |
| Rules, then AI, then code checks (today) | 57 | 8 | 5 | 91.9% | 87.7% |

### Missed

- Maryland, Baltimore County announce Anduril Industries to invest $3.7B in Arsenal-2 (expansion)
- VoidZero is joining Cloudflare (growth)
- Welcoming TierZero to Cognition (growth)
- Beautiful.ai Launches Context-Aware AI Workflow and Secures $45M Investment from General Catalyst to Accelerate Global Growth (funding)
- CIBC Innovation Banking Provides Growth Capital to Gradient AI (funding)
- Alpaca Secures MAS In-Principle Approval to Launch Brokerage Services in Singapore (expansion)
- Pipeline: Guidelight Expands IOP Program; Blackbird Health Opens Pennsylvania Location (expansion)

### False alarms

- DeepL: Cologne's $2 Billion AI Translation Unicorn (read as funding)
- Google-Blackstone's TPU neocloud named Crux AI, hires Meta's data center engineering head Alan Duong (read as hiring, is leadership)
- Pentagon Negotiates $5B Fluidstack Loan for AI Power and Cooling Supply (read as funding)
- Fluidstack drops data center projects in France to focus on US - report (read as expansion)
- Teen AI prodigy Nathan Chen said to be joining US start-up Discovery Loop (read as leadership)
