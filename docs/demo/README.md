# Demo

[`unposted-demo.mp4`](unposted-demo.mp4) is 40 seconds, no sound, one uncut take of the app on live data.
[`unposted-demo.webp`](unposted-demo.webp) is the same take as an animated WebP for the README.

Rachel Lim is made up (her résumé is in [`persona-resume.txt`](../../scripts/demo/persona-resume.txt)).
She wants an operations role in Singapore and has set up an office there before. Wise had just announced a
bigger Singapore office with no local job posts. No email was sent, and the recipient is an `example.com`
address.

## Recording again

With the app running on http://localhost:3000:

```bash
cd scripts/demo
npm install --no-save playwright && npx playwright install chromium
UNCUT=1 HERO=Wise node record-demo.mjs captions.json persona-resume.txt out
python3 export-demo.py <path to ffmpeg> out/raw.webm ../../docs/demo/unposted-demo.mp4
```

Then the WebP (macOS, needs Pillow):

```bash
mkdir -p out/frames
swift gif-frames.swift ../../docs/demo/unposted-demo.mp4 out/frames 8 960
python3 make-webp.py out/frames ../../docs/demo/unposted-demo.webp 8 960
```

Sign-up and onboarding happen off camera. Without `UNCUT=1`, the export also cuts page loads and the AI
wait. Check that Wise and the [captions](../../scripts/demo/captions.json) still match the live data before
recording.

## README screenshots

[`screenshots.mjs`](../../scripts/demo/screenshots.mjs) signs up the same made-up candidate, drafts a note
to Wise and two other companies, and captures each step. Run it on a fresh copy of your database with local
mode off, since earlier runs' drafts count toward the per-company cap:

```bash
cp -R .data/postgres /tmp/unposted-copy
LOCAL_MODE=0 DATABASE_DIR=/tmp/unposted-copy npm run dev
cd scripts/demo
node screenshots.mjs persona-resume.txt out/shots
python3 frame-shots.py out/shots ../../docs/screenshots
```
