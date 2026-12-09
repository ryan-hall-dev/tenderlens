# TenderLens: screenshot list

Nine screenshots, captured on 2026-12-09 from production (https://tenderlens-e9e.pages.dev) with Playwright in Chrome: viewport 1440×900, device scale factor 2 (PNG 2880×1800), real model, sample Bid B at policy defaults. They follow line 1 (the 10 L plastic bucket) from start to finish. The sample bid is fictional; no keys, names or email addresses appear. Files are in [screenshots/](screenshots/).

Devpost takes a handful of images; if the gallery is limited, use them in this order (1-5 tell the story).

| # | File | Shows | Caption for Devpost |
| --- | --- | --- | --- |
| 1 | [`01-landing-sample-button.png`](screenshots/01-landing-sample-button.png) | First screen with "Try it with a sample bid", the "What happens" steps and the Shared / Never shared lists | Try a fictional sample bid in one click |
| 2 | [`02-permission-card.png`](screenshots/02-permission-card.png) | Permission card for Bulkline Wholesale: line 1 (bucket, 120) in "Exactly what will be sent", "Sent" and "Not sent" boxes | You see exactly what is sent to each market supplier before it is sent |
| 3 | [`03-results-overview.png`](screenshots/03-results-overview.png) | Results: R400,355.00 bid, 3 / 2 / 14 / 1 cards, R129,474.80 (32%) above the fair range, four suppliers replied, line 1 highlighted | Every line rated against a fair range, by fixed rules |
| 4 | [`04-evidence-line-1.png`](screenshots/04-evidence-line-1.png) | Evidence for line 1: four matched products, R38.70 to R51.08 delivered, median R47.75, top R54.91, bid R412.00 (+650%), R42,850.80 over for 120 units | The numbers behind each flag |
| 5 | [`05-report-and-draft.png`](screenshots/05-report-and-draft.png) | Evidence report beside the neutral clarification request that lists line 1 | A report for the file and a neutral draft request |
| 6 | [`06-approve-before-export.png`](screenshots/06-approve-before-export.png) | "Approve before export": Save report (PDF), Download clarification request, Download check record, "Verify this report" | Drafted by the agent, approved by a person; nothing is sent to the bidder |
| 7 | [`07-verify-matches.png`](screenshots/07-verify-matches.png) | Verify page with the fingerprint filled in, the check record chosen and "Matches the fingerprint you entered" | Anyone can check what a report was based on |
| 8 | [`08-conformance.png`](screenshots/08-conformance.png) | `conformance.html` after "Run all checks": 9 of 9 checks passed | Spec checks you can run yourself |
| 9 | [`09-market-supplier-site.png`](screenshots/09-market-supplier-site.png) | Bulkline Wholesale (fictional): demo banner, catalogue and its own quotes agent panel | One of four independent market supplier sites, each with its own agent |

Notes:
- Figures match the video script: R129,474.80, 32%, line 1 R412.00 (+650%), R38.70 to R54.91. The fingerprint and times differ from run to run: shots 2, 3, 4 and 7 are from one check (fingerprint TL-9B19-34A6-D978), shots 5 and 6 from a second check (TL-9145-9EEE-A348); both gave the same figures.
- Shots 5-6 are from a draft where the agent listed five lines; the letter's wording can vary between runs.
- The conformance page uses a scripted test model, not the real one; the page says so.
- Not captured: the "How it works" diagram and the AI model settings card (optional extras; add them if the gallery has room, with the key field empty).
