# TenderLens: 2-minute video script (v2, in chapters)

**Rules (Devpost, checked 2026-12-11):** under 2:00 (judges need not watch past 2:00); shows TenderLens running in a web browser; **you** explain it in your own voice (the overview page says "not AI generated"); in English; uploaded to YouTube and **publicly visible**; no third-party trademarks or copyrighted material without permission. Source: https://cognizant-agenticweb.devpost.com/rules

**Narration is Ryan's own voice**, recorded over the finished video (no AI voice, no music needed). The lines below are a guide; say them in your own words.

Target length **1:55** at most. The recorder's dry run on the local stack came to **1:53.8**. Narration is about 250 words; spoken numbers take longer than they look, so time a read-through against the cue sheet first.

**Structure.** Five numbered chapters, each opened by a title card, then a recap:

| # | Chapter | What is on screen |
| --- | --- | --- |
| 01 | The problem | Title and real headline cards ([video-opening](video-opening/index.html), labelled "01 · The problem"), then the TenderLens first page and its CSV/Excel drop zone (bring your own data) |
| 02 | How it works | Chapter card, then the animated agent diagram: TenderLens (the buyer site) in your browser, your approval of every request, the four market supplier sites each with its own agent, fixed rules setting the fair range, and the report that leaves nothing without your approval |
| 03 | Check a bid | Chapter card, sample bid, Ready to check, permission cards, progress, results |
| 04 | Evidence and report | Chapter card, line 1's evidence panel, the draft clarification request, approve before export |
| 05 | Verify | Chapter card, Verify a report, the conformance page (9 of 9) |
| | Recap | Five points and "Flags prices, not people. The committee decides." |

The chapter cards, the diagram and the recap are one local page, [video-chapters/index.html](video-chapters/index.html) (no audio, no third-party logos, Overpass from `sites/tenderlens/fonts`, DESIGN.md colours). The figures in the diagram are line 1 of Bid B and are checked by the recorder.

**The thread.** Follow one flagged line from start to finish: **line 1 of sample Bid B, a 10 L plastic bucket, 120 units, bid at R412.00**. Judges see it go to the market supplier agents (permission card), come back as four prices (evidence panel), be rated by fixed rules, and appear in the clarification draft.

## Opening headlines

**Ready-made opening:** open [video-opening/index.html](video-opening/index.html) in Chrome (double-click it), go full screen (Cmd+Ctrl+F), start recording, press Space. It plays the title and 5 headline cards (rows 1–5 below) in about 9 seconds; R replays. Trim the black start in iMovie.

Show them as **plain text cards in your own style**: headline, outlet and date. **No newspaper logos, mastheads or screenshots of articles** (the rules bar third-party trademarks and copyrighted material without permission). Each headline is quoted exactly as published; do not shorten or reword it. Pick 4-5; about 1.2 seconds each.

| # | Headline (exact) | Outlet, date | Source (opened 2026-12-11) |
| --- | --- | --- | --- |
| 1 | Municipalities overpay for PPE while employees supply services, AG finds | Sowetan, 30 June 2021 | https://www.sowetan.co.za/news/south-africa/2021-06-30-municipalities-overpay-for-ppe-while-employees-supply-services-ag-finds/ (the R552 goggles vs R71.25) |
| 2 | Health and education paid up to five times more for PPE, says auditor-general | Business Day, 2 September 2020 | https://www.businessday.co.za/bd/national/2020-09-02-health-and-education-paid-up-to-five-times-more-for-ppe-says-auditor-general/ |
| 3 | Just two SA provinces procured PPE at Treasury's recommended prices: AG | Sowetan, 28 May 2021 | https://www.sowetan.co.za/news/south-africa/2021-05-28-just-two-sa-provinces-procured-ppe-at-treasurys-recommended-prices-ag/ |
| 4 | Number Of The Day \| R40 Billion \| 24 June 2026 | eNCA, 24 June 2026 | https://www.enca.com/number-day-r40-billion-24-june-2026 |
| 5 | PPE tenders worth R14m unlawful, owners ordered to repay profits | TimesLIVE, 2 April 2026 | https://www.timeslive.co.za/news/south-africa/2026-04-02-ppe-tenders-worth-r14m-unlawful-owners-ordered-to-repay-profits/ (a Special Tribunal ruling; show the headline only, the article names people) |
| 6 | Five things you need to know about SA's worsening municipal crisis | Sowetan, 24 June 2026 | https://www.sowetan.co.za/news/2026-06-24-five-things-you-need-to-know-about-sas-worsening-municipal-crisis/ (spare) |

