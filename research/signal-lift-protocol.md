# Signal lift study: protocol

In short: does a company post more jobs after news like a funding round than similar companies without
news? The main result is a ratio. 1.5 means 50% more new postings in the next 60 days. 1.0 means no
difference.

Written on 2026-12-04, before any data was collected. The analysis code must follow this file. Any
change gets listed at the end, with the reason.

## Question

When a company has a given kind of public news (funding, expansion, leadership hire, acquisition, launch),
does it post more new roles in the following weeks than comparable companies with no news at that time?

This tests the claim behind every top move in Unposted. It does not test whether outreach gets replies.
That needs real users (see "What this cannot show").

## Why not wait for the app's own snapshots

The app's database has one day of job-board snapshots and 32 companies with known boards. Waiting would take
months. The Internet Archive and Common Crawl indexes were both down or timing out on 2026-12-04, so
old copies of job boards were not available either.

## Data

**Companies.** Every Greenhouse, Lever and Ashby board linked from a top-level comment in the Hacker
News "Who is hiring?" threads from January 2024 to December 2025, plus the boards already in the
app's database. Those threads come before the study period, so being picked for the study is not itself a
hiring event inside the period. The sample leans toward tech startups, and the results only speak for
that kind of company.

**Postings (the outcome).** Each board's public API, fetched once. Each open posting's first publish
date: Greenhouse `first_published`, Lever `createdAt`, Ashby `publishedAt`. Postings without that date
are dropped. Greenhouse `updated_at` is never used as a publish date.

**News (the signals).** Google News RSS, one query per company: `"<name>" after:2026-02-01
before:2026-11-01`, English, US edition. Each headline is classified by the same rules the app uses
(`extractSignal`, `extractExpansion`). A headline counts only if the company named by the rules matches the
study company (`companyKey`). This drops articles that only mention the company. Two extra study-only
labels:
- `layoff`: the headline starts with the company name and reports layoffs or staff cuts.
- `mention`: any headline containing the company name as a word. This is the "just being in the news"
  baseline.

Headlines of the same kind for the same company within 14 days are one occurrence, dated at the first.

## Survivorship

Job boards only show postings that are still open. Roles posted in March and filled since are gone.
So older months look quieter for every company. Every comparison is made inside the same half-month,
so that loss applies to both groups equally. Absolute hiring rates are therefore understated. Ratios
between groups are the result.

If companies with news fill their roles faster than others, their old postings disappear faster, and
lift is understated. If they fill them slower, it is overstated. This can't be checked without old board
copies. It is the main open threat to validity.

## Units

**Treated anchor.** A signal occurrence on date t, with t between 2026-03-01 and the last date whose
window has fully passed (fetch date minus W days).

**Control anchor.** The 1st and 15th of each month for every company, over the same range, when the
company had no classified signal of any kind (including layoffs) from t minus 60 days to t plus W days.
Mentions don't exclude a control anchor.

**Outcome.** y = the number of postings with a first publish date in (t, t+W].

Windows: W = 60 days (primary) and W = 90 days (secondary).

## Strata

Each anchor goes in one stratum: half-month of t × prior activity. Prior activity is the number of
postings first published in the 90 days up to t, banded as 0, 1 to 2, 3 to 9, and 10 or more. This
compares a funded company with others that were posting at the same rate in the same half-month.

## Estimates

**Primary.** Mantel-Haenszel rate ratio of new postings, W = 60:
`RR = Σ_s (y1_s · n0_s / N_s) / Σ_s (y0_s · n1_s / N_s)`
- y1_s and y0_s: total new postings across treated and control anchors in stratum s.
- n1_s and n0_s: anchor counts. N_s = n1_s + n0_s.
- Strata without both groups are dropped.

**Secondary:**
- The same rate ratio with W = 90.
- The Mantel-Haenszel risk ratio of "at least one new posting", W = 60.
- **Expansion with a named country:** the same rate ratio, counting only postings in that country.
  Controls are other companies' quiet anchors, scored on postings in the same country, in the same
  stratum. A placebo is run for this too, to catch companies that were already hiring there.

**Same-companies check.** The primary estimate again, using only anchors from companies that had this
kind of signal at some point. Their quiet dates become the controls. This compares like with like
when news-making companies differ from the rest.

**Placebo.** Every treated anchor moved back 90 days and compared with control anchors in the
placebo's own strata. "Incremental lift" = RR / placebo RR. If the placebo shows the same lift, the
news isn't adding anything beyond the type of company.

**Ambiguous names.** The primary estimate again, leaving out companies whose name query returned 90 or
more headlines. Generic names ("Titan", "Pear") pull in unrelated news.

**Uncertainty.** 95% intervals from a company-level cluster bootstrap: 2,000 resamples, fixed seed
20261204, percentile intervals.

## Decision rules (fixed now)

For each signal kind, on the primary estimate:

| Result | Meaning | What the app does |
|---|---|---|
| Fewer than 30 treated anchors | Not enough data | Keep the default weight. Do not show a measured rate. |
| Lower 95% bound above 1.0, point at least 1.2, and incremental lift above 1.0 | Supported | Use the measured ratio as the weight. Show "companies with this news posted N times more roles". |
| Point below 1.1 with at least 30 anchors | Not supported | Halve the weight. Never show it as a reason on its own. |
| Anything else | Unclear | Keep the default weight. Label the reason "not yet measured". |

## Validity checks

The method is flagged as unreliable, and no weights change, if any of these fail:
1. **Layoffs:** with at least 30 anchors, the rate ratio's lower bound must not exceed 1.0.
2. **Placebo:** with at least 30 anchors, the placebo rate ratio for all classified signals pooled
   must have a 95% interval that includes 1.0, or be below the treated estimate.

## What this cannot show

- Whether outreach to these companies gets replies or interviews.
- Whether a posted role suits a given candidate.
- Anything about companies that don't use Greenhouse, Lever or Ashby. That includes most non-tech
  employers.

## Changes before data collection

Both were made before any data was collected:
1. A company's quiet dates never share a half-month with its own news, so a true within-company
   comparison isn't possible with these strata. The expansion-country test now uses other companies'
   quiet dates, plus a placebo. The "within-company check" is now the same-companies check above.
2. Added the ambiguous-name sensitivity check.
