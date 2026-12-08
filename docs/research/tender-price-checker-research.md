# Research: Tender Price Checker (2026-12-07)

Summary of research done before writing the brief. Figures marked (weak) are not yet verified from a primary source. Verify all figures again before using them in the video.

## Hackathon fit
- Rules: Devpost "Open Agentic Web Challenge". Submissions due 11 Jan 2027, 08:00 PT. Solo entry.
- South Africa is not on the excluded list.
- Spec: https://github.com/cognizant-ai-labs/agentic-web (MVP Profile 0.2/0.3).
- Runtime: nsDeploy browser runtime, Apache-2.0. Copy it unchanged and keep the licence.
- No existing entry covers public tenders or fair-price ranges. The closest is OpenRFQ Procurement Desk (lab-buyer.komalvardhan.com): one RFQ to three suppliers, no price benchmarking.
- The README promises a validation script before the deadline, but it doesn't exist yet. Use `build_network.mjs --check`, `serve_site.mjs` and `check_partner.mjs`.

## Runtime constraints that shape the design
- Per visitor message: at most 4 partner calls, 1 per partner network, 24 agent calls, 90 s and depth 5.
  - Design: one batched call per supplier, max 4 suppliers.
- A peer receives the request text only; there is no structured reply.
  - Ask suppliers to return compact JSON and validate it in a buyer site action.
- Site actions are deterministic JS run as `website_*` tools, with effects read, write or irreversible.
  - The fair-range calculation goes here.
- Open question: can code read peer replies directly, or must the model copy prices into the compute action? Test this early.
- There's no file-input feature in the runtime, so handle CSV or paste in page JS. Avoid PDF, which would need a third-party library.
- Partner sites must be separate origins (e.g. separate Cloudflare Pages projects) to get consent cards.
- Judges must be able to test free, so use a publisher-funded proxy (e.g. Cloudflare Worker) with a spend cap, plus a BYOK fallback.
  - Each peer call costs about 2,500 tokens.
- SA eTender OCDS API: open data (PDDL), but it has **no line items**. Browser CORS is unverified (probes returned 405/500).

## Problem evidence
- **AGSA, municipal irregular expenditure:** R40bn in 2024-25 and R145bn since 2021-22. 87% of the four-year total comes from procurement and contract-management non-compliance. At least 40% of municipalities under-disclose.
  - https://www.sanews.gov.za/south-africa/ag-tables-local-government-outcome-reports-2024-2025
- **AGSA, municipal PPE (2021):**
  - Tshwane goggles: R552 against Treasury's R71.25 (675% above).
  - eThekwini masks: R22 against R12.48 (R952k excess).
  - JB Marks 5L sanitiser: R750 against R329.27.
  - https://www.sowetan.co.za/news/south-africa/2021-06-30-municipalities-overpay-for-ppe-while-employees-supply-services-ag-finds/
- **Tembisa Hospital:** a bucket reportedly billed at R9,800 against about R150-190 (media; the baseline varies by source). SIU interim report, 29 Sep 2025: over R2bn, three syndicates.
  - https://www.gov.za/news/media-statements/special-investigating-unit-releases-interim-report-tembisa-hospital
- **SAPS PPE (Corruption Watch/Daily Maverick analysis):** gloves R1-R350 per pair; 25L sanitiser R5,405 (estimates).
- **Competition Tribunal:** SAPS mask supplier at an 87% markup.
- **Ukraine (DOZORRO):** a market-price check flagged a UAH 16.1m overpayment; the contract was then cut by UAH 14.8m. This is a precedent that price checks work.
- **The "R44 bucket at R120" story:** no source found. Don't use it.
- **Payment delays (legitimate uplift):** R15.5bn in invoices unpaid beyond 30 days at the end of Q3 2025/26.

## Legal and process context
- **Framework in force:** PFMA, MFMA, PPPFA 2000 and the Preferential Procurement Regulations 2022.
- **Public Procurement Act 28 of 2024:** never commenced; the Constitutional Court declared it invalid on 17 Sept 2026.
- **"Market related" price test:** existed in the 2017 regulations but was never defined. Whether the 2022 regulations contain a test is unverified. No routine unit-price check exists in practice.
- **Thresholds:** national competitive bids above R1m. Municipal thresholds are set by each municipality's SCM policy (e.g. George: quotations R30k-R300k, bids above R300k).
- **Who sees itemised prices:** only the evaluation committee (pre-award) and auditors (post-award). The public sees totals; itemised schedules need PAIA.

## Users
- **Recommended:** municipal bid evaluation committee members and SCM officials, pre-award. They're personally accountable and have no defined benchmarking method.
- **Others:** AGSA and internal audit (post-award), journalists (need PAIA), honest SMME bidders (beneficiaries).

## Risks
- **Defamation:** flag items, not suppliers. Use "above the fair range, evidence attached" and never "inflated" or "corrupt". Use only fictional entities, and no coat of arms or Treasury logos.
- **Matching:** tender descriptions to supplier SKUs is hard; it's controlled in the demo, so state it as a limitation.
- **Legitimate uplifts:** delivery, small quantities, payment delays, bonds and VAT. The fair range must include them, with stated assumptions.
- **Gaming:** if bidders learn the fair range they could game it, which favours closed pre-award use.
