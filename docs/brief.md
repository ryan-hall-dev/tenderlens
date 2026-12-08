# TenderLens: Product Brief

Status: agreed with Ryan on 2026-12-07 through a grilling session. Design is next, followed by the build plan.
Hackathon: Open Agentic Web Challenge (Devpost). Due 11 Jan 2027, 08:00 PT (18:00 SAST). Solo entry.
Evidence and sources: [research/tender-price-checker-research.md](research/tender-price-checker-research.md)

## One line
TenderLens is an open agentic website that checks a government bid's line-item prices against several suppliers' agents and flags items priced above a fair range, with evidence, before the contract is awarded.

## Problem
- South African municipalities incurred R40bn of irregular expenditure in 2024-25, and R145bn since 2021-22. 87% of the four-year total is procurement non-compliance (AGSA).
- Overpricing is documented: the AGSA found Tshwane paid R552 for goggles with a Treasury reference price of R71.25, and media report Tembisa Hospital paid R9,800 for a bucket.
- No routine, evidence-based check exists for whether a bid's unit prices are market-related. Evaluation committees see itemised prices but have no method or tool to test them.

## Who it's for
- **Primary user:** a member of a municipal bid evaluation committee, often a non-specialist official doing it alongside their normal job, and personally accountable.
- **Secondary users:** municipal SCM (procurement) officers and internal auditors.
- **Context:** fully South African (Rand, 15% VAT, MFMA/SCM terms). The approach adapts to any country's procurement, which is stated in one line.

## Where TenderLens fits in the tender process
The South African process, simplified. Verify the details before quoting them in the video or description.

| # | Step | Who | TenderLens role |
|---|---|---|---|
| 1 | **Register.** Businesses register on National Treasury's Central Supplier Database (CSD), which checks tax compliance, company registration, bank details and directors. | Businesses that want to sell to government | None |
| 2 | **Specify and advertise.** The municipality writes the specification (items, quantities, delivery points) and advertises the tender on eTender and its own website. Smaller purchases use requests for quotations instead. | Bid specification committee, SCM unit | **Preparation (recommended):** include the **TenderLens pricing schedule template** in the tender documents (items and quantities filled in, prices blank), and require an electronic copy with the bid. |
| 3 | **Bid.** CSD-registered companies submit bids on the standard SBD forms, including the **pricing schedule** (SBD 3.1: unit prices, delivered, VAT-inclusive). Many bids are still paper; larger tenders often also require an electronic copy of the price list. | Bidders | Bidders fill in the template and return it with the signed paper copy. |
| 4 | **Evaluate.** The committee checks compliance and sometimes functionality, then scores price (80 or 90 points) plus preference points (20 or 10). Bid prices can be negotiated or questioned if they are not market-related. | **Bid evaluation committee** | **Here.** TenderLens checks each line of a bid's pricing schedule against market prices, flags lines above a fair range, and drafts a clarification request. |
| 5 | **Adjudicate and award.** A separate committee reviews the evaluation report and awards the contract. | Bid adjudication committee | Indirect: TenderLens's evidence report goes in the file it reviews and can be verified by fingerprint. |
| 6 | **Deliver, pay, audit.** Goods are delivered and paid for; auditors (internal audit, AGSA) review later. | Supplier, finance, auditors | Indirect: auditors can verify a report or re-run the check on the original bid. |

**In one sentence:** TenderLens is used **at step 4, by the bid evaluation committee, after bids close and before the award**, to test whether the bid prices are market-related.

**Two kinds of "supplier", which must never be confused in copy or UI:**
- **Bidders** (e.g. "Goldline Projects"): CSD-registered companies competing for the tender. TenderLens checks **their** prices. They are never contacted by TenderLens.
- **Market suppliers** (e.g. "Bulkline Wholesale"): ordinary shops and wholesalers that publish an agentic website. They are **price sources only**: not bidding, and not needing government registration. Bidders often buy from shops like these and resell to government; a fair markup is normal, and TenderLens catches markups well beyond it.

