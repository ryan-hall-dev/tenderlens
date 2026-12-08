# Critical-path spike (task 1.3): findings
Date 2026-12-07 · runtime e648b7e copied unedited · Playwright 1.65.2 Chromium (headless shell; the scripted checks were also re-run in full Chromium). Evidence JSON is written to `spikes/critical-path/dist/evidence/` on each run.

## Verdict per item
- **(a) PASS.** All 4 `remote_call` spans end ok. Each supplier agent was offered only `website_quote_items` (bridge read, input `{request_text}`, callerOrigins = TenderLens origin). `check_partner` passes for all 4 suppliers from `http://127.0.0.1:8080`.
- **(b) PASS.** 4 receipts captured; in each, `args.request_text === result.request_text ===` the expected text, 5 items, integer cents. Rule test: only the valid case is accepted. Rejected: no active run, status unknown, excluded origin, another action, wrong format, mismatched request_text, fractional cents, duplicate per origin, anything after the run ended.
- **(c) PASS.** Pre-collected consent: 4 gate calls, 4 matched, no live card. Excluded Halo auto-declined with no card. Cartwheel's stale approval text showed the runtime's live card and Decline was honoured. Zero requests reached either declined origin; 2 receipts captured. "always" never reaches `engine.consent` (see pitfalls).
- **(d) PASS.** Turns start via `#ns-input` + `#ns-send`; completion comes from the trace `run` span end (status ok). A second click during a turn gets "busy" and the running check still gets 4 receipts.
- **(e) PASS (scripted).** Caller 3 model calls (get request → 4 parallel hand-offs in one reply → final); supplier 8 calls. Browser → stub 8787 → router 8790. Model `alibaba/qwen3.8-flash`. 0 browser Authorization headers.
- **(e-real) BLOCKED** — waiting on Ryan's `proxy/.dev.vars`. Model id and Otari base URL still unconfirmed.
- **(f) PASS (scripted); real latency/tokens BLOCKED.** Simulated per-call latency 0 ms → 0.1 s total; 3 s → 15.2 s; 8 s → 40.1 s; 20 s → 100.2 s, still ok with 4 receipts. A check is 5 sequential model rounds. Estimated ~10.4k tokens per check (5 lines; chars ÷ 4).
- **(g) PASS.** TenderLens CSP: `script-src 'self'`, `style-src 'self' 'unsafe-inline'`, `connect-src` self + proxy + BYOK router + 4 suppliers, `frame-src` 4 suppliers, `frame-ancestors 'none'`, `require-trusted-types-for 'script'`, `trusted-types agentify-website`. Bridge gets CSP with Trusted Types and no frame-ancestors/X-Frame-Options (via `!` detach). Sandbox worker gets the documented CSP. Zero `securitypolicyviolation` events across every flow; a plain-string `innerHTML` throws, proving the collector works.
- **(h) PASS, with caveat.** Custom dialog shows `export_files on http://127.0.0.1:8080 (irreversible)` and full JSON args. Approve → 3 downloads with correct contents; Cancel → 0 downloads and receipt `status:"cancelled"`; direct "Approve & download" (no model) → 3 downloads. Caveat: `acceptDownloads` may bypass Chrome's multiple-download prompt — manual check in a real Chrome profile still owed.
- **(i) BLOCKED** — needs Ryan's explicit OK and Cloudflare login. Steps below.

## Runtime API (read from source)
- **`boot(rootSelector="#app", opts)`** → `{engine, trace, actions:{register, refreshHostForms}}`. opts: `originUrl`, `sandboxWorkerUrl`, `byokKey`, `router`, `model`, `runner`. Sets `window.__nsweb={engine,trace}`. `mountApp` sets `engine.onConsent`, `onActionConfirm`, `onLinkRequired`, `setActionWindowPrompt` during boot — override only after boot resolves.
- **`engine.onConsent = async info => "allow"|"always"|"decline"`** via `engine.requestConsent` (serialised). Peer info: `{kind:"network", peerLabel, peerOrigin, requestText, est:{totalTokens,costText}}`. **`peerOrigin` is a host** (e.g. `localhost:8081`); `requestText` is the full `args.request`. Consent precedes any peer contact and budget use. Decline → model gets "The user declined to contact <host>…", trace note `consent`/`declined`.
  - Pitfalls: a falsy return means ALLOW (`decision || "allow"`). Returning "always" stores the host in `engine.consent` (`Map<host,"always">`) and `onConsent` is never called again for that host, whatever the text.
