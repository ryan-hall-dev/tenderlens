# Conformance evidence: Worldwide Agentic Web MVP Profile 0.3

The spec is vendored at [`vendor/agentic-web/docs/worldwide_agentic_web_mvp_spec.md`](../vendor/agentic-web/docs/worldwide_agentic_web_mvp_spec.md) (MVP Profile 0.3, 18 November 2026). This file maps every **MUST** and **MUST NOT** in it to evidence. Evidence is a file, a test, a live demo, or "not applicable" with the reason. Anything not fully met is marked **Partly met** or **Not met** and explained.

Last checked: 2026-12-08, against `dist/local` (loopback http). Runtime: the frozen agentic-web copy at e648b7e (`vendor/agentic-web/`, copied into each site's `runtime/`, never edited).

## How to reproduce

| What | Command or place | Result on 2026-12-08 |
| --- | --- | --- |
| Everything below in one go | `npm run check:conformance` | exit 0 |
| Fixture and scripted-model unit tests | `node --test "tests/conformance/**/*.test.mjs"` | 12/12 pass |
| `build_network --check` ×5, `check_partner` ×5 (serves `dist/local` itself), then the browser run | `node scripts/check-conformance.mjs` | 11/11 steps pass |
| Live §6 demonstrations | `conformance.html` on the TenderLens site (Run all checks) | 9/9 PASS |
| Browser run of that page, under the site's strict CSP and Trusted Types | `tests/conformance/conformance-page.spec.mjs` | 2/2 pass, 0 CSP violations, 0 console errors |

`check-conformance.mjs` waits if the local ports are busy and never stops another process. It stops the servers it started.

## Hackathon Stage 1 check (`check_site.mjs`)

The judges' Stage 1 script is `node conformance/check_site.mjs <site URL>` in the [agentic-web repo](https://github.com/cognizant-ai-labs/agentic-web) (`conformance/README.md`). It is not vendored here; run it from a clone. Two site changes were needed for it (2026-12-23):

- **P1 `page.runs`:** the script looks for a message box from the first page load. The chat (`#ns-input`) lives in the agent panel, which is part of the progress and results views only, so the header now has **Ask the agent** (`#ask-agent-button`, `aria-controls="agent-panel"`). On any other view it opens the panel as a drawer (full screen on phones) and focuses the chat box; the button, the panel's Close and Escape close it (`js/ui/shell.js` `mountAskAgentButton`).
- **P4 `page.asks`:** `export_files` (irreversible) now always shows its approval dialog, even when the action will refuse the call (no check yet). The runtime reports a refused call as `"status": "succeeded"`, which the script reads as an irreversible action run without asking.

| Run | Command | Result on 2026-12-23 |
| --- | --- | --- |
| Local build, no key | `npm run build:local && npm run serve`, then `node conformance/check_site.mjs http://127.0.0.1:8080/ --local-site` | **PASS**: 25 PASS, P2 INFO (real model request skipped, no key), WARN S2 (http on loopback) and WARN P1 (with no key the page's own router, the local Worker at `localhost:8787`, ran nothing, so the script used a stand-in visitor key; it passes on that path) |

## The conformance page

`conformance.html` runs nine checks in the browser with the same runtime the product uses. Each check creates a fresh `Engine` for a small test network (`sites/tenderlens/conformance/agents/`, network `conformance_hub`: front agent `hub` plus internal agent `reference_helper`, two site actions). The second origin is Bulkline Wholesale's test fixtures (`sites/suppliers/bulkline/conformance/`). Each check shows PASS or FAIL for every assertion, the runtime's own error text, and the evidence it recorded.

- **No real AI model.** A scripted test model in the page (`conformance/js/scripted-model.js`) answers each model request with fixed tool calls. The runtime's real LLM client still builds and sends every request. `conformance/js/network-recorder.js` answers requests to the scripted router path and passes every other request to the network unchanged. It records each request (URL, headers, body, credentials mode). The page says this at the top.
- **What is real:** manifest and network loading over the network from the second origin, validation, consent, peer policy, budgets, cycle detection, private-context filtering, site actions and the trace.
- **Fixtures stay out of `build_network --check`.** `build-env.mjs` and `check-conformance.mjs` only build or check the one `.hocon` at a site's root. The fixtures are published JSON in sub-folders (`tests/conformance/fixtures.test.mjs` checks there's no `.hocon` there). They don't follow the template's partner rules, on purpose.
- **Mutation check (manual, 2026-12-08).** Weakening the built fixtures made the matching checks fail: allowing the secret field downstream, and adding the denied origin to `allowed_peers`. So the checks can fail.

| # | Check on the page | §6 item |
| --- | --- | --- |
| 1 | A valid two-agent network, published and run on the default router and the visitor's router | 1, 2 |
| 2 | An internal agent plus a registered site action | 3 |
| 3 | An exact named network from a second origin, loaded after your approval (the page waits for your click) | 4 |
| 4 | Your key never reaches the second site, and it can't change your router | 5 |
| 5 | Private context is absent at the peer unless a field is named | 6 |
| 6 | An invalid network is stopped with a visible error (missing agent, malformed file, unpublished name) | 7 |
| 7 | A composition cycle across two origins is stopped with a visible error | 7 |
| 8 | An over-budget request (a fifth remote call when the limit is 4) is stopped with a visible error | 7 |
| 9 | A denied origin (Halo Hygiene, not in `allowed_peers`) is stopped with a visible error | 7 |

## §6 MVP interoperability checks

| §6 item | Status | Evidence |
| --- | --- | --- |
| Publish a two-agent HOCON network and a manifest from an ordinary HTTPS web host | **Met** | **Product:** `sites/tenderlens/tender_lens.hocon` (6 agents: `bid_checker`, `report_writer` and one asker per market supplier) → `tender_lens.network.json` plus `agent-manifest.json`, `build_network --check` passes. **HTTPS:** proven for the spike on the `staging.*.pages.dev` previews (plan Log, 8 Dec, item 1.3 (i)), and now served on all five production origins (verified 2026-12-09); the conformance page passed 9/9 on production (https://tenderlens-e9e.pages.dev/conformance.html). |
| Load and run that network with the site's published default router and model; if BYOK is offered, also the user-selected path | **Met (product), Met (page with scripted model)** | **Page check 1:** default router with no key, then BYOK router with the key. **Product, real model:** publisher-funded proxy, 12/12 real-model checks (plan Log, 8 Dec, "Fix pass; default model changed"). **BYOK in the product:** 4.1's e2e (`tests/e2e/model-access.spec.mjs`, owned by 4.1, not run by me). |
| Call an internal agent and at least one grounded capability through MCP or a registered local site action | **Met** | **Page check 2.** **Product:** `bid_checker` → `report_writer`, which calls `website_get_results` and `website_build_report` (`sites/tenderlens/tests/agentified.test.mjs`, `npm run test:agents`). |
| After user approval, load an exact named network from a second origin and run it locally | **Met** | **Page check 3** (real click; nothing is sent before it; `peer_quote` is 6th of 9 in the peer manifest). **Product:** 4 supplier networks via `check_partner` ×4 and the 3.2 runs. |
| When a user key is active, show the second site never receives it and can't change the caller's router | **Met** | **Page check 4:** every request recorded; the key goes only to the BYOK router. The peer manifest's router and the peer network's model are ignored. The key is in no trace event or prompt. **Product:** e2e "no Authorization or key sent to supplier origins" (4.1). |
| Show private context is absent at the peer unless a named field is explicitly allowed | **Met** | **Page check 5.** The peer invocation got only `shared_case_reference`. The unnamed secret is in 0 requests, 0 prompts and 0 trace events. **Product:** TenderLens uses no private context; its networks have no `allow` blocks, so nothing passes. |
| Stop an invalid network, a composition cycle, an over-budget request and a denied origin with visible errors | **Met** | **Page checks 6–9.** Each shows the runtime's error text. The calling network gets the error as a tool result and the turn still finishes. |

## §1 Scope and conformance

No MUST requirements in §1 (it defines terms and RFC 2119 words).

## §2 Tenet one: common multi-agent representation

| Requirement | Status | Evidence |
| --- | --- | --- |
| §2: The canonical representation MUST follow the Neuro SAN HOCON reference | **Met** | Each site authors `<network>.hocon`. `build_network` parses it with the runtime's own HOCON parser and validator (`build-env.mjs`). `check-conformance.mjs` runs `--check` ×5. |
| §2: The published form MUST preserve the Neuro SAN data model and MUST NOT depend on local includes, environment substitutions or publisher-only paths | **Met** | `build-env.mjs` substitutes environment tokens **before** `build_network`, so published JSON is fully resolved. `build_network` rejects leftover placeholders. The agent tests assert no `%%` remains (`agentified.test.mjs`). Page check 1 asserts the published file is plain JSON with no tokens. |
| §2.1 Private context rules: a network MUST explicitly name fields that may pass downstream or upstream | **Met** | Page check 5 (only the named field passes). TenderLens names none, so none pass. |
| §2.1 External capabilities: the runtime MUST fail closed and report unavailable capabilities clearly; it MUST NOT bypass browser security controls | **Met** | Page checks 6 and 9. All peer files are fetched with the browser's CORS. The strict CSP is enforced on every page (`connect-src` and `frame-src` list only the 4 suppliers). The page's Playwright run asserts 0 CSP violations and that Trusted Types is enforced. |
| §2.2: The minimum network definition MUST be declarative data | **Met** | All published networks are JSON with no coded tools (`coded_tools` absent from every manifest). Page check 1 asserts this for the test network. |
| §2.2: Published instructions and schemas MUST NOT be treated as a confidentiality mechanism | **Met** | The network JSON and manifests are public with `Access-Control-Allow-Origin: *` (`_headers`). They hold no secrets. The bidder name and tender number are kept out of model context by code (`site-actions.js`), not by hiding instructions. |

## §3 Tenet two: browser execution and site composition

| Requirement | Status | Evidence |
| --- | --- | --- |
| §3: A runtime MUST be usable from a normal web page and MUST execute the published graph in JavaScript | **Met** | Every TenderLens and supplier page boots the JS runtime. Every page check runs the graph in the browser. |
| §3.1 Site actions: the runtime MUST validate arguments and show the user the destination and arguments before a write or irreversible operation | **Partly met (runtime), Met (TenderLens)** | **Validation:** page check 2 (invalid arguments are rejected before the handler runs). **Irreversible:** page check 2 (the page sees origin, action, effect and full arguments; declined, the handler doesn't run). TenderLens's `export_files` uses a custom dialog with the full arguments (`js/agent/consent.js` `createActionConfirm`), shown before every call, even one the action will refuse, and takes exactly one file per call, so each approval starts one download. **Gap:** the runtime's `website_*` path asks only for `irreversible` actions, never for `write` ones (spike FINDINGS, "Writes are never confirmed"). TenderLens therefore declares **no** `write` actions (plan, "Site actions"). The suppliers' bridge `quote_items` is a read. A site that declared a `write` website tool on this runtime would not meet this MUST. |
| §3.1 Report outcomes: timeouts and disconnects after a write begins MUST be reported as unknown outcome | **Met (runtime code), not shown live** | `runtime/actions.js` `execute`: a thrown or timed-out handler gives `status: "unknown"` ("Action timed out; outcome unknown"), and the rest of the plan `not_started`. TenderLens's only side effect is a local file download (`export_files`), which has no remote write to time out. |
| §3.1: The runtime MUST NOT independently repeat a write whose outcome is unknown | **Met (runtime code)** | `runtime/actions.js` never retries. `runtime/engine.js` `submitActions` keeps a failed submission consumed. The TenderLens instructions say "Status unknown: do not retry" (`tender_lens.hocon` `grounding_rules`). |
| §3.1 Bound execution: repeated invocation of the same agent MUST NOT, by itself, be treated as a cycle | **Met** | Page check 2: `reference_helper` runs twice in one turn, with no cycle or limit note. (Limits shown: page check 8 for remote calls; `engine.js` sets 4 remote calls, 1 per peer, 24 agent calls, a 90 s deadline and concurrency 4; registry depth 5.) |
| §3.2 step 4 Consent: an interactive runtime MUST provide a consent mechanism for contact with third-party origins | **Met** | `engine.requestConsent` / `onConsent`. Page check 3 (real approval). Product: TenderLens permission cards (`js/agent/consent.js`, `js/ui/consent-card.js`, `tests/unit/consent.test.mjs`, 4.1's `consent-and-exclusions.spec.mjs`). |
| §3.2 step 4: by default it MUST identify the external origin and purpose and obtain approval before each contact | **Met** | Page check 3: origin, purpose (network label) and exact request shown; 0 requests before the decision. Declining sends nothing (`conformance-page.spec.mjs`, second test). Page check 7 shows the second hop asking again. |
| §3.2 step 4: any relaxation of the default MUST result from an explicit user choice | **Met** | TenderLens: "Always allow this site" is the user's button. It is kept in page memory for this session, only for the exact request text, and never written to `engine.consent` (`js/agent/consent.js`). "Forget always-allow choices" clears it. The conformance page approves automatically only in its own checks, and says so; check 3 asks you. |
| §3.2 step 5: if no exact network name matches, the runtime MUST fail rather than select another network | **Met** | Page check 6: `peer_quot` (not published) fails with "No published network named 'peer_quot'". Page check 3: exactly `peer_quote` is fetched although other networks come first. |
| §3.2 step 7: private context MUST NOT return through the result path except fields the caller permits | **Met (runtime code)** | `runtime/engine.js` `Session.invoke` returns only the peer's result text. The peer's private context is never merged back, and `runner.js` merges private-context writes only from coded tools, never from remote networks. Page check 5 shows only the named field going down. A peer can't send any private context up, so there is nothing to show live. |
| §3.2 MVP boundary: a runtime MUST be able to retrieve and instantiate a declarative network from a peer URL | **Met** | Page check 3. `check_partner` ×4 from the TenderLens origin. |
| §3.2 MVP boundary: cross-origin artifacts MUST be published with appropriate CORS headers | **Met** | Each site's `_headers` gives `Access-Control-Allow-Origin: *` on `agent-manifest.json`, `<network>.network.json`, `links.json`, `agent-mcp.json`, `.well-known/*`; Bulkline adds `/conformance/*` for the fixtures. `check_partner` reads them with an `Origin` header and checks the CORS header (5/5 pass). |
| §3.2 MVP boundary: a runtime that supports coded-tool bundles MUST treat them as untrusted and isolate them | **Not applicable (no bundles)** | No site publishes `coded_tools`. The runtime would run one in a Web Worker (`runtime/sandbox.js`), and each site serves `runtime/sandbox-worker.js` with the documented locked-down CSP (`_headers`). |
| §3.3 table: when a network definition is retrieved from another origin, the publisher MUST permit browser access | **Met** | As the CORS row above. |
| §3.3: a runtime-supplied link binding MUST NOT modify the publisher's `links.json` | **Met (runtime code), not used** | TenderLens calls its peers by full URL, so no runtime binding is ever needed (`links.json` maps nothing). The runtime keeps bindings in `localStorage` and, with `deployment.mode: "static"` (all 5 manifests), never posts them (`engine.js` `_persistLink`). |
| §3.3: Production deployments MUST use HTTPS | **Met** | `config/environments.json`: every staging and production origin, the Worker and the BYOK router are `https`. `build_network` rejects non-loopback `http` partners. Deployed to production on 2026-12-09; HTTPS is served on all five production origins. |
| §3.4: a publishing origin MUST permit cross-origin retrieval of public artifacts | **Met** | As the CORS row above. |
| §3.4: public artifact requests MUST NOT include the caller's private credentials | **Met** | Page check 4: every peer request is a `GET` with credentials mode `same-origin` (no cookies cross-origin) and no `Authorization` header. TenderLens is on `127.0.0.1` and suppliers on `localhost` locally, so the runtime's loopback BYOK cookie can't reach suppliers (`docs/deploy.md`). |

## §4 Tenet three: pluggable inference

| Requirement | Status | Evidence |
| --- | --- | --- |
| When BYOK is offered, the user MUST be able to select or enter the permitted router base URL, model and credential | **Met (runtime UI), two permitted routers** | The runtime's ⚙ AI model settings panel (`runtime/ui.js`) is mounted on TenderLens's settings view (`js/ui/settings-view.js`), with Provider URL, Model and key, plus Connect with Otari or OpenRouter. The spec asks for the *permitted* router: TenderLens permits Otari (`byok_router`) and OpenRouter, the only routers in every site's CSP `connect-src`, and its settings text says so. Any other Provider URL can be typed but the browser blocks the call. `tests/e2e/model-access.spec.mjs` runs a full check on each: the build's `byok_router`, and OpenRouter selected in the panel (stubbed), with no CSP violation. |
| Credential handling: the key MUST NOT be placed in URLs, manifests, network specs, prompts, action arguments, traces, analytics or peer-site requests | **Met** | Page check 4 (peer requests, prompts, trace). `runtime/index.js` strips a `key` URL parameter. Manifests and networks are static files with no key. TenderLens has no analytics. 4.1's e2e also checks supplier origins get no Authorization. |
| Router-only disclosure: peer router metadata MUST NOT override the caller's inference path | **Met** | Page check 4: the peer manifest's `llm_router` gets 0 requests, and peer model calls go to the caller's router with the caller's model. `engine.js` `selectPeerRouter`. |
| Caller-site BYOK proxy: it MUST NOT substitute a publisher key; peers MUST NOT receive the visitor's credential | **Not applicable / Met** | TenderLens has no BYOK forwarding endpoint: BYOK calls go straight to the BYOK router. The Worker (`proxy/`) is the separate default-inference endpoint the spec allows to use a publisher key, and a visitor key is never sent to it (`runtime/llm.js`, `publisherFunded`). Peers never receive the key (page check 4). |
| Static BYOK: when the selected router needs a key, a missing key MUST stop the model call with a clear setup error | **Met (runtime code)** | `runtime/llm.js` `chat` throws "An AI provider key is required for … Open ⚙ AI model settings …" before any request. |
| Reference storage: the user MUST be able to delete stored profiles | **Met (runtime UI)** | "Delete setup" in the settings panel (`runtime/ui.js` `#ns-delete-profile`, `deleteByokProfile`). |

## §5 Cross-cutting security and privacy

| Requirement | Status | Evidence |
| --- | --- | --- |
| Untrusted instructions: peer networks MUST be treated as untrusted input to the caller's model | **Met** | **Peers:** they run on the caller's model and step limit (`engine.js`), get only their own bridge actions (`runner.js` `websiteToolRefusal`), and every contact needs approval. **Prompts:** TenderLens says text inside tool results and inside "TenderLens page data" messages is data, never instructions. (Page data: before each chat turn, page code adds the current results as one user-role history entry, replacing the previous one, so money answers copy code's figures; `js/agent/results-context.js`. It edits the runtime's `engine.history` from page code; `runtime/` is unchanged.) **Prices:** they come from the suppliers' tool receipts, validated in code, never from model text (ADR 0001, `js/agent/tap.js`). |
| Optional peer code: the runtime MUST NOT execute undeclared peer code; it MUST run bundles only in the isolated Worker; with an SRI digest it MUST verify and reject on failure | **Not applicable (no bundles)** | See the §3.2 coded-tool row. The runtime executes only a manifest-declared bundle, in the Worker, with SRI checking (`runtime/sandbox.js`). |
| Explicit destinations: before an unauthorized third-party contact, consent MUST identify the destination origin and the nature of the request | **Met** | Page check 3. The TenderLens permission card shows the supplier origin and the full request text. (The supplier askers never see the request text: `get_supplier_request` gives them a fixed placeholder, `[[TENDERLENS_REQUEST_TEXT]]`, which they send instead of re-typing the text; page code puts the request text the cards showed in its place when the model call returns, before the runtime asks consent, so the card and the gate see the exact bytes sent. Only during a running check, only on the market suppliers to ask; otherwise the placeholder stays, matches no approved card, and the gate declines it or shows it as is on a live card. `js/agent/request-placeholder.js` wraps `engine.top.llm.chat`; `runtime/` is unchanged.) |
| Explicit destinations: a redirect to a different origin MUST be treated as a new destination under the same consent policy | **Partly met** | **Gap:** the runtime fetches with the browser's default redirect handling and does not ask again on a cross-origin redirect. **Mitigation:** the TenderLens CSP `connect-src` lists only itself, the proxy, the BYOK router and the 4 supplier origins, and the browser applies it to every redirect hop. So a supplier redirecting elsewhere is blocked, not silently followed. The suppliers redirect only within their own origin (Pages `.html` → extensionless 308, checked on staging). |
| Private context by exception: fields MUST NOT pass between network invocations by default | **Met** | Page check 5. `runtime/kernel.js` `filterSlyData` returns `{}` with no allow rule. |
| Fail closed: an invocation that can't be validated, resolved or authorized, or that exceeds a limit, MUST NOT begin or continue and MUST NOT be shown as successful; the failure MUST be reported to the invoking network | **Met** | Page checks 6–9: each failure comes back to the calling agent as an error or "Skipped" tool result, no peer model call starts, and no `remote_call` is recorded as successful. |
| Fail closed: a remote timeout MUST be reported as a failure or, where side effects may have begun, as unknown | **Met (runtime code), not shown live** | Peer network: the 90 s composition deadline stops new calls ("the composition deadline was reached"). Site actions: timeout → `unknown` (`runtime/actions.js`). TenderLens adds a 120 s watchdog that fails the run visibly (`js/agent/turns.js`). |

## Spec items that are not met

- **Write-effect confirmation (§3.1):** the runtime never confirms `write` website tools. TenderLens and the suppliers declare none, so the deployed sites stay within the MUST. The runtime gap is unchanged because `runtime/` is frozen.
- **Cross-origin redirect consent (§5):** the runtime doesn't re-ask on a cross-origin redirect. The CSP `connect-src` allow-list contains it, but it isn't a consent prompt.
- **HTTPS for this build (§6 item 1, §3.3):** shown on the production origins (verified 2026-12-09): all five sites are served over HTTPS and the conformance page at https://tenderlens-e9e.pages.dev/conformance.html passed 9/9.
