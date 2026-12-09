# TenderLens v1 (hackathon entry)
Status: in-progress
Branch: feature/tenderlens-v1

## Goal
Ship TenderLens as a conforming open agentic website by **21 Dec 2026**. A bid evaluation committee member loads a bidder's pricing schedule. TenderLens's agent asks four market supplier agentic sites for delivered prices. Fixed rules rate every line against a fair range. The user gets an evidence report, a draft clarification request, and a tamper-evident fingerprint.

22 Dec–10 Jan is for fixes, the video and submission.

Sources of truth: [brief](../brief.md) · [DESIGN.md](../../DESIGN.md) · [research](../research/tender-price-checker-research.md) · ADRs below.

## Scope
### In
- **TenderLens buyer site:**
  - `index.html`, a single page with views: 0 first visit, 1 check a bid, 2 permission cards and progress, 3 results, 4 report and clarification, 5 AI model settings. Views share the in-memory engine, trace and consent state.
  - `verify.html` (8), `how-it-works.html` (6) and `conformance.html` (Stage-1 evidence).
- **Four market supplier agentic sites** from one template (screen 7):
  - Bulkline Wholesale `bulkline_quotes`, Umzimvelo Hardware `umzimvelo_hardware_quotes`, Cartwheel Online `cartwheel_quotes`, Halo Hygiene Distributors `halo_hygiene_quotes`.
  - Each has a catalogue, delivery rules and a quotes agent; `quote_items` is shared to TenderLens (bridge) and also local for the supplier's own chat.