- **`engine.actions.execute(plan, confirm, invocationId) → receipts|null`**. `plan=[{entry,args}]`, `entry={ref,name,base,network,effect,availability,callerOrigins,inputSchema,…}`. Receipt `{action:ref, requestId:"<inv>:<i>", status:"succeeded"|"unknown"|"not_started", result|error}`; `null` if confirm false. **Receipts carry neither origin nor args** — take them from `new URL(plan[i].entry.base).origin` and `plan[i].args`. Peer bridge actions are registered into the caller's registry by `registerRemoteActions` and run via `ctx.actions.execute(plan, async()=>true, uuid)`, so wrapping the instance `execute` once catches them.
- **`engine.onActionConfirm = async items => boolean`**, items `[{action, description, origin, effect, arguments}]`. Fires only for irreversible local website tools. false → `{status:"cancelled", message:"Customer declined; nothing was submitted."}`. Writes are never confirmed.
- **Website tools:** must be in `manifest.actions.agentTools`. The top site gets local actions; peers get only bridge actions.
- **Trace:** `TraceBus extends EventTarget`; `trace.events[]`; event `"event"` detail `{phase start|update|end|note, kind, id, parent, seq, t, wall, status}`. Run span `kind:"run"` (start has `input`; end has status `ok|error`). Other kinds: `remote_fetch`, `remote_call`, `model_call` (end has `usage`), `tool`. Notes: `consent`, `composition_limit`, `agent_result`.
- **Chat UI:** `#ns-input`, `#ns-send`, `#ns-newchat`. `.ns-inputbar` always has `data-turn-active` ("false" idle, "true" during a turn). Send during a turn steers it.
- **Per-turn limits:** `maxRemoteCalls 4`, `maxCallsPerPeer 1`, `maxAgentCalls 24`, deadline now+90 s, concurrency 4. The deadline is only checked when a new remote call or agent invocation starts; in-flight calls are not cut off.
- **Bridge:** fresh hidden iframe per read (+ one per peer for discovery); popup fallback after 10 s.
- **Routing:** peers run on the caller's router/model. `LlmClient` sends no `max_tokens`/`stream_options`. Publisher-funded router gets no Authorization. A text/plain error body is shown verbatim.

## Recommended plan adjustments
1. Turn guard: check `data-turn-active === "true"`, before starting a run.
2. Consent gate: match `new URL(origin).host === info.peerOrigin`; always return explicit "allow"/"decline" (never falsy or "always"); keep "always" in TenderLens's own store; "Forget" clears it plus `engine.consent`.
3. Tap: origin from `entry.base`, args from `plan[i].args`, filter on `entry.name`, reject duplicates. `sources/tenderlens/js/receipt-tap.js` can seed 3.2.
4. 90 s is not a hard cut-off; keep the 120 s watchdog. 2+2 split only if real latency > ~20 s per call. No retry or 5th supplier in one turn.
5. `partner_rules` stays verbatim; `bid_checker` adds an explicit override line; verify in 5.1.
6. Proxy 2.6 must inject `stream_options.include_usage` and cap `max_tokens`.
7. (h): manual check in real Chrome, or export a single file.
8. Hosting: confirm `_headers` `!` detach and Pages' `.html` redirect for `bridge/action-bridge.html` on first staging deploy.
9. `cruse` block optional (warning only).

## Commands (repo root)
- Full run (~3 min): `npx playwright test --config spikes/critical-path/playwright.spike.config.mjs`
- Fast subset (~15 s): add `--grep-invert latency`
- Full Chromium: prefix `SPIKE_BROWSER_CHANNEL=chromium`
- Real model: `SPIKE_UPSTREAM=otari npx playwright test --config spikes/critical-path/playwright.spike.config.mjs --grep @real-model`
- Build only: `node spikes/critical-path/build.mjs local`
- Check a supplier: `node vendor/agentic-web/skills/agentify-website/scripts/check_partner.mjs http://localhost:8081/bulkline_quotes --origin http://127.0.0.1:8080`

## (i) Staging deploy steps (not run; needs Ryan's OK)
1. Ryan logs in to Cloudflare; the coordinator creates the 5 Pages projects and fills the workers.dev subdomain in `config/environments.json`.
2. Proxy: deploy the 2.6 Worker (`--env staging`) and set its secret, or deploy only the sites and test with BYOK.
3. `node spikes/critical-path/build.mjs staging`
4. Per site: `npx wrangler pages deploy spikes/critical-path/dist/staging/<siteId> --project-name <project> --branch staging`
5. Verify headers with `curl -sI`, `check_partner` against staging origins, one manual Chrome run with no CSP errors and 4 receipts.
6. Rollback: delete the preview deployments.

## Secrets scan
`spikes/` grepped for key patterns: no matches. `OTARI_API_KEY` appears only as a variable name. `dist/` is gitignored.
