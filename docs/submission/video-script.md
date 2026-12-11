# TenderLens: 2-minute video script

Target length **1:55**, so it stays under 2:00. Narration is about 245 words, which is tight for 1:55 at a calm pace; if a read-through runs long, use "If you run long" below. Spoken numbers take longer than they look, so time a read-through first.

**The thread.** Follow one flagged line from start to finish: **line 1 of sample Bid B, a 10 L plastic bucket, 120 units, bid at R412.00**. Judges see it go to the market supplier agents (permission card), come back as four prices (evidence panel), be rated by fixed rules, and appear in the clarification draft. That shows exactly what the open agent network contributed.

## Before recording

- Use production: https://tenderlens-e9e.pages.dev (real model, no local run). A check takes about 25 seconds there (21-30 measured), so cut the wait. Drafting takes about 10 seconds.
- The per-visitor limit (600 checks an hour) is not a concern for practice runs.
- Chrome, window 1440×900, zoom 110% so text reads on a small screen (check in the practice run that nothing wraps badly; go back to 100% if it does). Close everything else: other tabs, bookmarks bar, notifications, chat apps. Show no keys, names or email addresses. Record in a quiet room.
- Recording: Cmd+Shift+5 on a Mac records the screen with your microphone; OBS Studio (free) if you want more control.
- Say the narration in your own words; the lines below are a guide, not a text to read out word for word.
- Start fresh: open a new window on the site. If you used "Always allow", choose "Forget “always allow” choices" in AI model settings first.
- Delete older `check-record-*.json` files from your Downloads folder. The file name carries the check's date and short code, so you want to pick this run's file.
- Do one full practice run to know where each button is. The fingerprint differs on every run; "Verify this report" fills it in for you, so there is nothing to copy.
- Record in one take and cut the waits afterwards.

## Beats

| Time | Show | Say |
| --- | --- | --- |
| 0:00–0:10 | The TenderLens home page, "Is every line priced fairly?" (the app is on screen from the first frame) | "This is TenderLens. It helps a municipal bid evaluation committee check whether a bidder's prices are fair, before the contract is awarded." |
| 0:10–0:20 | Stay on the home page. On-screen caption with the two figures and the source: "AGSA, reported by Sowetan, 30 June 2021" | "It matters: one metro paid 552 rand for goggles that Treasury priced at 71 rand 25, and irregular expenditure reached 40 billion rand in one year." |
| 0:20–0:30 | Click "Try it with a sample bid"; the page scrolls to "Start price check" ("Ready: Bid B loaded"). Click it | "Here is a fictional 400 thousand rand bid. I'll follow one line: a ten-litre bucket, bid at 412 rand." |
| 0:30–0:44 | First permission card. Point to line 1 (`1|120|Bucket, plastic, 10 L…`) in "Exactly what will be sent", then the "Sent" and "Not sent" boxes. Click Allow on all four (speed up cards 2–4) | "Its agent asks four market supplier websites for prices. Before each one, I see exactly what is sent: the bucket's description, quantity and town. Never the bidder, the prices or the tender number." |
| 0:44–0:52 | Progress list. **CUT** the wait to the results. Caption: "About 25 seconds later" | "Each market supplier's own agent matches the bucket from its own website and quotes, in my browser." |
| 0:52–1:04 | Results: the four summary cards (3, 2, 14, 1), then **R129,474.80** and **32%**. Line 1 is highlighted in the table | "Fixed rules, not the AI, rate every line. Three are significantly above, two above: 129 thousand rand over the fair range, 32 percent of the bid." |
| 1:04–1:24 | Click line 1. Evidence panel: the four matched products and delivered prices (R38.70, R44.99, R50.51, R51.08), then the tiles: lowest R38.70, median R47.75, top R54.91 (+15% allowances), bid R412.00 · +650%, then "R42,850.80 across 120 units" | "Four suppliers matched the bucket, delivered from 38 rand 70 to 51 rand 08. The median plus allowances puts the top of the fair range at 54 rand 91. The bid is 650 percent above: 42 thousand rand over, for 120 buckets." |
| 1:24–1:35 | Back on results, click "Draft clarification request" (it drafts and opens the report). **CUT** the wait. Show the letter listing line 1, then the "Approve before export" box: "Save report (PDF)", "Download clarification request", "Download check record" (click the record button) | "The agent drafts a neutral request that lists the bucket. Nothing downloads until I approve, and nothing goes to the bidder." |
| 1:35–1:44 | Click "Verify this report": Verify opens in a new tab with the fingerprint filled in. Choose the `check-record-….json` (not the PDF), click Verify, show "Matches the fingerprint you entered" | "Verify opens with the fingerprint filled in. I choose the check record, and it matches." |
| 1:44–1:55 | `conformance.html` showing "9 of 9 checks passed" (run it before recording), then the footer disclaimer | "Five open agentic websites, and a conformance page anyone can run: nine of nine pass. All data is fictional; the committee makes the decision." |

## Where the agents show up

Say it in the narration, do not add a slide: each market supplier's own agent, from its own website, matches and quotes in the visitor's browser (0:44–0:52), and fixed rules, not the AI, rate the line (0:52–1:04). The permission card and the evidence panel are the proof on screen.

## Wording on camera

- Say "above the fair range" and "explanation required". Flag prices, never people.
- Say "market supplier" for price sources and "bidder" for the company bidding.
- Say the goggles figure is from the Auditor-General's 2021 COVID-19 report; put the source on screen: "AGSA, reported by Sowetan, 30 June 2021".
- Do not suggest TenderLens has caught a real case or has been used by a municipality.

## If you run long

Cut in this order: the opening statistics to one sentence, the conformance page (keep the closing sentence over the disclaimer), then the verify beat (show only the "Matches" result). Keep the first 10 seconds, the permission card with line 1, the evidence panel for line 1, the draft and the approval box. Cut footage; never speed up the narration.

## After recording

- Upload as soon as you have a version you are happy with: YouTube, set to **Unlisted** (not Private). Processing can take a while near the deadline.
- Open the link in a private window, logged out, and watch it to the end: it plays, the sound is clear, and text is readable.
- Check: the app is on screen within 10 seconds; it says what TenderLens does and who it is for; it is under 2:00.
- Send the link to Claude to add to `docs/submission/description.md`. If you re-record later, swap the link before the deadline.