**Who needs the link (real use).** In the hackathon the site is public, as the rules require, and judges get the link from the submission.

| Who | Why | Screens |
|---|---|---|
| Bid evaluation committee members | Run the check during evaluation | Check a bid, results, report |
| Procurement (SCM) officers | Prepare the committee's pack | Same |
| Adjudication committee | Confirm the evaluation report wasn't altered | Verify a report |
| Internal auditors, AGSA | Verify reports or re-run checks later | Verify, check a bid |

- **Market suppliers** don't need it: TenderLens's agent calls their sites.
- **Bidders** don't need it: clarification requests reach them through the committee's normal channel.
- **If bidders use it anyway**, pricing inside the fair range is simply fair pricing.
- **The real gaming risk** is a fake market supplier site with high prices pushing the range up. It's mitigated by a closed, approved list of market suppliers (spec `peer_policy: closed` plus the start-screen list), and any exclusion is printed on the report. In real use, the municipality chooses the list.

**What TenderLens does not do:**
- Score bids, apply preference points, check compliance documents, or recommend who wins.
- Contact bidders. The clarification request is a draft that the committee sends through its normal channel.
- Replace the committee's judgement, or prove wrongdoing.

## Core experience
1. The user opens TenderLens. **First visit (empty state):**
   - A "Before you start" box lists what they need from the bid documents: tender number and delivery town, bidder name, and **the bidder's pricing schedule file** (the electronic copy submitted with the bid). It also links to the **pricing schedule template for tender documents**, for municipalities issuing new tenders.
   - A link offers "Try it with a sample bid".
   - They enter **tender number** (required), **municipality/department** (optional), **delivery town** (required; market suppliers quote delivery to it) and **bidder name** (required).
   - They upload **the bidder's pricing schedule file**: the TenderLens template the municipality issued, completed by the bidder, so there's no retyping.
     - The template's top fields (`tender_number`, `bidder_name`, `delivery_town`) prefill the details, followed by one row per line: `line, description, quantity, unit, unit_price_incl_vat`.
     - Format is CSV first (Excel can save as CSV). Direct .xlsx reading is a stretch goal, since it needs a bundled library.
     - Paper-only bids have no file: the user copies the lines from the signed schedule into the template.
   - They must tick **"I have checked that this file matches the bidder's signed pricing schedule"**. The signed paper copy is the legal version, and the fingerprint records exactly which file was checked.
   - "Start price check" stays disabled, with a checklist, until the required items are in.
   - Alternatively, they pick one of two bundled sample bids.
2. The user starts the check. TenderLens asks four market supplier agentic sites for prices. Each request shows a permission card with exactly what is sent: **item descriptions, quantities and the delivery town only**. It never includes the bidder's name, bid prices or tender number.
3. Each market supplier's agent matches each description to its own catalogue and returns the matched product, its specification, the unit price at that quantity, and the delivery charge to the town.
4. Fixed code (not the model) calculates a fair range per line and rates it. The user can see each supplier match.
5. The user gets an **evidence report** for the committee file and a **draft clarification request** to the bidder asking them to explain the flagged lines. Exporting either requires the user's approval.

## Fair-range rule (deterministic)
- **Comparison basis:** bid prices are delivered and VAT-inclusive (SBD 3.1 convention; verify the form text during planning). The comparison is like-for-like: supplier unit price + supplier delivery charge to the town (spread per unit) + VAT.
- **Bottom of range:** the lowest comparable supplier price at the bid quantity.
- **Top of range:** the median comparable supplier price + allowances for small quantities and government payment delays. Allowances are visible and adjustable, with stated defaults.
- **Ratings:**
  - 🟢 Within range.
  - 🟠 Above range by up to 25%: "ask for an explanation".
  - 🔴 More than 25% above range: "significantly above, explanation required".
  - ⚪ Not checked: no confident comparable product, so it is never guessed.

