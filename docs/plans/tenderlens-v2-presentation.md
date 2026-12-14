# TenderLens v2: presentation redesign for judging
Status: done
Branch: feature/tenderlens-v2-presentation (from feature/tenderlens-v1)

## Goal
TenderLens works, but it reads like a form with instructions, it is hard to demo, and it looks like every other entry. Redesign **how the app is presented**, not how it works:
- one obvious path: drop the bid file (CSV or Excel), check, then read the verdict;
- far less reading;
- a distinctive look;
- a new chapter-style demo video in Ryan's own voice.

The engine, agents, fair-range rules, proxy and security stay as they are. Target: on staging by 23 Dec; final deadline 11 Jan 2027.

Approved designs:
- [v2-01 check a bid](../design/screens/v2-01-check-a-bid.html)
- [v2-02 ready to check](../design/screens/v2-02-ready-to-check.html)
- [v2-03 results](../design/screens/v2-03-results.html)

## Scope
### In
- **First page** (v2-01):
  - a hero;
  - a gold drop zone ("Drop the bidder's price list here", CSV or .xlsx), with a small "Download the Excel template" link under it;
  - "Try a sample bid →";
  - the four-step "The route your bid takes".
- **New "Ready to check" view** (v2-02). It appears after a file is read, or after the sample is chosen. It holds:
  - the details read from the file, in a quiet outline box (not gold);
  - inline inputs for any detail missing from the file;
  - "Wrong file? Choose another";
  - a supplier checklist: "Suppliers to ask · set by your municipality", all ticked. Unticking one shows a short reason input, which is printed on the report as now.
  - one collapsible "Fair-range rules" row, editable in place;
  - for uploaded files only, the tick box "I have checked that this file matches the bidder's signed pricing schedule";
  - a gold "Check prices" button.
- **Results** (v2-03):
  - a verdict band with one gold "Draft clarification request" button;
  - a sticky check-record strip (tender · bidder · "N of N suppliers replied" · rules · fingerprint);
  - a filterable lines table, with the lines needing an explanation first;
  - on phones, stacked cards instead of the table;
  - an evidence side panel with Exact/Close match tags and an "Exclude a match" link;
  - a compact "Ask about this bid" chat panel with suggested questions;
  - changing the rules after results reopens the inline rules row and recalculates (no new check).
- **Shared top bar on every page:** logo, How it works, Verify a report, demo badge, AI model button. The shared footer reads "Decision support only. The committee decides."
- **Restyle in the same language** (Claude carries it across; Ryan approves from screenshots):
  - the progress screen and permission card;
  - Verify, How it works, conformance and 404;
  - the report and letter: sober document, new fonts, thin gold/green accent, clean black-and-white print.
- **Copy pass, "say it once":** cut the obvious and duplicates; the privacy reassurance appears only on the permission card. Step copy:
  1. "The bidder's price list. Upload it. The tender details are read from the file."
  2. "Market suppliers quote. Each supplier's agent prices the same items."
  3. "Fixed rules set a fair range. Sensible defaults you can adjust."
  4. "Report and draft letter. Nothing is sent without your approval."
- **Excel input:**
  - read .xlsx in the browser (first sheet), through the same validation as CSV;
  - a static Excel template to download;
  - old .xls is rejected with a clear message.
- **Self-hosted Overpass and Overpass Mono** (OFL); Source Serif 4 stays for the letter.
- **DESIGN.md v2.**
- **Demo video v2:**
  - SentinelOS-style chapters with title cards and a number in each title;
  - one animated agent diagram;
  - auto-recorded clips of the new screens;
  - a recap;
  - under 2:00, voiceover by Ryan.

### Out
- Any change to the engine, agents, HOCON, fair-range maths, fingerprint, proxy or conformance checks.
- The market supplier sites' look.
- PDF upload and old .xls.
- Supplier discovery (a fixed, municipality-set list).
- Accounts and history.
- An AI voice or the unveo tool.

## Decisions
- **Presentation only.** Keep existing ids and classes where the meaning is the same:
  - `#check-start-button`, `#evidence-panel`, `button[data-line]`;
  - `.permission-card*` and `data-consent-choice`;
  - `#run-status-message`, `#ai-model-button`;
  - the runtime slots `#agent-app`, `#consent-root`, `#activity-log`, `[data-ns-slot=*]`, `#ns-input`.
  - Keep the exports `tests/unit/ui-text.test.mjs` imports:
    - `describeMarketSupplierStatus` (progress.js);
    - `asText`, `describeRecordedData`, `findCheckRecordFileProblem` and `readFingerprintFromQueryString` (verify-page.js).