Never show article text that names companies or people. Say "40 billion rand", not "40.14 billion": the articles round it, and the exact figure is only confirmed in a parliamentary question.

## Making the video

**Automatic (recommended):** `npm run record:video -- --environment production` films the whole thing headless at 1920×1080 (opening, chapter cards, diagram, the app with cursor, zooms and chapter-numbered captions, recap), cuts the waits, and writes to `dist/video/`:
- `tenderlens-demo.mp4` (no audio);
- `cue-sheet.md`: the start time and line for every beat;
- `run-figures.json`: the figures on screen, compared with this script (the run prints a warning if any differ).

The default target is staging. `--environment local` is a dry run on the local stack with the scripted model router (no model calls; start the router, Worker and sites as `playwright.config.js` does). Production and staging make real model calls (a few cents). Record the final take on production only after the production deploy.

Then in iMovie: drop the video on the timeline and record the voiceover line by line at the cue-sheet times (Window → Record Voiceover).

**By hand (fallback):** play the opening and each chapter scene in Chrome full screen (`video-chapters/index.html`; ← → picks the scene, Space plays, R replays) and screen-record the app on production between them.
- Chrome, window 1440×900, zoom 110% so text reads on a small screen. Close other tabs, the bookmarks bar, notifications and chat apps. Show no keys, names or email addresses. Record in a quiet room.
- Cmd+Shift+5 on a Mac records the screen; OBS Studio (free) for more control.
- Start fresh: a new window on the site. If you used "Always allow", choose "Forget “always allow” choices" in AI model settings first.
- Delete older `check-record-*.json` files from Downloads so you pick this run's file.
- A check takes about 25 seconds and drafting about 10; cut the waits.

## Beats

Times are from the local dry run (1:53.8); a production take shifts them by a second or two, so use the cue sheet from the actual take.

