# How Unposted works

## The pipeline

1. **Your profile.** You upload or paste a résumé. An AI model turns it into a profile you can edit. Then
   you pick roles, places, industries, remote or not, and the countries you can legally work in.
2. **Signals.** The app pulls from Hacker News (including the monthly "Who is hiring"
   thread), Google News for your countries and industries, startup RSS feeds, SEC Form D filings, GitHub,
   and the public Greenhouse, Lever and Ashby job boards. Rules read the headlines they recognise. A
   headline they can't read goes to the model if it mentions money, a deal, an office, a hire or a senior
   title. Everything else is dropped. On a server this runs every three hours. On your own machine it runs
   when you press Refresh or run `npm run ingest`.
3. **Scores.** Each company gets a score from parts you can see: role, industry, location, how fresh the
   news is, and how many roles are open. Each part shows up as a reason on the company page. Companies you
   can't work for, like ones in the wrong country, are left out rather than ranked low.
4. **Notes.** The app drafts a note that ties the company's news to something you've done. You edit it, it
   checks for stock phrases and spam triggers, and you save it to your Drafts (Gmail, Outlook or any IMAP
   mailbox), send it, or copy it.

## Limits

- **Sending:** 10 emails a day by default, adjustable from 1 to 25 in Settings, and one email per person
  every 30 days (follow-ups in the same thread are allowed). These apply to emails sent through
  Unposted. Notes saved to your Drafts folder aren't counted.
- **AI:** 80 requests per user per day. Change it with `LLM_DAILY_CALL_LIMIT`.
- **Per company:** once three other people are writing to a company, you can't start a new note to it,
  and it drops out of your best moves on Today. Someone counts if they saved a note to their mailbox or
  sent one in the last 30 days, or started a draft in the last 7. Follow-ups don't count. On your own
  machine there's only you, so this never kicks in. Change the number with `COMPANY_OUTREACH_LIMIT`.
- **Refresh:** pressing Refresh pulls new signals at most once every 15 minutes.

## Where AI is used

Six places. Each is one request with one job, and code checks the answer before it's saved.

| Step | What the model does | What checks it |
|---|---|---|
| Résumé | Turns it into roles, skills and experience | You review and edit it |
| Headlines | Labels the ones the rules couldn't read (funding, new office, new leader...) or says there's nothing | The company and every person named must be in the headline. A new office needs a place, a new leader needs a verb like "joins" |
| Company details | Fills in a missing industry, stage, size or location from text already collected | A location is kept only if the text states it, and never replaces a better source |
| Fit summary | Two or three sentences on why a company fits you | Rewritten once if it invents your history or uses stock phrases, then the bad sentence is cut |
| Draft note | The first draft, tied to the news and your résumé | Rewritten once if it invents facts or sounds templated, then you edit it |
| Follow-up | A short nudge for a note with no reply | Checked for pressure, guilt and filler, then you edit it |

Everything else is ordinary code: fetching, scoring and ranking. The models are open models hosted on Groq
(`openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `qwen/qwen3.8-27b`), with Gemini as an optional backup. Every call is logged, each user has a daily
budget, and the app keeps working when the model is down.
