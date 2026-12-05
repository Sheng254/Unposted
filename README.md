# Unposted

Find companies that are about to hire, before they post the job.

By the time a job is on a board, everyone can see it. The hiring manager has been planning it for weeks,
and people who know someone at the company are already ahead. Depending on the study, 30% to 60% of
people got their current job through someone they know
([NY Fed](https://www.newyorkfed.org/medialibrary/media/research/staff_reports/sr568.html),
[review](https://arxiv.org/pdf/2004.09293)). If you don't have that contact, the next best thing is to
write before the post goes up.

When Wise announced a bigger Singapore office, it had no Singapore jobs listed yet. If you've set up an
office in Singapore before, that's when to write to them. Unposted finds moments like that and drafts the
note.

<p align="center">
  <img src="docs/demo/unposted-demo.webp" alt="Unposted, from today's matches to a drafted note">
  <br>
  <sub>40 seconds, one take, real data. The candidate is made up. (<a href="docs/demo/unposted-demo.mp4">MP4</a>)</sub>
</p>

## How you use it

**1. Upload your résumé.** AI reads it into a profile. You fix anything it got wrong, then pick the roles,
places and industries you want and where you can legally work.

<img src="docs/screenshots/profile.png" width="520" alt="Onboarding: roles, kinds of work, industries and places, filled in from the résumé">

**2. Unposted watches the news.** It reads news, SEC filings and public job boards for funding rounds, new
offices, new leaders and bursts of openings. On a server that's every three hours. On your own machine it's
when you press Refresh. Every item links to its source.

<img src="docs/screenshots/explore.png" alt="A feed of companies with fresh funding, hiring and launch news">

**3. You get a list.** Your best moves for the day, ranked against your profile. Open one to see why it's
there.

<img src="docs/screenshots/today.png" alt="Today's three best moves, each with a fit score and the reason">

<img src="docs/screenshots/company.png" alt="Wise: a new Singapore office, why it fits, and who to contact">

**4. AI drafts the note.** It links the company's news to something you've done. You edit it, the checks
on the right catch stock phrases and spam triggers, then you save it to your Drafts, send it, or copy it.

<img src="docs/screenshots/draft.png" alt="A drafted note to Wise with every pre-send check passing">

## Also in it

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/tracker.png" alt="Outreach tracker"><br><b>A tracker</b> for every note, from draft to sent to replied, with follow-up reminders. Drafts save to your own Gmail, Outlook or IMAP mailbox.</td>
    <td width="50%"><img src="docs/screenshots/signals.png" alt="A company's signal timeline"><br><b>The evidence</b> behind each company, with a source link for every signal.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/limits.png" alt="Sending limits in Settings"><br><b>Limits that stop spam:</b> a daily cap and 30 days between emails to the same person. A company is also paused once three other people are writing to it.</td>
    <td width="50%"><img src="docs/screenshots/dark.png" alt="Today page in dark mode"><br><b>Dark mode.</b></td>
  </tr>
</table>

## Try it

You need Node 20+ and a free [Groq API key](https://console.groq.com).

```bash
npm install
cp .env.example .env.local
```

In `.env.local`, add your `GROQ_API_KEY`, and set `ENCRYPTION_KEY` and `CRON_SECRET` to random values
(`openssl rand -hex 32`).

```bash
npm run dev
```

Open http://localhost:3000. There's no sign-up on your own machine. The database starts empty, so run
`npm run ingest` in a second terminal to pull in today's news.

## How good is it

It was tested on 200 real news headlines. Most news isn't about hiring, so only 20 of them were. It caught
16 of those 20 (80%), and wrongly flagged 5 of the other 180. Whether that news really leads to hiring is
still being tested. [Details and limits](docs/accuracy.md).

## More

- [How it works](docs/how-it-works.md): the pipeline, the score, and where AI is used
- [Case study](docs/case-study.md): how it was built and what went wrong
- [Self-hosting](docs/self-hosting.md): settings, mailboxes, running it on a server
- [Contributing](CONTRIBUTING.md)

MIT license.
