# TenderLens

TenderLens is an open agentic website that checks a bidder's line-item prices against delivered prices from four market supplier agentic sites, before a municipal tender is awarded. It flags lines above a fair range, shows the evidence, and drafts a neutral clarification request.

**Decision support only; the committee decides.** Everything in the demo is fictional: the municipality, the bidders, the market suppliers and their prices.

An entry for the Open Agentic Web Challenge. Author: TenderLens contributors.

## Try it

| What | URL |
| --- | --- |
| TenderLens | https://tenderlens-e9e.pages.dev |
| Bulkline Wholesale | https://bulkline-wholesale.pages.dev |
| Umzimvelo Hardware | https://umzimvelo-hardware.pages.dev |
| Cartwheel Online | https://cartwheel-online.pages.dev |
| Halo Hygiene Distributors | https://halo-hygiene.pages.dev |

Until then, [run it locally](#run-it-locally).

1. Choose "Try a sample bid" (this loads Bid B). On "Ready to check", select "Check prices". To use your own file, drop a CSV or Excel (.xlsx) price list on the drop zone instead.
2. Read each permission card and allow the four market suppliers.
3. With a real AI model a check takes about 30 seconds. Bid B shows a bid total of R400,355.00, with R129,474.80 (32%) above the top of the fair range. Select a line to see its evidence.
4. Select "Draft clarification request" and review it. Then use one button per file: "Save report (PDF)", "Download clarification request" and "Download check record".
5. Open "Verify a report", type the fingerprint from the report, and load the downloaded `check-record-YYYY-MM-DD-TL-….json` (not the PDF).

## Features

- **Drop a bid file.** Drop a CSV or Excel (.xlsx) pricing schedule, or try a sample bid. A "Ready to check" screen shows the details read from the file, asks for any that are missing, and lets you untick suppliers to ask (with a reason) and adjust the fair-range rules in place. CSV and Excel templates for tender documents are included.
- **Results you can filter.** A verdict band, a sticky check-record strip with the fingerprint, filterable lines, and an "Ask about this bid" chat.
- **Ask four market suppliers.** Each has its own website, catalogue, delivery rules and quotes agent.
- **Rate every line with fixed code, not the AI model.** Within range, above range, significantly above, or not checked.
- **Evidence per line.** Matched product, unit price, delivery per unit, delivered price and match quality. A match can be excluded, with a reason.
- **Report and clarification request.** The agent writes two neutral paragraphs. Code adds the bidder name, tender number, lines and prices. Nothing downloads without approval, and nothing is sent to the bidder.
- **Tamper evidence.** A SHA-256 fingerprint and a check record. Changed settings and excluded market suppliers are printed with their reasons.
- **Free default model with a spend cap**, or bring your own key.

### The fair-range rule

All prices are per unit, delivered and VAT-inclusive (15%). Each line is priced as a stand-alone order.

- **Bottom:** the lowest comparable market supplier price.
- **Top:** the median plus allowances (payment delay 10%, handling 5%, and 10% more for orders under 20 units).
- **Above range:** up to 25% over the top. **Significantly above:** more than that.
- **Not checked:** fewer than 2 comparable products. A price is never guessed.

## How it uses the open agentic web

Built to the [agentic-web](https://github.com/cognizant-ai-labs/agentic-web) MVP Profile 0.3, with its browser runtime vendored unchanged (commit `e648b7e`).

- **Five sites, five origins.** One buyer site and four market supplier sites. Each publishes an `agent-manifest.json` and a `<network>.network.json` built from HOCON.
- **Agents run in the visitor's browser.** TenderLens has six: `bid_checker`, four asker agents (one per market supplier) and `report_writer`. Each market supplier has one quotes agent.
- **Bridge action.** Each market supplier shares one read-only action, `quote_items`, and only with the TenderLens origin. It runs on the market supplier's own origin with its own catalogue.
- **Site actions.** `load_schedule`, `get_supplier_request`, `compute_fair_range`, `get_results` and `build_report` are `read`. `export_files` is `irreversible`, takes exactly one file per call and asks for confirmation with its full arguments each time.
- **Consent.** A permission card shows the destination and the exact request text before each market supplier is contacted: item lines, quantities and delivery town only. "Always allow this site" skips the card for the rest of the session.
- **Closed peer policy.** `allowed_peers` lists only the four market supplier origins, with `peer_policy.mode: "closed"`. A strict Content Security Policy limits connections too.
- **Prices bypass the model's text.** Page code reads each `quote_items` result directly ([ADR 0001](docs/decisions/0001-capture-supplier-replies-via-action-tap.md)), so the model never retypes a price into the calculation. For chat answers, code also does all the arithmetic: before every chat message the page adds the current results in rand (totals, line counts, lines ranked by rand above the range), and the model copies those figures.
- **Conformance page.** `conformance.html` runs the nine interoperability checks from spec section 6 in your browser, using a scripted test model. [docs/conformance.md](docs/conformance.md) maps every MUST to its evidence, including the ones not fully met.

## Privacy

Never stored on our servers. The AI model sees item lines and prices to explain them, never the bidder name or tender number.

- Item descriptions are sent as written in the file, and anything you type in the chat goes to the model. Don't put names in either.
- Market suppliers receive item descriptions, quantities and the delivery town. Not the bidder, bid prices, tender number or your key.
- The model provider receives what the model is sent and handles it under its own terms.
- The model proxy keeps spend totals and per-visitor counters under a salted hash of the IP address. It does not log prompts or replies.
- The downloaded report, letter and check record contain bid details. Store them as you would the bid.

## Bring your own key

The default model, `alibaba/qwen3-30b-a3b-instruct-2507` on [Otari](https://otari.ai), is paid for by the site through a small proxy, capped at $5 a day and $20 in total, with per-visitor limits.

To use your own key, open "AI model" in the header and paste an Otari or OpenRouter key (or use "Connect with Otari" / "Connect with OpenRouter"); the panel fills in the router and model. Use a key with a low spending limit. The key is saved in your browser, goes only to the router, and can be removed with "Delete setup".

Two routers work: Otari (`https://api.otari.ai/api/v1`, the build's `byok_router`) and OpenRouter (`https://openrouter.ai/api/v1`). Every site's Content Security Policy allows only these in `connect-src` (locally, the scripted router on port 8790 replaces Otari). The runtime's panel also lists other providers (Google AI Studio, Groq, OpenAI, Anthropic, Otari's EU gateway) and accepts any Provider URL, but the browser blocks those. To allow one, add its origin to `connect-src` in every site's `_headers`, identically, and rebuild.

## Run it locally

You need Node 26 (`nvm use` reads `.nvmrc`). Tested in Chromium only.

```shell
npm install
npm run build:local
```

**Without a key** (a scripted stand-in replaces the AI model), run each command in its own terminal from the repository root:

```shell
node tests/mock-router/scripted-router.mjs   # scripted model, port 8790
node tests/e2e/support/start-worker.mjs      # model proxy, port 8787, dummy key
npm run serve                                # the five sites, ports 8080-8084
```

Open <http://127.0.0.1:8080>. Use `127.0.0.1`, not `localhost`: it keeps a saved key away from the other local sites.

**With the real model:** copy `proxy/.dev.vars.example` to `proxy/.dev.vars` (gitignored) and add your Otari key and any salt string. Then replace the first two terminals with:

```shell
cd proxy
../node_modules/.bin/wrangler dev --var UPSTREAM_BASE_URL:https://api.otari.ai/api/v1
```

This spends real credit on your key.

## Commands

| Command | What it does |
| --- | --- |
| `npm run check` | Lint, typecheck and unit tests |
| `npm run lint` | ESLint |
| `npm run typecheck` | `tsc` over files that start with `// @ts-check` |
| `npm run test:unit` | Unit, conformance-fixture and proxy tests |
| `npm run build:local` | Copy shared assets into `sites/`, then build `dist/local/` |
| `npm run build:staging` / `npm run build:production` | The same for a hosted environment |
| `npm run serve` | Serve `dist/local/` on the local ports |
| `npm run test:agents` | Build, then run each site's agent tests |
| `npm run check:conformance` | Build, run `build_network --check` and `check_partner` for all five sites, then the conformance page |
| `npm run test:e2e` | Playwright tests across the five sites with the scripted model |

The browser tests (`check:conformance`, `test:e2e`) need `npx playwright install chromium` once, and ports 8080-8084, 8787 and 8790 free (`check:conformance` uses only the site ports).

Environments and deploys: [docs/deploy.md](docs/deploy.md). Proxy: [proxy/README.md](proxy/README.md).

## Limitations

- **Demo data only.** The four market suppliers, their catalogues and prices are fictional. There are no live prices.
- **Matching is simple.** Keyword and attribute rules, tuned to the demo catalogues. Real tender descriptions will be harder. "Close" matches need a human look.
- **English only**, South African conventions (Rand, VAT).
- **CSV or Excel (.xlsx) only.** No PDF and no old .xls. At most 200 lines and 200 characters per description; the demo is tested with 20 lines. Excel is read in the browser: first sheet only, at most 2 MB, 300 rows and 10 columns, cached values only (formulas are never evaluated).
- **Four market suppliers at most per check**, a limit of the runtime.
- **Fingerprint.** The short `TL-` code is 48 bits and not collision-proof; use the full SHA-256 in disputes. It is not a digital signature: it shows that a check record matches a fingerprint someone noted earlier. It does not show that the bid is genuine.
- **Runs in the user's browser**, so it cannot stop a determined person from misusing it.
- **Runtime gaps** ([docs/conformance.md](docs/conformance.md)): `write` actions are not confirmed by the runtime (TenderLens declares none), and a redirect to another origin does not ask for consent again (the Content Security Policy restricts where it can go). HTTPS is served on all five production origins (verified 2026-12-09).
- **Model dependency.** The default path depends on one model through Otari. If it is slow, unavailable or out of budget, a check can fail. The agent flow also relies on the model following its instructions.
- **Chat download replies.** The model can reply that a download started when it never asked for one (it copied an earlier reply). The page then adds "No file was downloaded. Use the download buttons on the Evidence report & clarification screen." under the reply. The check is a text rule, so an unusual wording can slip past it; the report screen's buttons always download without the model.
- **Not a verdict.** A price above the fair range means an explanation is needed. It is not proof of wrongdoing.

## Layout

- `sites/` — the TenderLens site and four market supplier sites
- `shared/` — request format and quote engine
- `data/` — demo catalogues, bids, expected results and the CSV and Excel templates
- `proxy/` — Cloudflare Worker model proxy
- `vendor/agentic-web/` — the frozen runtime and tools (never edit)
- `config/environments.json` — origins per environment
- `docs/` — brief, plan, decisions, conformance, deploy notes

## Licence

Apache 2.0, see [LICENSE](LICENSE). The vendored agentic-web runtime is also Apache 2.0. The bundled fonts (Overpass, Overpass Mono, Source Serif 4) are under the SIL Open Font License. The vendored fflate 0.8.4 (Excel unzip, `sites/tenderlens/js/vendor/`) is MIT.