| Time | Show | Say |
| --- | --- | --- |
| 0:00–0:09 | **01 The problem.** Black screen, "TenderLens" appears; headline cards slap onto the screen; "01 · The problem" label | "Overpaying on public tenders costs South Africa billions. Municipalities ran up 40 billion rand of irregular spending in a single year." |
| 0:09–0:18 | TenderLens first page "Check the prices. Then decide." (zoom), then **bring your own data**: ring on the gold drop zone (CSV or Excel, template links under it), then on "Try a sample bid". Caption "01 · Your bid file: CSV or Excel" | "Bid committees see every price, but can't test it against the market. TenderLens can. Drop in the price list, Excel or CSV." |
| 0:18–0:20 | Chapter card **02 How it works** | (read the title or stay silent) |
| 0:20–0:32 | Agent diagram: browser with TenderLens → permission card ("Allow") → four market supplier sites, each "Own agent"; prices R38.70, R44.99, R50.51, R51.08 come back; "Fixed rules, not the AI, set the fair range" (R38.70 to R54.91 top, bid R412.00 · +650%); "Report and draft letter. Nothing leaves without your approval." | "TenderLens runs in your browser. Its agent asks four market supplier websites, each with its own agent. You approve every request. Fixed rules, not the AI, set the fair range." |
| 0:32–0:34 | Chapter card **03 Check a bid** | (title) |
| 0:34–0:41 | Click "Try a sample bid →": **Ready to check** (ring on the details read from the file, then on the gold "Check prices"); click it. The sample needs no signed-schedule tick | "Here's a fictional bid. I'll follow one line: a ten-litre bucket, bid at 412 rand." |
| 0:41–0:52 | First permission card, zoomed: ring on line 1 (`1\|120\|Bucket, plastic, 10 L, with handle`), then on "Sent" / "Not sent". Allow on all four | "Before each supplier is asked, I see exactly what is sent: the bucket, its quantity and the town. Never the bidder, the prices or the tender number." |
| 0:52–0:58 | Progress list (zoom). Caption "About 25 seconds later", then **CUT** to the results | "Each supplier's own agent matches the items and quotes, in my browser." |
| 0:58–1:07 | Results: verdict band "5 lines need an explanation"; ring on the filter chips (**3** significantly above, **2** above, **14** within, **1** not checked), then on "**R129,474.80** above the fair range, **32%** of the R400,355.00 bid" | "Fixed rules rate every line. Three are significantly above, two above: 129 thousand rand over the fair range, 32 percent of the bid." |
| 1:07–1:09 | Chapter card **04 Evidence and report** | (title) |
| 1:09–1:21 | Click line 1. Evidence panel: ring on the four delivered prices with their Exact/Close tags (R38.70, R44.99, R50.51 Close, R51.08), then "Top of fair range (median + 15%) R54.91", then "Bid R412.00 · +650%" and "R42,850.80 over across 120 units" | "Four suppliers matched the bucket, from 38 rand 70 to 51 rand 08 delivered. The fair range tops out at 54 rand 91. The bid is 650 percent above." |
| 1:21–1:31 | The gold "Draft clarification request" in the band; **CUT** the drafting wait; the letter listing line 1 (ring); the "Approve before export" box; click "Download check record" | "The agent drafts a neutral clarification request listing the bucket. Nothing is exported until I approve." |
| 1:31–1:33 | Chapter card **05 Verify** | (title) |
| 1:33–1:39 | "Verify this report" opens Verify in a new tab with the fingerprint filled in; choose the check record, Verify: "Matches the fingerprint you entered" | "Anyone can check what the report was based on." |
| 1:39–1:44 | conformance.html: Run all checks, **CUT** the run, "9 of 9 checks passed." | "And a public conformance check: nine of nine pass." |
| 1:44–1:53 | **Recap** card: five points, then "Flags prices, not people. The committee decides." | "Five agentic websites, and your approval at every step. TenderLens flags prices, not people. The committee decides." |

## Figures check

The recorder reads these from the screen on every run and compares them with this script (`scripts/demo-video/beat-script.mjs`, `FIGURES_IN_THE_SCRIPT`); the local dry run on 2026-12-14 matched every one.

| Figure | Value |
| --- | --- |
| Lines significantly above / above / within / not checked | 3 / 2 / 14 / 1 |
| Total above the fair range | R129,474.80 |
| Share of the bid total | 32% |
| Line 1 delivered prices | R38.70, R44.99, R50.51, R51.08 |
| Line 1 median / top of the fair range | R47.75 / R54.91 |
| Line 1 bid | R412.00 · +650% |
| Line 1 over, all units | R42,850.80 across 120 units |

## Where the agents show up

The agent diagram (chapter 02) shows the web of agents once; after that, say it in the narration: each market supplier's own agent, from its own website, matches and quotes in the visitor's browser, and fixed rules, not the AI, rate the line. The permission card and the evidence panel are the proof on screen.

## Wording on camera

- Say "overpaying" or "overpricing", not "fraud", for what TenderLens catches; say "above the fair range" and "explanation required". Flag prices, never people.
- Say "market supplier" for price sources and "bidder" for the company bidding.
- Do not suggest TenderLens has caught a real case or has been used by a municipality.

## If you run long

Cut in this order: one headline card, the conformance beat (say its line over the verify result), then the verify beat (keep only the "Matches" frame). Keep the opening, the first page with the drop zone, the agent diagram, the permission card with line 1, the evidence panel for line 1, the report and the recap. Cut footage; never speed up the narration.

## After recording

- Upload to YouTube as **Public** (the rules say "publicly visible"; not Unlisted or Private) as soon as you have a version you are happy with. Processing can take a while near the deadline.
- Open the link in a private window, logged out, and watch it to the end: it plays, the sound is clear, text is readable, it is under 2:00, and the app is on screen by about 10 seconds.
- Send the link to Claude to add to `docs/submission/description.md`. If you re-record later, swap the link before the deadline (11 January 2027, 08:00 PT / 18:00 SAST).