- **Module contract** (fixed before Phase 2):
  - `js/ui/check.js` stays the **shared check logic module**. It keeps:
    - `loadPricingScheduleFile`, `loadSampleBid` and `createScheduleUploadControls`;
    - `listStartProblems`, `commitDraftsToStore` and `createStartPanel`;
    - `SETTING_LABELS`, `ALLOWANCE_FIELDS` and `hostOf`;
    - `TEMPLATE_FILE_PATH`.
  - Only `mountCheckView` and the "check" view are deleted.
  - New `js/ui/ready-view.js` exports `mountReadyView(container, context)` and `openRulesEditor()`. `openRulesEditor()` shows ready with the rules row expanded, plus a "Back to results" action when results exist.
  - `settings-view.js` is the **AI model** settings screen and is not touched.
- **View flow** (single page, `showView`):
  - first-visit → ready → progress → results → report.
  - The sample goes `loadSampleBid()` → ready.
  - "Check another bid" goes to first-visit.
  - The `#settings` hash and the header Back logic (shell.js) route to ready, never "check".
- **Missing details:**
  - csv.js no longer fails a file that lacks tender_number, delivery_town or bidder_name. It returns the fields it found plus a `missingTenderFields` list.
  - The file load fills only `ui.tenderDraft`. `store.setTender` runs in `commitDraftsToStore` when "Check prices" is pressed, so `validateTender` (state.js) is unchanged.
  - "Check prices" stays disabled until the details are complete.
  - Files that carry the details in header rows, and the samples, never show the inputs.
- **Excel:**
  - Vendor **fflate 0.8.4** (MIT, full browser ESM build: `unzipSync` for reading, `zipSync` for the one-off template script).
  - `js/xlsx.js` uses a **small linear XML scanner** (indexOf-based, no backtracking regex, no DOMParser), so it runs in both Node unit tests and the browser. It reads only the cells, shared strings and inline strings, and decodes the 5 XML entities plus numeric references.
  - Limits:
    - file ≤ 2 MB;
    - ≤ 50 zip entries;
    - only the needed entries are inflated;
    - the **actual** inflated size per entry is ≤ 10 MB (a lying header is tested);
    - ≤ 300 rows and 10 columns;
    - cached values only, never formulas (a formula without a value is an error);
    - a missing sheet is an error;
    - every cell treated as text.
  - Error codes flow into the existing `scheduleFileErrors` UI and never echo cell values.
  - The template is a static `data/template/pricing_schedule_template.xlsx`.
  - SheetJS, ExcelJS and read-excel-file were rejected: CVE history and size, staleness, or Web Workers vs the CSP without a bundler.
- **CSS ownership:** in 2.1, `app.css` is split verbatim (no visual change) into:
  - `app.css`: chrome and shared components;
  - `progress.css`: progress and permission card;
  - `results.css`: results, evidence and chat;
  - `pages.css`: verify, how-it-works and 404;
  - `ready.css`: new.

  Each later task owns its own file.
- **Colour:**
  - gold `#F4C20D` only for the primary action on each screen;
  - dark `#16181a`, ink `#111311`, green `#0B4A35`, line `#D7DDD9`;
  - status colours per v2-03, at WCAG AA (axe).
- **Old fonts** (Public Sans, Plex) stay until 5.1 moves the video opening and caption assembler to Overpass, then are removed.

## Tasks
### Phase 1: Foundations (parallel)
- [x] 1.1 **Tokens and fonts.**
  - Add Overpass 400/600/800/900 and Overpass Mono 500/600 woff2 from the official release, plus the OFL text; update `fonts/README.md`.
  - Rewrite `css/tokens.css` with the v2 palette, status colours and `@font-face` for Overpass. Keep the Public Sans and Plex files.
  - Text contrast ≥ 4.5:1.
  - agent: implementer · files: `sites/tenderlens/fonts/*`, `sites/tenderlens/css/tokens.css`
