# TenderLens: 2-minute video script

**Rules (Devpost, checked 2026-12-11):** under 2:00 (judges need not watch past 2:00); shows TenderLens running in a web browser; **you** explain it in your own voice (the overview page says "not AI generated"); in English; uploaded to YouTube and **publicly visible**; no third-party trademarks or copyrighted material without permission. Source: https://cognizant-agenticweb.devpost.com/rules

Target length **1:55**. Narration is about 245 words, which is tight; time a read-through first and use "If you run long" below. Spoken numbers take longer than they look.

**Structure.** A black title card and a burst of real headlines (about 9 seconds), the problem and the solution in one breath, then TenderLens from sample bid to report, then why it is agentic.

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

## Before recording

- Use production: https://tenderlens-e9e.pages.dev (real model). A check takes about 25 seconds (21-30 measured), so cut the wait. Drafting takes about 10 seconds.
- Chrome, window 1440×900, zoom 110% so text reads on a small screen (go back to 100% if anything wraps badly in the practice run). Close other tabs, the bookmarks bar, notifications and chat apps. Show no keys, names or email addresses. Record in a quiet room.
- Recording: Cmd+Shift+5 on a Mac records the screen with your microphone; OBS Studio (free) for more control. Make the title and headline cards in Keynote, Canva or your video editor.
- Say the narration in your own words and your own voice; the lines below are a guide.
- Start fresh: a new window on the site. If you used "Always allow", choose "Forget “always allow” choices" in AI model settings first.
- Delete older `check-record-*.json` files from Downloads so you pick this run's file.
- Run `conformance.html` ("Run all checks", allow when asked) in a second tab before recording.
- Do one full practice run. Record the app part in one take and cut the waits afterwards.

## Beats

| Time | Show | Say |
| --- | --- | --- |
| 0:00–0:02 | Black screen; "TenderLens" appears | (silence) |
| 0:02–0:09 | Headline cards slapped onto the screen one after another (4-5 from the table above) | "Overpaying on public tenders costs South Africa billions. Municipalities ran up 40 billion rand of irregular spending in a single year." |
| 0:09–0:18 | Cut to the TenderLens home page, "Is every line priced fairly?" | "Bid committees see every price, but have no quick way to test it against the market. TenderLens does that, before the contract is signed." |
| 0:18–0:28 | Click "Try it with a sample bid"; the page scrolls to "Start price check" ("Ready: Bid B loaded"). Click it | "Here's a fictional 400 thousand rand bid. I'll follow one line: a ten-litre bucket, bid at 412 rand." |
| 0:28–0:42 | First permission card. Point to line 1 (`1|120|Bucket, plastic, 10 L…`) in "Exactly what will be sent", then the "Sent" and "Not sent" boxes. Click Allow on all four (speed up cards 2–4) | "Its agent asks four market supplier websites for prices. Before each one, I see exactly what is sent: the bucket's description, quantity and town. Never the bidder, the prices or the tender number." |
| 0:42–0:50 | Progress list. **CUT** the wait to the results. Caption: "About 25 seconds later" | "Each market supplier's own agent matches the bucket from its own website and quotes, in my browser." |
| 0:50–1:02 | Results: the four summary cards (3, 2, 14, 1), then **R129,474.80** and **32%**. Line 1 is highlighted | "Fixed rules, not the AI, rate every line. Three are significantly above, two above: 129 thousand rand over the fair range, 32 percent of the bid." |
| 1:02–1:22 | Click line 1. Evidence panel: the four matched products and delivered prices (R38.70, R44.99, R50.51, R51.08), then the tiles: lowest R38.70, median R47.75, top R54.91 (+15% allowances), bid R412.00 · +650%, then "R42,850.80 across 120 units" | "Four suppliers matched the bucket, delivered from 38 rand 70 to 51 rand 08. The median plus allowances puts the top of the fair range at 54 rand 91. The bid is 650 percent above: 42 thousand rand over, for 120 buckets." |
| 1:22–1:34 | Click "Draft clarification request" (it drafts and opens the report). **CUT** the wait. Show the evidence report, the letter listing line 1, then the "Approve before export" box (click "Download check record") | "I get an evidence report for the file, and the agent drafts a neutral request that lists the bucket. Nothing downloads until I approve, and nothing goes to the bidder." |
| 1:34–1:43 | Click "Verify this report": Verify opens in a new tab with the fingerprint filled in. Choose the `check-record-….json`, click Verify: "Matches the fingerprint you entered" | "And anyone can verify what the report was based on." |
| 1:43–1:55 | The conformance tab showing "9 of 9 checks passed", then the footer disclaimer | "Five independent agentic websites, and a public conformance check: nine of nine pass. TenderLens flags prices, not people. The committee decides." |

## Where the agents show up

Say it in the narration, do not add a slide: each market supplier's own agent, from its own website, matches and quotes in the visitor's browser (0:42–0:50), and fixed rules, not the AI, rate the line (0:50–1:02). The permission card and the evidence panel are the proof on screen.

## Wording on camera

- Say "overpaying" or "overpricing", not "fraud", for what TenderLens catches; say "above the fair range" and "explanation required". Flag prices, never people.
- Say "market supplier" for price sources and "bidder" for the company bidding.
- Do not suggest TenderLens has caught a real case or has been used by a municipality.

## If you run long

Cut in this order: one headline card, the verify beat (keep only the "Matches" frame), then the conformance page (say the closing line over the report). Keep the first 18 seconds, the permission card with line 1, the evidence panel for line 1 and the report. Cut footage; never speed up the narration.

## After recording

- Upload to YouTube as **Public** (the rules say "publicly visible"; not Unlisted or Private) as soon as you have a version you are happy with. Processing can take a while near the deadline.
- Open the link in a private window, logged out, and watch it to the end: it plays, the sound is clear, text is readable, it is under 2:00, and the app is on screen by about 10 seconds.
- Send the link to Claude to add to `docs/submission/description.md`. If you re-record later, swap the link before the deadline (11 January 2027, 08:00 PT / 18:00 SAST).
