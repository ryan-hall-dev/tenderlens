# TenderLens: 2-minute video script

Target length **1:55**, so it stays under 2:00. Narration is about 240 words, and spoken numbers take longer than they look, so time a read-through first.

## Before recording

- Use the deployed site (https://tenderlens-e9e.pages.dev) or a local run **with the real model** (see README). The scripted stand-in is not for the video.
- Chrome, window 1440×900, zoom 100%. Hide bookmarks, other tabs and notifications. Show no keys, names or email addresses.
- Start fresh: reload the page, and if you used "Always allow", choose "Forget “always allow” choices" in AI model settings.
- Do one full practice run. Have a second tab open on `verify.html`.
- Record the whole flow in one take, then cut the waiting. A check takes about 30 seconds (up to about 40); drafting takes about 10.
- The fingerprint is different on every run. Copy it from your own report.
- Each file must be downloaded from this run. Delete older `check-record-*.json` files first; the file name carries the check's date and short code.

## Beats

| Time | Show | Say |
| --- | --- | --- |
| 0:00–0:16 | "How it works" page, the three figures | "South African municipalities incurred 40 billion rand of irregular expenditure in one year. Price matters too: the Auditor-General found one metro paid 552 rand for goggles that Treasury priced at 71 rand 25." |
| 0:16–0:27 | Check a bid. Click "Try it with a sample bid". Pause on Bid B, R400,355.00. Click "Start price check" | "A bid evaluation committee sees every price, before the award. This is TenderLens, with a fictional bid of just over 400 thousand rand." |
| 0:27–0:46 | First permission card. Point to "Exactly what will be sent" and "Not sent". Click Allow on all four (speed up cards 2–4) | "Its agent wants prices from four market supplier websites. Before each one, I see exactly what is sent: items, quantities and the town. Never the bidder, the bid prices or the tender number." |
| 0:46–0:51 | Progress list. **CUT** here to the results. Caption: "About 30 seconds later" | "Each market supplier's own agent quotes from its own catalogue, in my browser." |
| 0:51–1:05 | Results: the four summary cards (3, 2, 14, 1), then **R129,474.80** and **32%** | "Fixed rules, not the AI, rate every line. Three lines are significantly above, two above. 129 thousand rand sits above the fair range: 32 percent of the bid." |
| 1:05–1:19 | Evidence panel for line 1 (already open below the table): four market suppliers, the calculation tiles, R412.00, +650% | "This bucket is bid at 412 rand. Delivered prices start at 38 rand 70, and the top of the fair range, with allowances, is 54 rand 91. The bidder is asked to explain." |
| 1:19–1:35 | Click "Draft clarification request". **CUT** the wait. Show the letter, then the approval box: "Save report (PDF)" (save the PDF in the print dialog), then "Download check record" | "The agent drafts a neutral request. Code adds the names and prices, so the AI never sees the bidder's name. Nothing downloads until I approve, and nothing is sent to the bidder." |
| 1:35–1:44 | Verify tab: paste the fingerprint, choose the `check-record-….json` (not the PDF), click Verify, show "Matches the fingerprint you entered" | "A fingerprint and check record let an auditor confirm what this report was based on." |
| 1:44–1:55 | `conformance.html` with results passing (click "Run all checks" beforehand and approve when asked), then the footer disclaimer | "Five open agentic websites, a closed list of approved partners, and a conformance page you can run yourself. Everything here is fictional demo data. TenderLens supports the decision; the committee makes it." |

## Wording on camera

- Say "above the fair range" and "explanation required". Flag prices, never people.
- Say "market supplier" for price sources and "bidder" for the company bidding.
- Say the goggles figure is from the Auditor-General's 2021 COVID-19 report; put the source on screen: "AGSA, reported by Sowetan, 30 June 2021".
- Do not suggest TenderLens has caught a real case or has been used by a municipality.

## If you run long

Fill in the verify form before recording that beat and show only the result, then shorten the opening. Keep the permission card, the figures, the evidence and the approval.