- [x] 1.2 **Excel input and optional details.**
  - Vendor fflate as `js/vendor/fflate.js`, with LICENSE and VERSION notes; it must contain no `%%`.
  - Add `js/xlsx.js` (`readFirstSheetAsRows(bytes)`) per Decisions.
  - Refactor `js/csv.js` so the pipeline takes rows; detect xlsx (zip magic) and .xls (OLE magic, rejected); return `missingTenderFields` instead of failing.
  - Add `scripts/make-pricing-template-xlsx.mjs` and generate `data/template/pricing_schedule_template.xlsx`. Update `scripts/copy-assets.mjs` (line 120 copies `.csv` only) to copy `.xlsx` too.
  - Exclude `js/vendor/` in `eslint.config.js` and `jsconfig.json`.
  - Unit tests:
    - the template round-trip;
    - Bid B as .xlsx parses the same as the CSV;
    - a table-only file reports its missing fields;
    - hostile fixtures: a lying size header, too many entries, too many rows, a formula without a value, a missing sheet, .xls.
  - agent: implementer · files: `sites/tenderlens/js/csv.js`, `sites/tenderlens/js/xlsx.js`, `sites/tenderlens/js/vendor/*`, `scripts/make-pricing-template-xlsx.mjs`, `scripts/copy-assets.mjs`, `eslint.config.js`, `jsconfig.json`, `data/template/*`, `tests/unit/csv.test.mjs`, `tests/unit/xlsx.test.mjs`, `tests/unit/fixtures/xlsx/*`
- [x] 1.3 **DESIGN.md v2.**
  - Principles, tokens, type scale, components and screen links; the "say it once" copy rule.
  - Update the theme colour in the TenderLens agent manifest.
  - agent: general · files: `DESIGN.md`, `sites/tenderlens/agent-manifest.json`

### Phase 2: Shell, first page and Ready to check (parallel)
- [x] 2.1 **Shared chrome, CSS split and first page.**
  - The top bar and footer on `index.html`, `how-it-works.html`, `verify.html`, `404.html` and `conformance.html`.
  - In `index.html`: add `#view-ready`, remove `#view-check`, and link `progress.css`, `results.css` and `ready.css`. Split `app.css` per Decisions, verbatim.
  - In `shell.js`:
    - add "ready" to the views and remove "check";
    - mount `mountReadyView`;
    - repoint `startNewCheck`, the `#settings` hash and the Back logic.
  - Rewrite `first-visit.js` to v2-01, using check.js's upload and sample exports:
    - the drop zone accepts `.csv,.xlsx`, then goes to ready;
    - a template download link under it;
    - the sample link goes to ready;
    - the route steps with the agreed copy.
  - Chrome and first-page CSS.
  - agent: implementer · files: `sites/tenderlens/{index,how-it-works,verify,404,conformance}.html`, `sites/tenderlens/js/ui/shell.js`, `sites/tenderlens/js/ui/first-visit.js`, `sites/tenderlens/css/app.css`, new `sites/tenderlens/css/{progress,results}.css` (moved rules only), `sites/tenderlens/css/pages.css`
- [x] 2.2 **Ready to check view.**
  - `js/ui/ready-view.js` to v2-02, per the contract:
    - the read-from-file box (id `#ready-summary`);
    - inputs for missing details;
    - "Wrong file? Choose another";
    - the supplier checklist with a reason input when unticked;
    - the inline rules row ("Small orders +10% under 20 units");
    - the signed-schedule tick box for uploads;
    - the gold `#check-start-button` "Check prices".
  - In `check.js`: delete `mountCheckView`; the file load fills `tenderDraft` only; `setTender` runs on commit.
  - In `results.js`, change "Adjust allowances" from `showView("check")` to `openRulesEditor()`, a one-line change.
  - Write `ready.css`.
  - agent: implementer · files: `sites/tenderlens/js/ui/ready-view.js`, `sites/tenderlens/js/ui/check.js`, `sites/tenderlens/js/ui/results.js` (that line only), `sites/tenderlens/css/ready.css` (new; 2.2 creates it, and 2.1 only adds the `<link>`), `tests/unit/state.test.mjs` (partial-tender commit case)

### Phase 3: Results and the remaining screens (parallel)
- [x] 3.1 **Results.**
  - `results.js` to v2-03:
    - the verdict band;
    - the sticky strip (z-index < 60);
    - filters;
    - the table, with stacked cards below 700 px;
    - the evidence panel with match tags, "Exclude a match" and the over-amount;
    - the rules link calls `openRulesEditor()`.
  - Restyle the chat panel (`.ns-*`) and add suggested-question buttons that fill `#ns-input`.
  - agent: implementer · files: `sites/tenderlens/js/ui/results.js`, `sites/tenderlens/css/results.css`
- [x] 3.2 **Progress, permission card, report and print.**
  - Restyle these screens, keep the classes and `describeMarketSupplierStatus`, keep the privacy line on the permission card, and do the copy pass.
  - The report and letter become a sober document with clean print.
  - agent: implementer · files: `sites/tenderlens/js/ui/{progress,consent-card,report-view}.js`, `sites/tenderlens/css/{progress,report,print}.css`
