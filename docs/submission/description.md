# TenderLens: submission description

**Tagline:** Check a bid's prices against the market, with evidence, before the contract is awarded.

**Author:** TenderLens contributors

**Links (fill in before submitting):**
- Live site: https://tenderlens-e9e.pages.dev
- Conformance page: https://tenderlens-e9e.pages.dev/conformance.html
- Source code: https://github.com/ryan-hall-dev/tenderlens
- Video: **TBD: waits for the demo video to be recorded and uploaded**

## The problem

South African municipalities and their entities incurred R40.14bn of irregular expenditure in 2024-25, and R145.21bn since 2021-22. Non-compliance with procurement and contract management rules was the reason for 87% of that four-year total [1].

Irregular expenditure measures rule-breaking, not overpricing. Price is a related concern: in a 2021 report on COVID-19 spending, the Auditor-General found that one metro paid R552 per pair of safety goggles, against National Treasury's stipulated market-related price of R71.25 [2].

A bid evaluation committee sees every line of a bid's prices. TenderLens is designed to give its members a quick, repeatable way to test them.

## What it does

A committee member drops a bidder's pricing schedule (CSV or Excel) on the page, or tries the sample bid. TenderLens's agent asks four market supplier agentic sites for delivered prices. Fixed rules in code rate every line against a fair range. The member gets:

- the evidence behind each line;
- a report for the committee file;
- a draft request asking the bidder to explain the lines above range;
- a fingerprint and check record, so others can check what the report was based on.

In the sample Bid B (fictional), the bid totals R400,355.00. R129,474.80 (32%) is above the top of the fair range: 3 lines significantly above, 2 above, 14 within and 1 not checked.

## How it uses the open agentic web

- **Five websites on separate origins:** TenderLens and four market suppliers, each publishing its own manifest and agent network (agentic-web MVP Profile 0.3).
- **Agents run in the visitor's browser.** Six on TenderLens (a bid checker, one asker per market supplier and a report writer) and one quotes agent per market supplier.
- **Bridge actions:** each market supplier shares a read-only `quote_items` action with TenderLens only.
- **Consent:** before each market supplier is contacted, a card shows the site and the exact text to be sent.
- **Closed peer policy:** TenderLens can call only the four listed market supplier origins.
- **Human approval:** nothing is downloaded without it, and nothing is sent to the bidder.
- **Conformance page:** nine live checks of the spec's interoperability list, using a scripted test model, with every MUST mapped to evidence.

The market supplier list is the point of the open web here: a new price source would join by publishing an agentic site, then being added to the approved list. The demo holds four, and the runtime allows at most four calls per check.

## Design choices

- **Code decides, the model explains.** The model never rates a line. Prices are read from each market supplier's action result, not from model text.
- **Careful wording.** TenderLens flags prices, not people. The agent's letter text passes a wording filter before it is shown.
- **Visible changes.** Changed allowances and excluded market suppliers are printed on the report with reasons.
- **Free to try, with a cap.** A proxy pays for the default model, up to $5 a day and $20 in total. Visitors can use their own Otari or OpenRouter key.

**Privacy:** Never stored on our servers. The AI model sees item lines and prices to explain them, never the bidder name or tender number.

## What was hard

- The runtime returns a partner's reply only as text to the model. TenderLens instead records each market supplier's action result in page code, so no price is retyped by the model.
- One agent writing the 20-line request four times was slow. One asker agent per market supplier cut test runs from 32–44 seconds to 23–32 seconds. In the final 20 runs with the real model (local setup), all results matched the expected values; the median check took 29–34 seconds.

## Impact

TenderLens targets one moment: after bids close and before the award, when a high unit price can still be questioned. It gives a committee member an evidence trail they can file and an auditor can re-check. The impact has not been measured: there has been no pilot with a municipality, and the demo uses no real prices.

## Limitations

- All market supplier data, bidders and the municipality are fictional.
- Product matching uses simple rules tuned to the demo catalogues.
- English only; CSV and Excel (.xlsx) only, read in the browser with size limits.
- The short fingerprint code is 48 bits; the full SHA-256 is in the report. A fingerprint is not a signature and does not show that a bid is genuine.
- Two spec requirements are only partly met by the runtime: confirmation of `write` actions (TenderLens declares none) and fresh consent after a cross-origin redirect. HTTPS is served on all five production origins (verified 2026-12-09).
- The default model path depends on one model through Otari.
- A price above the fair range is not proof of wrongdoing. It means an explanation is needed.

## What could come next

Real market supplier sites, better product matching, PDF upload, comparing several bids, and more languages. None of these is built.

## Sources

1. Auditor-General of South Africa, [Consolidated general report on local government audit outcomes 2024-25, executive summary](https://www.agsa.co.za/storage/app/media/reporting/mfma-2025/MFMA-GR-24-25-Exec-Summary-ENGLISH.pdf).
2. Auditor-General special report on municipal COVID-19 spending, as reported by [Sowetan, 30 June 2021](https://www.sowetan.co.za/news/south-africa/2021-06-30-municipalities-overpay-for-ppe-while-employees-supply-services-ag-finds/).