## Sites (all fictional, each a separate origin)
- **TenderLens:** the buyer-side Bid Desk, the main product.
- **Four supplier sites.** Each is a small browsable catalogue with its own agent:
  - National wholesaler: cheap in bulk, charges for delivery.
  - Local hardware store: pricier, free local delivery.
  - Online retailer: mid price, delivery fees.
  - Hygiene products distributor: specialist range.

## Demo data
- **Tender:** a fictional "Umzimvelo Local Municipality" tender for clinic and depot cleaning, hygiene and protective supplies, about 20 lines (buckets, mops, gloves, masks, sanitiser, refuse bags...).
- **Bid A:** fairly priced, almost all green. It shows the tool doesn't cry wolf.
- **Bid B:** the headline bucket line far above range, 2 other reds, 2 ambers, 1 not checked, the rest green.

## Wording and safety
- Never say "inflated", "corrupt" or "fraud". Say "above the fair range" and "explanation required".
- Every report carries a note: "Decision support only; the committee decides. Prices come from sample suppliers in this demo."
- All organisations are clearly fictional. No real companies, municipalities, coat of arms or Treasury logos.
- Bid data is never stored on our servers. Bidder name and tender number never go to the AI model (code inserts them into the letter and report); item lines and prices do, so the agent can explain results. The screens say this honestly (Ryan's decision, 2026-12-07).

## Tamper-evident reports (added 2026-12-07)
TenderLens can't stop a dishonest committee member, because it runs in their own browser. It makes manipulation visible instead:
- **Changed settings are printed.** Any allowance moved away from the policy default is shown on the report, with a required reason (e.g. "Payment-delay allowance changed from 10% to 60%. Reason: ...").
- **Excluded suppliers are printed.** Unticking a supplier needs a reason, and the report shows it.
- **Fingerprint.** Every report carries a short code (e.g. `TL-7F3A-92C1-B04E`). It's a SHA-256 hash, computed in the browser (Web Crypto), of the bid file, settings and supplier replies.
- **Check record.** The export includes a check record (.json) with those inputs.
- **Verify a report.** A screen where anyone (committee, adjudication, auditor) pastes the fingerprint and loads the check record. It confirms a match, or lists what differs: a changed bid price, changed settings, excluded suppliers.
- **Limit, stated honestly:** a fingerprint proves the report wasn't altered after the check, not that the bid itself is genuine. Real prevention (multiple members, adjudication, server-side audit logs) stays outside this version.

## Access and models
- A publisher-funded model proxy with a hard spend cap, so judges can test without a key. The cap amount needs Ryan's approval during planning.
- Bring-your-own-key settings as a fallback, with the spec-required router, model and key fields and a delete option.

## Devices
- Desktop and laptop first. It also works on a tablet. Phones get read-only support.

## Demo video outline (under 2 min)
1. **0:00-0:20:** Ryan on the problem: the AGSA's R40bn and the R552 goggles.
2. **0:20-1:20:** Load Bid B. Permission cards appear, lines turn green, amber and red, and the bucket evidence is opened.
3. **1:20-1:45:** The agent drafts the clarification request, and the user approves the export.
4. **1:45-2:00:** How it's built on the open agentic web and why it matters.

## Out of scope (v1)
- PDF upload *(stretch)*
- Comparing several bids against each other *(stretch)*
- Other agents calling TenderLens *(stretch: a read-only reference price check)*
- Live real-world prices and real eTender data
- Accounts and saved history
- Real organisations and logos
- Languages other than English

## Open items for planning
- Proxy host and spend cap (needs Ryan's approval).
- Verify the SBD 3.1 delivery and VAT wording.
- Test whether code can read peer replies directly, or whether the model must copy prices into the calculation.
- Re-check the spec repo for the promised validation script before submission.
- Design: Claude proposes a full design (Ryan's choice for this project); once agreed it becomes DESIGN.md.