- **Demo data:** fictional Umzimvelo tender, Bid A (fair) and Bid B (problem bid) with golden expected results taken from the design, and the CSV pricing schedule template.
- **Deterministic logic:** CSV parsing and validation, request format, supplier matching and pricing, fair-range rating, letter line rendering, canonical fingerprint and verification.
- **Publisher-funded proxy:** a Cloudflare Worker with a $5/day and $20 total cap, per-visitor limits, an Origin check and a `/usage` endpoint, with BYOK as the fallback.
- **Testing:** unit tests, template agent tests, Playwright e2e across five local origins through the real Worker with a role-based scripted model, ESLint and type checks.
- **Deploy and docs:** environment builds, deploy scripts (staging = Pages previews, production with Ryan's OK), README, submission description, video script.

### Out
PDF/.xlsx upload, comparing several bids, other agents calling TenderLens, live real prices and eTender data, accounts and saved history, real organisations or logos, non-English, supplier starter kit, manual quotes, Treasury reference prices.

## Decisions
**Stack and runtime**
- Plain HTML/CSS/ES modules, no framework. Sources live in `sites/`; `scripts/build-env.mjs` generates self-contained `dist/<env>/<site>/` (local | staging | production) with that environment's origins substituted. Each site gets a frozen runtime copy (agentic-web e648b7e). **Never edit `runtime/`**: wrap it, don't patch it.
- **Agent build:**
  - **Author:** `<net>.hocon`, `agent-manifest.json`, `links.json`, `site-actions.js` and `bridge/bridge-actions.js`.
  - **Generate:** `build_network.mjs`, run per environment inside `dist/`.
  - **Verify:** `--check`, `check_partner.mjs` and the template `node --test` suite.
- **Local origins:** `http://localhost:<port>`, one port per site plus the router and Worker (only loopback http passes `build_network`).

**Agent flow**
- **Price capture:** a tap on `engine.actions.execute` captures the raw `quote_items` receipts ([ADR 0001](../decisions/0001-capture-supplier-replies-via-action-tap.md)). The tap is active only during a price-check run (keyed by run id, cleared on a new check). It accepts only `status:"succeeded"`, an included supplier origin and a schema-valid result.
- **Request format:** shared `request-format.js`. TenderLens builds a fixed text request (lines, descriptions, quantities, delivery town only). `quote_items` input is `{request_text}`; the supplier bridge parses it. `compute_fair_range` requires the captured `request_text` to **equal** the expected text exactly, or the supplier is marked "couldn't read reply".
- **Two turns, both started by page buttons:**
  - **Turn 1, "Start price check":** `get_supplier_request`, then 4 parallel asker agents (one peer call each), then `compute_fair_range` (changed 8 Dec in 5.1).
  - **Turn 2, "Draft clarification request":** `report_writer`.
  - Turns start via `#ns-input`/`#ns-send`, only when `.ns-inputbar` has no `data-turn-active`; completion is detected from `boot().trace` run events.
  - ~~2+2 split fallback~~ removed in 5.1 (it did not work and is no longer needed).
- **Consent before the turn:**
  - The page computes the request text itself and shows the DESIGN permission cards (full payload; Allow / Always / Decline) per included supplier **before** Turn 1, so reading time doesn't count against the runtime's 90 s turn deadline.
  - A custom `engine.onConsent`, set after `boot()` resolves, returns the stored choice only when `info.peerOrigin` and `info.requestText` exactly match an approved card. Otherwise it shows the live card. Excluded suppliers are auto-declined with no card.
  - "Forget always-allow choices" clears the stored choices.
- **Extra turns** ("Ask about this bid", "Explain line N", "More formal", "Only significant lines") use a `get_results` read action. They're cuttable (see cut list).

**Site actions (spec §3.1)**
- `load_schedule` read · `get_supplier_request` read · `compute_fair_range` read · `get_results` read · `build_report` **read** (builds the draft in page state).
- `export_files` **irreversible**, with a custom `onActionConfirm` showing origin, action and **full arguments**. One file per call; chat exports one file per request.
- **No `write` actions:** the runtime doesn't confirm writes.
- The report screen's approval box has one button per file ("Save report (PDF)", "Download clarification request", "Download check record"), each a direct user action calling the same export code without the model. One click or approval starts at most one download, because Chrome blocks a second download from the same click (seen on staging); `export_files` takes exactly one file per call.

**Privacy (Ryan's decision)**
- Bidder name and tender number **never enter model context**. Code inserts them into the letter and report.
- Item lines, prices and results do go to the AI model, so it can explain them.
- **Copy (replacing "never leaves your browser"):** "Never stored on our servers. The AI model sees item lines and prices to explain them, never the bidder name or tender number." Update DESIGN.md and screens accordingly.

**Letter and wording**
- Code renders the letter's addressee, line list and prices. The model writes only the neutral prose paragraphs.
- A code-level banned-words filter ("inflated", "corrupt", "fraud" and variants) fails closed on model output. Unit tests plus a repo grep test cover UI copy, "market supplier" wording and the banned words.
- Our activity log says "Market supplier calls" (runtime-internal labels may differ).

**Money and rules (integer maths, half-up rounding)**
- **Money:** cents everywhere. VAT 15%. Allowances and thresholds are stored as basis points.
- **Delivery:** each line is priced as a stand-alone order. `deliveryPerUnitCents = roundHalfUp(deliveryCents / qty)`.
- **Delivered price:** `deliveredInclVatCents = roundHalfUp((unitExclVat + deliveryPerUnit) × 115 / 100)`.
- **Comparable prices:** `exact` or `close` matches from included suppliers, minus excluded matches. Fewer than 2 means "Not checked".
- **Range:** bottom = minimum. Top = the median × (1 + payment delay 10% + handling 5% + small-order 10% if qty < 20), computed from the unrounded median and rounded once. For an even count: `roundHalfUp((a+b) × (10000+allowanceBp) / 20000)`.
- **Rating:**
  - Bid ≤ top: Within range.
  - Bid ≤ top × (1 + threshold, 25% default): Above range.
  - Otherwise: Significantly above.
- **Figures shown:**
  - % above = `round((bid/top − 1) × 100)`.
  - Amount above = (bid − top) × qty.
  - Header % = total above ÷ bid total.
- **Matching:** deterministic keyword and attribute matching in the shared quote engine, returning `exact`, `close` or `none`.

**Tamper evidence**
- **Check record:** canonical JSON (sorted keys, NFC, integer cents and basis points, fixed order, injected timestamp). Contents:
  - tender, schedule lines and bid file SHA-256;
  - settings vs policy, with a reason per change;
  - excluded suppliers and excluded matches, each with a reason;
  - the receipts.
- **Fingerprint:** `TL-` + 12 hex digits for display; the full SHA-256 is printed in the report annex.
- **Verify inputs:** fingerprint (short or full) + check record + optional original bid CSV.
  - Hash match: "Matches", plus the recorded changes and exclusions.
  - Mismatch: "Does not match". With a bid CSV, it also lists the line and price differences.
- **Stated limitation:** the 48-bit display code isn't collision-proof; use the full hash for disputes.

**Hosting and model** ([ADR 0002](../decisions/0002-cloudflare-hosting-and-publisher-funded-proxy.md))
- **Hosting:** Cloudflare Pages ×5 plus the Worker proxy. Default model `alibaba/qwen3-30b-a3b-instruct-2507` via Otari (changed 8 Dec with Ryan, see Log).
- **Supplier manifests:** use the same publisher-funded proxy and Otari `byok_router`. The proxy CORS list holds the 5 origins.
- **Proxy hardening:**
  - Origin allow-list, model allow-list, `max_tokens` cap, body cap.
  - Caps: $5/day, $20 total, per-IP hourly and daily.
  - 429 responses are always `Content-Type: text/plain`.
  - `GET /usage` (CORS) feeds the usage bar.
  - A log-based spend alert, plus a documented top-up step that needs Ryan's approval.
  - The IP-hash salt is a Worker secret.

**Security headers and fonts**
- **CSP via `_headers`:**
  - `script-src 'self'` and `style-src 'self' 'unsafe-inline'` (the runtime injects styles).
  - `connect-src`: self, proxy, Otari and supplier origins. `frame-src`: supplier origins (bridge).
  - Trusted Types `agentify-website`: our HTML goes through the runtime's `trustedHtml` (same module URL) or DOM APIs.
  - No frame-blocking on supplier `bridge/`.
  - CORS `*` on all public agent JSON.
  - The sandbox-worker CSP as documented.
- **Fonts:** self-hosted woff2 (OFL).

## Interface contracts (frozen before Phase 2/3 dispatch)
- **Request text** (`shared/request-format.js`, owned by 2.1):
  ```
  TENDERLENS-QUOTE/1
  town: <delivery town>
  <line>|<quantity>|<description>
  ```
  This format plus `formatRequest()` and `parseRequest()` are used by TenderLens and every supplier bridge.
- **Receipt** (`quote_items` result):
  ```
  {format:'TENDERLENS-QUOTE/1', supplierId, town, request_text, noDeliveryReason, items:[{line, match:'exact'|'close'|'none', sku, productName, spec, unitPriceExclVatCents, deliveryCents, deliveryPerUnitCents, deliveredInclVatCents}]}
  ```
  `noDeliveryReason` (added 7 Dec in 2.1) is `null` when the supplier delivers to the town; otherwise every item is `none` with null prices. `none` items have null `sku`, `productName`, `spec` and price fields. `parseRequest` is strict (no CRLF or trailing newline), so the bridge must turn a `RequestFormatError` into a readable error.
- **State** (`sites/tenderlens/js/state.js`, owned by 2.5): `tender`, `schedule` (with `fileName`, `fileSha256`, `lines` in cents), `settings` (bp values, plus `changes[]` with reasons), `suppliers[]` (included, `excludeReason`), `excludedMatches[]`, `consent` (`approvals` per origin), `run` (`id`, `status`), `receipts{origin}`, `results`, `reportDraft`, `checkRecord`, `fingerprint`. Includes JSDoc types and subscribe/notify.
- **DOM contract for `index.html`** (owned by 3.3a, consumed by 3.2 and 3.3b):
  - `#agent-app` boot root containing `[data-ns-slot=header|chat|agents|settings]`;
  - `#view-*` containers (first-visit, check, progress, results, report, settings);
  - `#consent-root` (permission card mount);
  - `#activity-log`;
  - custom events `tl:start-check` and `tl:draft-request` (UI → agent layer), and `tl:run-status` (agent layer → UI).
- **File names (hashed, printed in Integrity):** `bid_A_thandeka.csv`, `bid_B_goldline.csv`, `pricing_schedule_template.csv`.

## Prerequisites (Ryan)
- [x] **Phase 1:** create the Otari account and a key with ≤ $5 limit. Put it only in `proxy/.dev.vars` (gitignored); the browser never sees it during tests.
- [x] **Phase 1:** create a free Cloudflare account; I then create the 5 Pages projects and reserve the Worker name (empty projects, not a deploy). Approve **one staging deploy of the spike** to prove headers, CORS, CSP and HTTPS early.
- [ ] **Phase 5:** create the public GitHub repo `tenderlens` (Ryan pushes). Approve the production deploy and setting secrets (explicit OK each time). Monitor spend during judging (11–18 Jan).

## Tasks
### Phase 1a — Scaffold (8 Dec)
- [x] **1.1 Repo scaffold, tooling and environment builds** — agent: implementer · files: `package.json`, `package-lock.json`, `.gitignore`, `.nvmrc`, `eslint.config.js`, `jsconfig.json`, `playwright.config.js`, `LICENSE`, `README.md` (skeleton), `vendor/agentic-web/**`, `scripts/{serve-all.mjs,build-env.mjs,copy-assets.mjs,deploy.mjs}`, `config/environments.json`, `docs/deploy.md`
  - `git init` and branch (done by the coordinator first).
  - Dev deps: playwright, eslint, @eslint/js, globals, typescript, wrangler, @axe-core/playwright (all permissive).
  - Lint and typecheck exclude `vendor/`, `**/runtime/` and `dist/`.
  - `copy-assets` is the single owner of all copies (runtime ×5, quote engine plus request format plus catalogue into each supplier, samples into TenderLens).
  - `build-env` writes `dist/<env>/` with origins and router URLs substituted, then runs `build_network` per site.
  - `serve-all` serves a `dist/local` site per localhost port, applying `_headers`, with `no-store`.
  - `deploy.mjs` targets staging (Pages preview) or production. It only runs on Ryan's command or with his approval.
  - `.gitignore` covers `**/.dev.vars`, `.wrangler/`, `dist/`, `test-results/`, `playwright-report/`.
  - npm scripts: `lint`, `typecheck`, `test:unit`, `test:agents`, `test:e2e`, `build:local`, `check`.

### Phase 1b — Data and critical-path proof (8–10 Dec)
- [x] **1.2 Demo data and golden expected results** — agent: implementer · files: `data/catalogues/*.json`, `data/bids/bid_A_thandeka.csv`, `data/bids/bid_B_goldline.csv`, `data/template/pricing_schedule_template.csv`, `data/expected/{bid-a,bid-b}.json`, `data/README.md`
  - **Expected values are copied from the design first:** every Bid B line's bid, range, %, amount above and rating; totals R400,355.00 and R129,474.80; the bucket evidence row; Bid A total R331,870.00.
  - **Then the catalogues are built to reproduce them** under the Decisions rules:
    - coverage Bulkline 19, Umzimvelo Hardware 17, Cartwheel 18, Halo 16 (sharps container in none);
    - delivery: Bulkline R450 ≤300 km, Umzimvelo free local, Cartwheel R890, Halo R650.
  - Includes a hand-computed check sheet in `data/README.md`.
- [x] **1.3 Critical-path spike (throwaway)** — agent: implementer · files: `spikes/critical-path/**`
  - **Setup:** a minimal TenderLens and one supplier on two localhost ports with the vendored runtime.
  - **Prove (the gate for Phase 3):**
    - (a) peer call with a bridge `quote_items` read;
    - (b) the tap captures the raw receipt;
    - (c) pre-collected consent plus the custom `onConsent` (full text);
    - (d) the button starts a turn and the trace detects completion;
    - (e) the flow works with a role-based scripted router **and** the real Otari model via the local Worker stub (key server-side only);
    - (f) 4 suppliers finish within 90 s, with tokens per check recorded;
    - (g) a strict CSP plus Trusted Types work with the runtime and bridge iframe;
    - (h) a download inside an irreversible action after confirm works (or the fallback is confirmed);
    - (i) the staging deploy on `*.pages.dev` works (with Ryan's OK).
  - Write `FINDINGS.md`, with a secrets scan before commit. If (f) fails, test the two-turn split and one alternative model, and record the cost.

### Phase 2a — Deterministic core and proxy (10–12 Dec)
- [x] **2.1 Request format and quote engine** — agent: implementer · files: `shared/request-format.js`, `shared/quote-engine.js`, `tests/unit/{request-format,quote-engine}.test.mjs`
  - Formats and parses per the contract; matching and pricing follow the rounding rules.
  - Tests include the Cartwheel R890/120 case (R50.51).
- [x] **2.2 CSV parser and validator** — agent: implementer · files: `sites/tenderlens/js/csv.js`, `tests/unit/csv.test.mjs`
  - Template top fields, then rows. Rand values are parsed to cents.
  - Line-numbered errors: missing column, bad number, empty file, more than 200 lines. Handles BOM and Excel quirks.
- [x] **2.3 Fair-range engine** — agent: implementer · files: `sites/tenderlens/js/fair-range.js`, `sites/tenderlens/js/policy.js`, `tests/unit/fair-range.test.mjs`, `tests/fixtures/receipts-bid-b.json`
  - Implements the rules in Decisions, tested against **fixture receipts**.
  - Covers small-order, exclusions, excluded matches, the threshold change, fewer than 2 comparables, and the bucket numbers.
- [x] **2.4 Fingerprint and verify** — agent: implementer · files: `sites/tenderlens/js/fingerprint.js`, `tests/unit/fingerprint.test.mjs`
  - Canonical JSON, SHA-256 (explicit error without `crypto.subtle`), short and full codes, golden vector (injected timestamp).
  - `verify()` and `diffWithBidFile()` per Decisions.
- [x] **2.5 State store** — agent: implementer · files: `sites/tenderlens/js/state.js`, `tests/unit/state.test.mjs`
  - Implements the State contract with JSDoc types.
- [x] **2.6 Publisher-funded proxy** — agent: implementer · files: `proxy/src/{index.js,budget-do.js}`, `proxy/wrangler.toml`, `proxy/.dev.vars.example`, `proxy/test/*.test.mjs`, `proxy/README.md`
  - Implements ADR-0002 plus the hardening in Decisions: no-auth POST, server key, streaming, CORS on all responses, Origin and model allow-lists, `max_tokens` and body caps, `include_usage`, Durable Object reserve-then-reconcile caps, per-IP limits, text/plain 429, `GET /usage`, salted-hash logs, spend alert log line.
  - Tests use a mocked upstream.

### Phase 2b — Core integration (12 Dec)
- [x] **2.7 Golden pipeline test** — agent: implementer · files: `tests/unit/pipeline-golden.test.mjs`, plus code fixes inside the 2.x files where needed
  - The pipeline: CSV → request text → quote engine × 4 catalogues → fair range → record, which must equal `data/expected/*.json`, with a stable fingerprint.

### Phase 3 — Sites (12–17 Dec; needs the 1.3 gate)
- [x] **3.1 Market supplier sites ×4** — agent: implementer · files: `sites/suppliers/**`
  - **One template, four instances:**
    - `index.html` per the DESIGN supplier template and brand colour;
    - `site.js`;
    - `site-actions.js` with a **local** `quote_items` for the supplier's own chat;
    - `bridge/bridge-actions.js` with `quote_items` as read, `availability:'bridge'`, input `{request_text}`, and `callerOrigins` = TenderLens origin (from env);
    - `<net>.hocon`: one quotes agent that calls `website_quote_items` once with the verbatim request and replies in one sentence without restating numbers;
    - manifest with the proxy router and Otari BYOK, `links.json`, `_headers`, fonts;
    - catalogue served same-origin.
  - **Verification:** all 4 pass `--check`, template tests and `check_partner` locally.
- [x] **3.2 TenderLens agent layer** — agent: implementer · files: `sites/tenderlens/{tender_lens.hocon,agent-manifest.json,links.json,site-actions.js,site.js}`, `sites/tenderlens/js/agent/{tap.js,consent.js,turns.js,activity.js,letter.js,wording.js}`, `sites/tenderlens/tests/**`, `tests/unit/{letter,wording}.test.mjs`
  - **Agents:** `bid_checker` and `report_writer`, with `link_labels`, `allowed_peers` for the 4 suppliers, `peer_policy: closed`, and the router config.
  - **Site actions** as listed in Decisions.
  - **Turn and consent machinery:** the scoped tap, pre-collected consent plus `onConsent` (set after boot), auto-decline of excluded suppliers, two-turn orchestration (the 2+2 split behind a flag), a 120 s watchdog, and the activity log from the trace.
  - **Letter and wording:** `letter.js` renders the code-built parts; `wording.js` is the banned-words filter (fail closed).
  - **Errors:** declined supplier, args mismatch, malformed reply, 429 text with a "use your own key" link, missing receipts.
- [x] **3.3a TenderLens UI: shell and screens 0–3** — agent: implementer · files: `sites/tenderlens/index.html`, `sites/tenderlens/_headers`, `sites/tenderlens/css/{tokens.css,app.css}`, `sites/tenderlens/fonts/**`, `sites/tenderlens/js/ui/{shell.js,first-visit.js,check.js,consent-card.js,progress.js,results.js}`
  - Implements the DOM contract and DESIGN tokens and components: header, step sections, gating checklist, "matches signed schedule" tick-box, reasons for changes and exclusions, threshold setting, permission card markup (consumed by `consent.js`), progress list, summary cards, filter pills, line table, evidence panel with "Exclude a match" plus reason, and the agent panel hosting the runtime slots.
  - Updated privacy copy. Responsive, WCAG AA.
- [x] **3.3b TenderLens UI: report, settings, verify, how it works** — agent: implementer · files: `sites/tenderlens/verify.html`, `sites/tenderlens/how-it-works.html`, `sites/tenderlens/css/{report.css,print.css,pages.css}`, `sites/tenderlens/js/ui/{report-view.js,settings-view.js,verify-page.js}`
  - **Report view:** Summary, table, Method (delivery rule stated), Limitations, Integrity (full hash in Annex), Annex A (market supplier evidence per line), letter preview, approval box (direct export).
  - **Settings view:** our site-paid card and usage bar (`/usage`) above the restyled runtime `settings` slot, plus the activity panel and "Forget always-allow choices".
  - **Verify page** per Decisions.
  - **How it works:** figures re-checked against the research sources.
  - Print stylesheet. Uses `tokens.css` read-only.

### Phase 4a — Integration and conformance (17–19 Dec)
- [x] **4.1 Role-based scripted router and e2e** — agent: implementer · files: `tests/mock-router/**`, `tests/e2e/**`
  - **Router:** OpenAI-compatible, role detection from the tools offered (caller vs supplier), builds `quote_items` arguments from the request, serves `/v1/models` with `alibaba/qwen3.8-flash`.
  - **E2E runs through the real Worker** (`wrangler dev`, upstream = router) across the 5 origins.
  - **Flows covered:**
    - first-visit gating; CSV errors;
    - the Bid B happy path equal to golden values, with the evidence panel and fingerprint;
    - Bid A;
    - consent cards found by supplier name, whose text has no bidder name, prices or tender number;
    - decline → "declined, not used" and recomputation;
    - an excluded supplier receives no request;
    - a changed allowance or threshold plus an excluded match shown with reasons on the report;
    - draft request, approval and downloads (`waitForEvent('download')`);
    - verify matches, mismatches, and the bid-file diff;
    - the 429 text via the publisher-funded path;
    - a BYOK path;
    - no Authorization or key sent to supplier origins;
    - no `securitypolicyviolation`;
    - fingerprint parity in the browser;
    - a keyboard-only main flow and an axe scan.
  - Trace, video and storageState are off by default.
- [x] **4.2 Conformance page and evidence** — agent: implementer · files: `sites/tenderlens/conformance.html`, `sites/tenderlens/conformance/**`, `sites/suppliers/bulkline/conformance/**` (second-origin fixtures), `docs/conformance.md`, `tests/conformance/**`, `scripts/check-conformance.mjs`
  - **In-browser demonstrations of the spec §6 checks:**
    - valid multi-agent network;
    - internal agent plus a site action;
    - an exact named network from a second origin after approval;
    - the key never reaches the peer;
    - private context absent unless named;
    - visible errors for an invalid network, a cycle (a second-origin fixture), over-budget and a denied origin.
  - The fixtures are excluded from `--check`. `docs/conformance.md` maps every spec MUST to its evidence.

### Phase 4b — Fixes (19–20 Dec)
- [x] **4.3 Fix pass** — agent: implementer (one agent; the coordinator assigns the failing items) · files: whichever 3.x/4.x files the failures point to, with no parallel tasks in this phase
  - Make the full `/quality-check` green.

### Phase 5 — Real model, deploy and docs (20–21 Dec)
- [x] **5.1 Real-model tuning run** — agent: implementer · files: `sites/tenderlens/tender_lens.hocon` and `sites/suppliers/*/*.hocon` (instructions only; keep the `partner_rules` phrase), `spikes/model-runs/RESULTS.md`
  - 10 checks per bid with the real model via the local Worker (key server-side).
  - Measure success, latency, tokens and cost. Target ≥ 9/10.
- [x] **5.2 README, submission text, video script** — agent: general · files: `README.md`, `docs/submission/{description.md,video-script.md,screenshots.md}`
  - Features, use of the spec, the impact case (verified AGSA figures), limitations, the privacy statement, a 2-minute script and a screenshot list.
- [x] **5.3 Staging, then production deploy** (coordinator, after 5.1 and with Ryan's explicit OK): staging preview, then a smoke test (`check_partner` on all suppliers, one real Bid B run, 429 test, header and CSP check), then production, then the same smoke test.

### Cut list if late (in order)
1. Extra chat buttons and turns
2. Usage bar and `/usage`
3. How-it-works polish
4. Verify bid-file diff (keep match / no match)
5. Axe scan (keep the manual keyboard pass)
6. Per-IP limits (keep the global caps)
7. Bid A polish

**Never cut:** the Stage-1 items and `docs/conformance.md`, the Bid B flow, consent, export confirmation, the fingerprint, the privacy copy.

## Test plan
- **Unit (`test:unit`, node --test):** request format, quote engine (incl. rounding cases), CSV, fair range (fixture receipts, small-order, exclusions), fingerprint (golden vector, verify, diff), state, letter, banned words, a copy grep test, the proxy (mocked upstream), and the 2.7 golden pipeline.
- **Agent tests (`test:agents`):** template runtime tests per site with `ScriptedModel`.
- **Conformance:** `scripts/check-conformance.mjs` (`build_network --check` plus `check_partner` for all 5 sites) and the conformance page (4.2).
- **E2E (`test:e2e`):** Playwright across 5 origins through the real Worker with the role-based scripted router (4.1). The critical flows are:
  - **Permissions:** consent and exclusion.
  - **Data writes:** export confirmation and downloads.
  - **Integrity:** tamper and verify.
  - **Budget:** the 429 path.
  - **Secrets:** no key reaches a peer.
  - **CSP:** no violations.
  - **Accessibility:** a keyboard and axe pass.
- **Quality gate:** `/quality-check` after each phase.
- **Run the app:** `serve-all` with a real model after Phases 3 and 4b; the real-model run in 5.1; post-deploy smoke tests in 5.3.
- **Tooling:** full testing set up in 1.1, as agreed with Ryan.

## Release safety
Public deploys and secrets happen only with Ryan's explicit approval (spike staging in Phase 1b; production in 5.3).
- **Backup:** everything is in git. There's no user data (checks run in the visitor's browser). The Otari key and IP salt exist only as Worker secrets and in gitignored `.dev.vars`.
- **Rollback plan:** Pages keeps every deployment, so roll back per project in the dashboard or by redeploying the previous commit's `dist/production`. Roll the Worker back with `wrangler rollback`.
- **Recovery steps:** for a leaked key or spend spike, revoke the Otari key, set a new secret, and lower the caps. Visitors use BYOK meanwhile. If the budget runs out during judging, a top-up needs Ryan's approval.
- **Post-release verification:** the 5.3 smoke list, plus spend monitoring through 18 Jan.
- **Secrets hygiene:** keys never touch the browser in tests (server-side only). Playwright trace and storage are off for real-key runs. Scan `spikes/**` before the repo goes public.

## Log

### 2026-12-07 — Phase 1a (1.1 scaffold)
- Git initialised; branch `feature/tenderlens-v1`. Runtime vendored at agentic-web `e648b7ec` (`vendor/agentic-web/`, see VENDORED.md).
- lint, typecheck, test:unit (0 tests), build:local (warns, no sites yet) all exit 0. Vendored suite 143/143.
- Coordinator decisions: local TenderLens origin is `http://127.0.0.1:8080` (others on `localhost`) so the runtime's per-host BYOK cookie never reaches supplier ports; generated copies under `sites/` are gitignored (copy-assets regenerates them, `vendor/` is the frozen copy); typecheck is opt-in via `// @ts-check`, enforced by an ESLint rule (checkJs drags in the runtime, ~1.8k errors); `@types/node` added; workerd/esbuild install scripts approved.
- Licence note: `@axe-core/playwright` is MPL-2.0 and wrangler pulls sharp (LGPL), both dev-only and unmodified.
- Review: no blockers; 5 should-fixes applied (secret dotfiles fail the build and are gitignored as `**/.dev.vars*`/`**/.env*`, byte-exact copies when no token, strict token regex, staging/production builds fail on anything missing, stale generated copies cleared). `npm run check` green after fixes.

### 2026-12-07 — Phase 1b (1.2 demo data)
- Catalogues, bids, template and expected results written; an independent recompute script passes 1,022 checks. Bid B matches the design: R400,355.00 total, R129,474.80 above range (32%), 3 significantly above / 2 above / 14 within / 1 not checked, plus the bucket row.
- Design discrepancies resolved (details in `data/README.md`). Downstream tasks must use these values:
  - **Bid A total is R272,977.50** (all 19 rated lines within range, 1 not checked). The design's R331,870.00 can't be reached with all lines within range (max R284,913.20). 3.3a must show R272,977.50 on the Start screen.
  - Bottom prices R57.99 / R103.99 / R148.99 (lines 7, 8, 18) instead of the design's R58 / R104 / R149, which no integer excl.-VAT price can produce.
  - Bulkline bulk prices for gloves, masks and sanitiser are R100.36 / R53.09 / R243.80 (3.1 supplier page shows these).
  - No demo line has qty < 20, so 2.3 tests small-order with fixture receipts only.
  - Catalogue items carry single and bulk (50+) prices; the receipt's `unitPriceExclVatCents` is the price applied at the line's quantity. Matching rule is documented in `data/README.md` (2.1 follows it). CSV columns: `line,description,quantity,unit,unit_price_incl_vat`; Excel "CSV UTF-8" bytes (BOM, CRLF). `.gitattributes` keeps CSVs byte-exact.

### 2026-12-07 — Phase 2a progress (2.1, 2.2, 2.3, 2.4 done)
- 2.1 request format + quote engine: 29 tests; reproduces every comparable in `data/expected`. Receipt gains `noDeliveryReason` (contract updated above).
- 2.2 CSV parser: 18 tests; returns `{ok, tender, lines}` or `{ok:false, errors:[{code,rowNumber,message}]}`; semicolon files and Windows-1252 supported; `|` in descriptions rejected; error messages never echo bidder name or tender number.
- 2.3 fair range: 40 tests; Bid B deep-equals expected. Adds `declinedOrigins` input and per-supplier statuses (`used|declined|excluded|could_not_read_reply|no_reply|no_delivery`). Trusts the supplier's delivered price (no recompute).
- 2.4 fingerprint: 26 tests; short code displayed `TL-XXXX-XXXX-XXXX` (12 hex, uppercase, per design); golden vector in the test. Receipts in the record are sorted by supplierId (not keyed by origin) so fingerprints don't change between environments.
- **Canonical shapes (coordinator decision; 2.7 aligns the finished modules):** schedule line `{line, description, quantity, unit, unitPriceInclVatCents}` as input everywhere (fair-range *output* keeps the expected-JSON names `qty`, `bidUnitCents`); settings keys = `DEFAULT_POLICY` names, `changes:[{setting, reason}]`; record diff = `{setting, policyValue, settingValue, reason}`; excluded suppliers `{supplierId, supplierName, reason}`; excluded matches `{line, supplierId, sku, reason}`.
- 2.5 state store: 57 tests; deep-frozen immutable state, run-id scoped receipts, stale-results flag, `selectModelSafeView` (no bidder name/tender number or free-text reasons), `selectDeclinedOrigins`. `npm run lint`, `typecheck` green; `test:unit` 192/192.
- Remaining shape alignment assigned to 2.7: fair-range takes the canonical schedule line and the state's Supplier `{id, name, origin, included, excludeReason}`; fingerprint's settings change adopts `{setting, policyValue, settingValue, reason}`.

### 2026-12-07 — 1.3 critical-path spike
- (a)–(h) PASS with the role-based scripted router (coordinator re-ran: 8 passed, 1 skipped). (e-real) and real latency in (f) BLOCKED on Ryan's `proxy/.dev.vars`; (i) staging deploy BLOCKED on Ryan's OK + `wrangler login`. Full findings and runtime API: `spikes/critical-path/FINDINGS.md`.
- **Plan adjustments adopted for Phase 3:**
  - Turn guard checks `.ns-inputbar[data-turn-active="true"]` (the attribute is always present).
  - Consent gate matches `new URL(origin).host === info.peerOrigin` (runtime passes a host) and returns only explicit "allow"/"decline"; "always" lives in TenderLens state, never in `engine.consent` (that would bypass the exact-text check). Forget also clears `engine.consent`.
  - Tap: origin from `plan[i].entry.base`, args from `plan[i].args` (runtime receipts carry neither); seed from `spikes/critical-path/sources/tenderlens/js/receipt-tap.js`.
  - The 90 s deadline is only checked when new calls start; 120 s watchdog stays the hard cap; the 2+2 split only if real latency > ~20 s per call. `maxRemoteCalls 4` means no retry/5th supplier per turn.
  - ~10.4k tokens per check (estimate, 5 lines).
  - Open: multi-file download prompt in real Chrome (manual check, or single-file export).
- Phase 3 gate: met for the scripted path; the real-model check runs as soon as the key is in place.

### 2026-12-07 — 2.6 proxy and 2.7 golden pipeline
- 2.6 proxy: security review found 2 blockers, both fixed. Upstream body is now built from a 15-field allow-list (the runtime sends only `model, messages, stream, tools, tool_choice`); non-function tools and non-text content parts get 400. Each visitor has a daily spend cap ($0.50 default), with IPv6 hashed per /64. Should-fixes also applied:
  - `wrangler.toml` top level is now local-only; production moved to `[env.production]`, and deploy always passes `--env`.
  - Upstream fetch uses `redirect: manual`; upstream must be https except loopback.
  - Spend reconciles to 0 only on 4xx refusals; 5xx and timeouts keep the worst case.
  - Visitor-facing errors are plain text; a test checks origin lists match `config/environments.json`.
  - 37 proxy tests.
- **Before any deploy:** confirm the Otari model ID and prices (placeholders now: $0.50 / $2.00 per M tokens), and the reasoning-control field (`UPSTREAM_REASONING_CONTROL_FIELDS`, off by default).
- 2.7: canonical shapes applied across fair-range and fingerprint (fingerprint golden vector re-pinned deliberately, `c7d05f7a…a74c`). Golden pipeline test: Bid A `755d9071…baa4`, Bid B `7731909e…dd35`, stable under receipt order; variant with exclusions and threshold change records all reasons. An excluded match now applies only if the SKU still matches; otherwise it is listed in `staleExcludedMatches`.
- `npm run lint`, `typecheck` green; `test:unit` 229/229.

### 2026-12-07 — Core review fixes, real model run
- Core review: no blockers; 8 should-fixes applied by 2.7's agent:
  - One receipt validator, used by both capture and range: price cap, exactly one item per line, town match, and the VAT/delivery rounding consistency check.
  - The check record keeps only usable receipts, sorts its exclusion lists and records declined suppliers.
  - VAT can't be changed.
  - CSV errors never echo cell values.
  - Run-scoped result setters `(runId, value)`.
  - `verify()` returns `untrustedRecordedData` on mismatch.
  - Hashes re-pinned: vector `810ffb1f…a906`, Bid A `73fd3ad0…53e7`, Bid B `8a385900…4e19`.
  - `test:unit` 244/244.
- **3.2/3.3b must use:** `computeFairRange({…, deliveryTown, receiptProblemsByOrigin: state.receiptProblems})`, `buildCheckRecord({…, supplierStatuses})`, `(runId, value)` setters, and `recordedData` / `untrustedRecordedData` from `verify()`.
- **1.3 (e-real)/(f-real) PASS** (Otari via local stub, key server-side): `alibaba/qwen3.8-flash` confirmed in `/models`. One check took 18.7 s with 4/4 receipts: 11 model calls, 12.9k prompt + 1.7k completion tokens, **≈ $0.0021**, slowest call 5.7 s. The 2+2 split is not needed.
  - The first attempt got a transient Otari 502 ("All upstream providers failed"); the retry passed. The real-model e2e and 5.1 should tolerate one transient 502.
  - Derived prices ≈ $0.113 / $0.382 per M tokens; the proxy is set to $0.15 / $0.50.
  - Risk for 5.1: in a bare probe, qwen3.8-flash described a tool call instead of making one. The real check did call tools correctly, but measure tool-call reliability in 5.1. Fallback: `alibaba/qwen3-235b-a22b-instruct-2507` (no reasoning, 1.3 s for a probe).

### 2026-12-07 — 3.1 supplier sites; Cloudflare projects
- 3.1: four complete supplier folders (shared JS byte-identical; a drift test is being added). The bridge `quote_items` turns a `RequestFormatError` into a readable refusal. Local chat `quote_items` takes `{delivery_town, items}` and returns the same Receipt. No `cruse` block (saves tokens). The partner phrase is absent in the supplier hocons, because the template requires that when an agent has no partners.
  - Checks: build:local OK, `--check` ×4, `test:agents` 40/40, `check_partner` ×4 from `127.0.0.1:8080`, Playwright on each page shows 0 console errors and 0 CSP violations.
  - Notes for 5.1: visitor-chat matching is strict about plurals.
- Ryan created the Otari key (`proxy/.dev.vars`) and logged in to wrangler. The coordinator created 5 empty Pages projects (no deploys) with `wrangler pages project create --force`, because Cloudflare now delegates Pages to Workers by default. Hosts: **`tenderlens-e9e.pages.dev`** (name taken), `bulkline-wholesale`, `umzimvelo-hardware`, `cartwheel-online`, `halo-hygiene` `.pages.dev`. The workers.dev subdomain is unknown until the first Worker deploy.

### 2026-12-08 — 3.3a UI shell and screens 0–3; 3.2 interrupted
- 3.3a done: 53/53 Playwright harness checks (Bid B golden values, consent focus trap, exclude a match, CSV errors, axe: no serious/critical issues, 0 CSP violations). Not yet verified with the real runtime booted.
  - Contract additions accepted: new event `tl:recalculate-results` `{runId, reason}` (3.2 recomputes); `showPermissionCard(...)` in `consent-card.js`, also used for live consent; `#view-settings` already holds the runtime settings slot and `#activity-log` (3.3b inserts before them).
- 3.2 hit the usage limit mid-task (partial files scanned: clean); resumed.
- Staging deploy approved by Ryan on 8 Dec; blocked until Ryan registers a workers.dev subdomain.

### 2026-12-08 — 3.2 agent layer and 3.3b screens
- 3.2: tap, consent (stored plus live cards via `showPermissionCard`), two turns, recalculation, activity log, letter, wording filter, and the new `js/agent/export.js`. Bid B end to end (scripted router + real Worker): golden values, fingerprint, 0 CSP violations, 0 Authorization headers; a declined supplier was never contacted. Turn 2 and export downloads are not yet proven in a browser.
- 3.3b: report, settings, verify, how-it-works and print CSS; 98/98 Playwright checks, golden Bid B hash reproduced on verify. How-it-works cites only figures re-checked against AGSA/Sowetan sources.
- 3.3a follow-up: 429/502 recovery buttons render.
- Checks: lint, typecheck, `test:unit` 277/277, `test:agents` 62/62, `npm audit` 0 vulnerabilities.
- Open (fix pass): `./#settings` links from static pages not handled by shell.js; failed-run message shown twice and "No reply in time" on 429; setting labels duplicated.

### 2026-12-08 — Staging deploy of the spike (approved by Ryan); Phase 3 review and local run
- workers.dev subdomain `tenderlens` (config updated). Deployed `tenderlens-proxy-staging` Worker + secrets (`OTARI_API_KEY`, a staging-only `IP_HASH_SALT`) and the spike sites to the five `staging.*.pages.dev` previews. Rollback: delete previews; `wrangler delete --env staging`.
- 1.3 (i) PASS except a real-model run: CSP/Trusted Types headers served, bridge CSP survives Pages' `.html` → extensionless 308 (runtime follows; `check_partner` OK ×4 with that warning), `/usage` OK with CORS, 5 pages load with chat mounted and no console errors.
- **Blocked (Ryan):** Otari now returns 402 `insufficient_funds` ($0.00) and, for `qwen3.8-flash`, 424 `provider_not_configured` (provider "together"). Confirmed by the coordinator. Real-model run not done.
- Local run with scripted upstream (real Worker + UI): Bid A/B golden values, exclude + recalculate, Turn 2 draft, export/verify, chat export needs confirm, 0 leaks of bidder name/tender number, 0 CSP violations.
- Phase 3 review: no blockers; 7 should-fixes + run findings assigned to a fix pass.

### 2026-12-08 — Fix pass; default model changed
- Phase 3 fix pass: all review should-fixes and nits done; `test:unit` 309/309, `test:agents` 62/62, scripted browser smoke clean. Per-agent tool restriction isn't possible without patching the runtime (instructions made explicit instead). Proxy maps upstream 401/402/403/404/424 to a plain-text 429 "use your own key" (staging Worker not yet redeployed).
- Otari topped up. `qwen3.8-flash` proved unreliable (4/10 small calls ok; 4 of 6 full checks failed with 502 "All upstream providers failed").
- Measured full 4-supplier checks: `qwen3-30b-a3b-instruct-2507` 3/3, 13–17 s, $0.0014; `qwen3.8-27b` 3/3, 24–31 s, $0.0055; `qwen3-235b…` 4/5, 58–108 s.
- **Ryan chose `alibaba/qwen3-30b-a3b-instruct-2507`** (list price $0.10 / $0.30 per M). Letter wording quality still to be checked.
- Model switched everywhere (proxy priced $0.13 / $0.40 per M; ADR 0002 amended). Real-model app run: 12/12 checks correct with golden values; 0 leaks of bidder name/tender number, 0 CSP violations. Tool-call and wording mistakes fixed with hocon instructions only; chat/letter were correct in the final runs. ≈ $0.0045–0.006 per 20-line check. `test:unit` 309/309, `test:agents` 62/62.
- **Open for 5.1 / 4.3:** a 20-line Bid B check takes 42–104 s against the 120 s watchdog (one caller reply writes the request 4×) — evaluate `SPLIT_PRICE_CHECK_INTO_TWO_TURNS`; clearer `get_results` field names (`percentAbove`, `amountAboveCents`); no chat on the report view.

### 2026-12-08 — Phase 4a (4.1 e2e, 4.2 conformance)
- 4.1: role-based scripted router + 15 e2e tests through the real Worker (dummy key verified to override `.dev.vars`); stable across two runs; no app bugs.
- 4.2: `conformance.html` runs all nine spec §6 checks on the frozen runtime against a second origin; `docs/conformance.md` maps every MUST; `npm run check:conformance`. Added a TenderLens `/bridge/*` header rule without `frame-ancestors` (required for `check_partner`; the bridge shares no actions).
- Spec MUSTs not fully met (runtime limits, documented): §3.1 `write` actions aren't confirmed (we declare none); §5 no re-consent on cross-origin redirect (CSP limits it); §6.1 HTTPS is now shown on the deployed origins (2026-12-09).
- Coordinator gates: lint, typecheck, `test:unit` 309/309, `test:agents` 62/62, `test:e2e` 15/15, `check:conformance` pass, `npm audit` 0.

### 2026-12-08 — 4.3 fix pass and 5.1 real-model tuning
- Fix pass: how-it-works links conformance.html; model-facing result fields renamed (`fairRangeTopCents`, `percentAboveTopOfRange`, `amountAboveTopOfRangeTotalCents`…; record/golden shapes unchanged); conformance tests in `test:unit`/`test:e2e`.
- 5.1: one asker agent per market supplier (`ask_*`) replaces the single 4× reply; consent, verbatim check and privacy unchanged. **Bid B 10/10 (p50 29 s, max 42 s), Bid A 10/10 (p50 34 s, max 39 s)**, 23 calls, ≈ $0.008 per check at proxy prices. 2+2 split removed. Details: `spikes/model-runs/RESULTS.md`.
- Gates: lint, typecheck, `test:unit` 321/321, `test:agents` 62/62, `test:e2e` 18/18, `check:conformance` pass.
- Risks: the ask-only first reply relies on instructions (0 failures in 25 checks after the fix); declined/excluded suppliers with askers only tested with the scripted router; one unreproduced e2e teardown hang (guard now waits max 10 s).

### 2026-12-08 — 5.2 docs, final review, commit
- 5.2: README, `docs/submission/{description,video-script,screenshots}.md`; impact figures re-checked against sources.
- Final review: no blockers. Fixed: e2e key-leak guard fallback, agent panel count (6), BYOK limited to and working with Otari or OpenRouter, bridge test, `.dev.vars.example`.
- Final gates: lint, typecheck, `test:unit` 322/322, `test:agents` 64/64, `test:e2e` 19/19, `check:conformance` pass, `npm audit` 0.
- **Remaining: 5.3 deploy (needs Ryan's explicit OK).** The staging Worker and previews still hold the old spike and old model. Also before the repo goes public: decide whether to keep the first name in docs; fill the TBD URLs; public GitHub repo (Ryan). Status stays `in-progress` until 5.3.
- Before commit: LICENSE switched to **Apache-2.0** (Ryan's recorded decision; the scaffold had used MIT). The fake e2e visitor key was made obviously fake after the commit secret scan flagged it. e2e 19/19 and unit 322/322 re-run.

### 2026-12-08 — 5.3 staging deploy (approved by Ryan) and smoke test
- Deployed commit `ce17688` to staging (Worker `e10ab6b0` + five previews). Smoke 8/9 PASS: `check_partner` ×5, headers/CSP, 3× Bid B + 2× Bid A golden values (40–50 s), draft/download/verify, decline = no contact, chat accurate, conformance page 9/9 over HTTPS, 0 CSP violations, no key/bidder/tender leaks. Spend $0.058.
- FAIL found: supplier page chat answered only "Quote is ready." Fixed (not yet redeployed): branch decided only by the visitor's message; the local chat `quote_items` now returns `{town, noDeliveryReason, items}` with rand strings (supersedes "same Receipt" in 3.1; the bridge contract is unchanged). Also added `404.html` ×5 and supplier `Permissions-Policy`. Real model: 8/8 supplier quotes correct, 3/3 Bid B golden.
- Still to check: redeploy to staging, Cloudflare 404 status, the 429 test; then production (separate OK).
- Ryan decided: first name stays in the docs.

### 2026-12-08 — 5.3 staging redeploy of `aa20ec3` (approved by Ryan)
- Gates before deploy: lint, typecheck, `test:unit` 324/324, `test:agents` 64/64, `test:e2e` 19/19, `check:conformance` pass, `npm audit` 0.
- Deployed to staging (Worker `8c398eca` + five previews). PASS: supplier chats ×4 (prices equal the quote engine), real 404 status and page ×5, security headers ×5, `check_partner` ×5, one real Bid B run (golden totals, 20 rows, 36 s), no CSP violations, no Authorization to suppliers, no bidder name/tender number in requests.
- 429 test PASS (hourly limit temporarily 1): text/plain with CORS and Retry-After; TenderLens shows the message and "Use your own key"; supplier chat shows the message. **Limit restored to 200** (Worker `1bcf95e9`), and a model call returned 200 afterwards. Spend about $0.01.
- Not re-run on this commit (passed on `ce17688`): Bid A, draft/download/verify, decline, conformance page.
- **Remaining: production deploy and the same smoke test (separate OK).** Needs the production Worker secrets (`OTARI_API_KEY`, `IP_HASH_SALT`) set with Ryan's approval.

### 2026-12-08 — Export fix (found by Ryan on staging; not yet redeployed)
- In real Chrome, "Approve & download" did not save `check-record.json` (most likely the multiple-download block, the open item from 1.3), yet the page said it was saved.
- Now one button per file and one file per `export_files` call; record saved as `check-record-<date>-<short code>.json`; Verify explains when the PDF is chosen.
- Gates: lint, typecheck, `test:unit` 326/326, `test:agents` 65/65, `test:e2e` 20/20, `check:conformance` pass, `npm audit` 0.
- **To check after the staging redeploy:** downloads in real Chrome; the real model exporting both files by chat (only scripted so far).

### 2026-12-08 — Staging redeploy of `5c38a12` (approved by Ryan)
- Worker `834295ea` + five previews. PASS: Bid B total, one download per button (headless; real Chrome still to be checked by Ryan), Verify matches, PDF message, no CSP violations.
- **FAIL, blocks production:** real model, chat "Export the files" ×3 in one chat. 1st: one dialog, only the letter downloaded. 2nd and 3rd: **no dialog and no download, but the reply claimed a download started.** Not yet fixed. The scripted tests cannot catch this.

### 2026-12-08 — Chat export: one file per request (approved by Ryan; not yet redeployed)
- Chat now exports one file per request (check record unless the letter is named) and points to the report buttons for the rest.
- Real model, local, 43 turns: **1 false "download started" claim** and 1 missed export (same turn: the 3rd identical request in one chat), down from 2 false claims in 9 turns before. Not zero. Details: `spikes/model-runs/RESULTS.md`. Spend $0.145.
- Gates: lint, typecheck, `test:unit` 326/326, `test:agents` 65/65, `test:e2e` 20/20, `check:conformance` pass.
- **Open (Ryan's decision):** a code check that flags a download claim when no export ran. Production stays blocked until decided.

### 2026-12-08 — Download claim guard (approved by Ryan; not yet redeployed)
- Page code adds "No file was downloaded…" under a chat reply that claims a download when no export started one that turn (`js/agent/download-claim.js`).
- Replay of 138 recorded real-model turns (implementer): 4/4 false claims caught, no false alarms on cancel, refusal or results replies. A text rule, so unusual wording can slip past (README says so). Not yet seen live with the real model.
- Gates: lint, typecheck, `test:unit` 336/336, `test:agents` 65/65, `test:e2e` 21/21, `check:conformance` pass, `npm audit` 0.
- **Next: staging redeploy (needs Ryan's OK), Ryan checks downloads in real Chrome, then production (separate OK).**

### 2026-12-08 — Staging redeploy of `91466a1` (approved by Ryan)
- Worker `638ccb5b` + five previews. PASS: Bid B total, one download per button, Verify matches, PDF message, no CSP violations, first chat export and the letter export.
- Real model, one chat, 6 export turns: **4 claimed a download with no export call** (three repeats of "Export the files", and "Download the check record" after the letter). The guard showed its notice on all 4 and on neither real download. Much more frequent than the local 1 in 43.
- Open: whether to accept this for chat export (buttons are reliable) or tune further. Ryan still to check downloads in real Chrome.

### 2026-12-09 — Ryan's decisions and a judge-style walkthrough of staging
- Ryan: all three downloads work in their Chrome. Chat export weakness accepted. Production not yet: "still needs some work".
- Walkthrough (real Chrome, fresh profile, `91466a1`): Bid B, Bid A with Halo declined, report, three buttons, Verify, conformance 9/9, phone width. Bid A with all four suppliers not run.
- **Blocker: chat invents money answers.** Total above range is R129,474.80; four fresh sessions' chats gave other figures (R382.50, R342.00, R678.00) or a wrong biggest line (line 1 or 3; correct is line 5, R46,890.00). Line count wrong once in 4.
- Permission card: Decline is below the visible area at 390x844, 390x664 and 1280x650 (reachable by scrolling).
- Minor: no favicon (404 on all sites); "+0%" shown on a line rated above range; runtime "Developer" button and "awaiting verification" badge visible to visitors.
- Open: no fixes made; waiting for Ryan's priorities.

### 2026-12-09 — Fixed chat money answers and the hidden Decline button (approved by Ryan; local only)
- Decline: card capped to the screen height with the buttons fixed below a scrolling area (`e48d763`). New e2e test fails on the old code.
- Chat cause: the model often skips `get_results` and invents figures, and tool results are not kept between turns. Page code now gives ready-made rand facts and puts the current results into the chat history before each turn (`js/agent/results-context.js`).
- Real model, local: before 4/12 correct; after 36/36, and 32/32 after the review fixes. Not run live: stale-results and very long schedule paths. No safety net added; a question needing new arithmetic could still be answered wrongly.
- Review fixes: size limits for large schedules, no figures while results are stale, page data treated as data, **item descriptions capped at 200 characters**.
- Gates: lint, typecheck, unit 352, agents 68, e2e 22, conformance, audit 0.
- Staging still runs `91466a1`. Open minor items: favicon, "+0%" label, runtime "Developer" button and badge.

### 2026-12-09 — Staging redeploy of `7586028` (approved by Ryan)
- Worker `9510c8e0` + five previews. Real model, 3 fresh checks × 6 questions: **18/18 replies correct** (total, biggest line, count, summary, line 1, line 2).
- Permission card: all three choices visible at 390x844, 390x664, 1280x650, 320x568. Draft and check record download worked once. No page errors (favicon 404 excluded).
- Spend total $0.254 of $20.
- Open minor: favicon; "+0%" label; runtime "Developer" button and badge; chat repeats a visitor's word "overcharge" back. Production not deployed.

### 2026-12-09 — Four small presentation fixes (approved by Ryan; local only)
- Favicon on all five sites; "+0%" now "+<1%" (display only, stored value unchanged); runtime Developer button and pending badge hidden by site CSS (trace still via `?dev=1`); chat avoids "overcharge" (real model, 3 chats, 15/15, money figures still correct).
- Gates: lint, typecheck, unit 356, agents 68, e2e 26, conformance, audit 0. Spend ~$0.11 local.
- Open: "0% of the bid total" has the same rounding issue; UX audit items 1-9 await Ryan's choice. Staging still `7586028`.

### 2026-12-09 — UX audit items 1-6 and "<1% of the bid total" (approved by Ryan; local only)
- Sample bid is a primary button; after loading, the page scrolls to and focuses Start price check ("Ready: Bid B loaded"); header Verify/How it works open a new tab while a check exists; results have one primary step ("Draft clarification request"); report emphasises Draft until a draft exists; "Verify this report" opens Verify with the full fingerprint filled in; shorter verify help; "<1%" for a small non-zero share of the bid total.
- Gates: lint, typecheck, unit 361, agents 68, e2e 34 (new happy-path spec), conformance, audit 0. Scripted router only; no real-model spend.
- Not verified: live screen reader, non-Chromium browsers. Optional audit items 7-9 not done. Staging still `7586028`.

### 2026-12-09 — Staging redeploy of `d707062` (approved by Ryan)
- Worker `b2959404` + five previews. Real-model judge path, one run: sample button → Start in view and focused → 4 cards → results (R129,474.80, 32%) → 3 chat answers correct and neutral → draft → PDF/letter/record → "Verify this report" (new tab, prefilled) → Matches. 13 clicks; original tab kept its results; no errors, no 4xx (favicon fixed); Developer button hidden.
- The price check took about 70 s this run (usually about 30 s); one run only, cause not investigated.
- Spend total $0.316 of $20. Production not deployed.

### 2026-12-09 — Missing-supplier investigation and reliability fixes (approved by Ryan; local only)
- Mock judge run saw 3 of 4 suppliers. Five staging checks: 4 complete (50-87 s), 1 lost Bulkline: its asker's model call got a provider 502 after 1.1 s, nothing retried, and the page waited until ~78 s.
- Proxy retries 502/503/504 or a network error once within the same deadline; charged last attempt + one worst case per possibly billed failed attempt (recorded spend may briefly exceed a cap by one worst case per retry). Disconnect check may need Cloudflare's `enable_request_signal` flag to work; not set.
- Page marks a supplier whose asker failed at once, with a reason by cause (provider error / site's free AI limit / other), and finishes from the others; late replies refused; report says "not completed, not used. Reason: …".
- Reviewed; gates: lint, typecheck, unit 390, agents 68, e2e 35, conformance, audit 0. Not tried with the real model or on staging yet.
- Speed: the slow, variable steps are the asker re-typing the request (10-30 s) and the supplier writing its quote (6-27 s). Option 1 (page swaps a placeholder for the exact request text) awaits Ryan's decision.

### 2026-12-09 — Option 1 (page fills the supplier request) + staging redeploy of `19610c1` (approved by Ryan)
- First try (instruction only): model sent the placeholder 0/16. Second try (get_supplier_request returns only the placeholder): 16/16. Local real model: 17.6-23.3 s per check (was 27.5-35.8 s); output tokens 3,477 → 1,981; 4/4 suppliers and R129,474.80 every run.
- Staging (Worker `791553d6` + five previews): 1 full check, 28 s (staging was 50-87 s before), 4/4, R129,474.80. The next 4 runs hit this machine's per-visitor **daily** request limit (all of today's testing from one IP); the page showed "the site's free AI limit was reached" per supplier and stopped at once, as designed. Re-measure after the UTC day resets.
- Spend total $0.377 of $20. Production not deployed.

### 2026-12-09 — Judging limits + final staging run-through (approved by Ryan)
- Per-visitor limits on staging and production raised to 600/hour, 2000/day, $1.50/day (was 200, 600, $0.50); $5/day and $20 total caps unchanged (`196b7fa`). Staging Worker `677e9bda`.
- Five staging checks: 24-30 s each (was 50-87 s), 4/4 suppliers, R129,474.80 every time.
- Judge path on staging, laptop (1366x700) and phone (390x750): sample → Start in view and focused → results → chat (neutral, correct) → draft → three buttons → Verify in a new tab, prefilled → Matches; 13 clicks, about 55 s; no errors.
- Minor, open: on a phone the report's summary table is cut off on the right; the phone header uses about a quarter of the screen.
- Production: Worker `tenderlens-proxy` does not exist yet; its secrets (OTARI_API_KEY, IP_HASH_SALT) are not set. Spend total $0.43 of $20.

### 2026-12-09 — Production deploy of `80aba7b` (approved by Ryan) — task 5.3 done
- Ryan set OTARI_API_KEY (production); coordinator set a random IP_HASH_SALT (never printed). Worker `tenderlens-proxy` version `1329a3ea`; Pages `main` for all five sites.
- Live: https://tenderlens-e9e.pages.dev, https://bulkline-wholesale.pages.dev, https://umzimvelo-hardware.pages.dev, https://cartwheel-online.pages.dev, https://halo-hygiene.pages.dev. All serve HTTPS, the favicon and the production proxy; no staging links in manifests.
- Smoke test: check_partner OK for all five; conformance page 9/9; judge path on laptop and phone (13 clicks, Matches, no errors); chat answers correct and neutral; three checks 21-27 s, 4/4 suppliers, R129,474.80.
- Not re-run on production: the 429 limit test (same code tested on staging). Production spend after the smoke test: $0.045 of $20.
- Next: fill TBD live URLs in README/submission docs, secrets scan incl. spikes/**, public GitHub repo, screenshots, video, Devpost; monitor spend 11-18 Jan.