- [x] 3.3 **Verify, How it works, conformance and 404.**
  - Restyle and do the copy pass; keep the verify-page exports.
  - How it works becomes the single home for the detail (what's shared, the rules maths).
  - agent: implementer · files: `sites/tenderlens/js/ui/verify-page.js`, page bodies of `verify.html`, `how-it-works.html` and `404.html`, `sites/tenderlens/css/pages.css`, `sites/tenderlens/conformance/conformance.css`, `sites/tenderlens/conformance/js/page.js` (styling hooks only)

### Phase 4: Tests and docs (parallel)
- [x] 4.1 **E2E and accessibility.**
  - Update `tests/e2e/support/tenderlens.mjs` and the specs; rewrite `first-visit.spec`.
  - New specs:
    - CSV upload with full details through to results;
    - Excel (Bid B .xlsx) gives the same results as the CSV;
    - a table-only file, then fill in the details, then check;
    - an .xls rejected;
    - "Wrong file? Choose another";
    - an unticked supplier with a reason, shown on the report;
    - the signed tick box required for uploads only;
    - a 390 px phone: line cards, evidence and "Exclude a match";
    - the rules changed from results recalculating.
  - Run axe AA on first-visit, ready, results (desktop and phone), report and verify.
  - agent: implementer · files: `tests/e2e/**`
- [x] 4.2 **Docs.**
  - `README.md` (Excel input, new flow), `docs/submission/description.md`, `docs/conformance.md` (screen references).
  - agent: general · files: `README.md`, `docs/submission/description.md`, `docs/conformance.md`

### Phase 5: Demo video v2 (after 4.1 is green; the cut-line item if time runs short)
- [x] 5.1 **Recorder and video assets.**
  - Update `scripts/demo-video/*` for the new screens and ids.
  - Chapter title cards and an animated agent-diagram scene, as local self-playing HTML in `docs/submission/video-chapters/`.
  - Move the video opening and caption assembler to Overpass, then remove the Public Sans and Plex files and rules.
  - Opening → chapters → recap, ≤ 1:55, with cue sheet and figures check.
  - Update `docs/submission/video-script.md`.
  - agent: implementer · files: `scripts/demo-video/*`, `scripts/record-demo-video.mjs`, `docs/submission/video-chapters/*`, `docs/submission/video-opening/index.html`, `docs/submission/video-script.md`, `sites/tenderlens/fonts/{PublicSans,IBMPlexMono}*`, `sites/tenderlens/fonts/README.md`, `sites/tenderlens/css/tokens.css` (removing the old `@font-face` rules only)

### Phase 6: Verify and release (Claude, with Ryan's OKs)
- [x] 6.1 Run `/quality-check`: lint, typecheck, unit, agents, e2e, conformance, npm audit.
- [x] 6.2 Claude walks through it in the browser on desktop and phone: sample, CSV, Excel, a table-only file, results, evidence, exclude, rules change, report, verify, conformance. Screenshots go to Ryan for approval.
- [x] 6.3 Deploy to staging **(Ryan's OK)**: smoke test on laptop and phone, including an Excel upload, plus `check:conformance`.
- [x] 6.4 Deploy to production **(separate OK from Ryan)**: smoke test, retake the screenshots, record the video take on production.

## Test plan
- **Unit:** the xlsx reader, including hostile fixtures; CSV/xlsx parity on Bid B; missing details; the partial-tender commit; the golden pipeline unchanged.
- **Agents and conformance:** unchanged and green.
- **E2E:** per 4.1, with axe AA. Uploads are the critical data path, so they're fully covered.
- `npm run lint`, `npm run typecheck`, `npm audit` (fflate is vendored).
- **Manual:** Claude in the browser (6.2); Ryan approves the screenshots.
- **Recorder figures check** matches the narration.

## Release safety
- **Backup:** before 6.4, record the git commit that production currently serves (check the deploy log and Pages deployment); it stays in the Cloudflare Pages history.
- **Rollback plan:** Pages "rollback to previous deployment" for the 5 sites, or redeploy the recorded commit with `node scripts/deploy.mjs production --confirm`. The proxy is not redeployed.
- **Post-release verification:** the judge path on laptop and phone, an Excel upload, `check:conformance` 9/9 against production, and a spend check.

## Log
- 2026-12-13 · Phase 1 done.
  - 1.1: Overpass 3.0.5 (official release, OFL) self-hosted; v2 tokens, with all v1 token names kept. Overpass Mono ships 400/600 only.
  - 1.2: fflate 0.8.4 vendored (hash-checked). xlsx.js reads the zip directory itself and decompresses parts with streaming Inflate up to the declared size (≤ 10 MB); a lying header is rejected. Excel raw numbers are normalised. csv.js runs on rows, tender fields are optional (`missingTenderFields`), and .xls is rejected. There's a static .xlsx template plus generator. The wording test skips vendor/ and the `Inflate` identifier.
  - 1.3: DESIGN.md v2; manifest theme colour updated.
  - Review: no security blockers. All should-fixes applied (number normalisation, stray-text reset, invalid char refs). The blocker (a table-only upload throws in setTender) is fixed by 2.2.
  - Checks: unit 430/430, agents 68/68, lint and typecheck pass.
- 2026-12-14 · Phase 2 done.
  - 2.1: shared top bar and footer on all 5 pages; v2-01 first page (drop zone with drag-and-drop, Excel and CSV template links, sample); app.css split into progress.css and results.css; gold `.button--primary`; ink + gold focus ring.
  - 2.2: Ready to check view. The file load fills drafts only, and the tender is stored only from Check prices. Missing-detail inputs, supplier reasons, the inline rules row, the signed tick box (uploads only); `openRulesEditor` from results, with Back to results gated on valid drafts.
  - Review: no blockers. Should-fixes applied (stale drafts on Back, file input reset, label-in-name, tender commit only on start, shared `.fingerprint`, drops outside the zone).
  - Checks: unit 439/439, lint and typecheck clean.
- 2026-12-14 · Phase 3 + 4.2 done.
  - 3.1: results v2: verdict band, sticky strip with Change rules, filter chips, lines table with phone cards below 700px, evidence panel (Exact/Close tags, Exclude a match), chat moved into the results aside with suggested questions.
  - 3.2: dark progress band, permission card, sober report with one gold action, print styles for results and report.
  - 3.3: Verify (CSV or Excel), How it works (the one home for detail), conformance and 404 in the v2 style.
  - 4.2: README and the Devpost description updated for v2.
  - Review: no blockers. Should-fixes applied:
    - a polite status announcer for hidden run-status messages, with unit tests;
    - scroll-padding so the sticky strip doesn't hide focus;
    - chat scroll kept;
    - suggested questions send straight away and never overwrite typed text;
    - results print black on white;
    - accessibility labels.
  - Confirmed: only one gold button is active on conformance.
  - Checks: unit 441/441, lint and typecheck clean, `check:conformance` 9/9, and Playwright on results at 1440 and 390.
- 2026-12-14 · Phase 4 done (4.1).
  - E2E updated for the v2 flow, plus new specs for CSV and Excel uploads, a table-only file, .xls rejection, "Wrong file", unticked-supplier reasons, the signed tick box, phone cards with exclude, and rule changes. axe now fails on any WCAG 2.1 A/AA violation across first-visit, Ready, the permission card, results (1440 and 390), report, verify and how-it-works.
  - Checks: `npm run test:e2e` 43/43, twice in a row. No app bugs found.
  - Open point for the 6.2 walkthrough: on a 390 px phone, "Try a sample bid" sits below the first screen.
- 2026-12-14 · Phases 5 and 6.1–6.2 done.
  - 5.1: recorder v2 (local dry run 1:53.8), chapter cards and agent diagram page, opening and assembler on Overpass, old fonts removed, video-script rewritten.
  - 6.1: lint, typecheck, unit 443/443, agents 68/68, conformance, e2e 43/43, npm audit 0 vulnerabilities.
  - 6.2: browser walkthrough at 1440 and 390 found 20 defects; 18 fixed, 2 partly fixed (chat greeting and status spinner live in the vendored runtime and agent manifest), plus phone polish (permission card order, annex fade, chat input).
  - Open: tab title in the rules state; 6.3 staging and 6.4 production wait for Ryan's OKs.
- 2026-12-14 · Released (Ryan's OK for staging and production).
  - Staging: deployed; asset checks pass (template .xlsx, fonts, Ready view); full flow with the real model ran in 1:53 with every figure matching.
  - Production: deployed; the previous production was the v1 app (commit 088a6e0 on feature/tenderlens-v1, the rollback point: check it out, build:production and `node scripts/deploy.mjs production --confirm`). Same full-flow run on production: 1:53, figures match.
  - Open: the tab title in the rules state; Ryan records the voiceover, uploads to YouTube (Public) and submits on Devpost.
