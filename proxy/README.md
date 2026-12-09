# TenderLens model proxy (Cloudflare Worker)

The publisher-funded model router from [ADR 0002](../docs/decisions/0002-cloudflare-hosting-and-publisher-funded-proxy.md).
Visitors chat with no key: the Worker adds the server-held Otari key and keeps spend inside
the caps. Visitors who add their own key go straight to Otari (`byok_router`) instead.

- `src/index.js`: the Worker (routing, checks, upstream call, streaming).
- `src/budget-do.js`: `BudgetDurableObject` (SQLite-backed), one global instance holding all
  spend and per-visitor counters.

## Endpoints

| Route | What it does |
| --- | --- |
| `POST /v1/chat/completions` | OpenAI-compatible chat, streaming (SSE) or not. No client auth. |
| `GET /v1/models` | Static list of the allow-listed models, default first (no upstream call). |
| `GET /usage` | `{ date_utc, today: { spent_microdollars, cap_microdollars }, total: {...}, budget_available }`. No visitor data. "Spent" includes in-flight reservations. |
| `OPTIONS *` | CORS preflight. |

## Rules it enforces

- **Body allow-list**: only `model, messages, stream, stream_options, max_tokens,
  temperature, top_p, stop, tools, tool_choice, parallel_tool_calls, response_format, seed,
  presence_penalty, frequency_penalty` go upstream; everything else is dropped. This covers
  what the vendored runtime's `llm.js` sends (`model, messages, stream, tools, tool_choice`).
  Tools other than `type: "function"` and message content parts other than `type: "text"`
  get 400.
- **Reasoning control** `UPSTREAM_REASONING_CONTROL_FIELDS` (default `""`, off; the current
  model has no reasoning mode, so leave it off): a JSON
  object set on every upstream body, overriding the client. Which field Otari honours for
  Qwen is **unconfirmed**: candidates are `{"reasoning_effort":"low"}` (OpenAI-style) or
  `{"enable_thinking":false}` (Alibaba's own API). Confirm against Otari before setting.
  Meanwhile `max_tokens` bounds the output (reasoning tokens normally count towards it).
- **`model_mismatch` log** when the reply's `model` differs from the requested one.
- **Origin allow-list** (`ALLOWED_ORIGINS`, the five site origins of that environment). An
  unlisted Origin gets 403 on every route; chat also needs an Origin. Requests without Origin
  (curl, monitoring) may read `/usage` and `/v1/models`.
- **CORS on every response**, errors and 429s included, for listed origins
  (`Access-Control-Allow-Origin: <origin>`, `Vary: Origin`). Unlisted origins get no
  Allow-Origin. Preflight allows `GET, POST, OPTIONS` and only the `Content-Type` header.
- **Model allow-list**: the keys of `ALLOWED_MODEL_PRICES` (so every allowed model has a
  price). A missing `model` becomes `DEFAULT_MODEL`; any other model gets 400.
- **`max_tokens` is clamped, not rejected**: the runtime sends no `max_tokens`, so a missing
  or larger value becomes `MAX_TOKENS_CAP`. `max_completion_tokens` is folded into it and
  removed. Non-positive values get 400. `n` other than 1 gets 400.
- **Body cap** `REQUEST_BODY_MAX_BYTES`: 413, checked by Content-Length and while reading.
- **Streaming**: `stream_options.include_usage` is forced on; bytes pass through unchanged.
- **Headers upstream**: only `Content-Type`, `Accept` and the server `Authorization`. The
  visitor's `Authorization`, cookies and other headers are never forwarded. Upstream headers
  other than `Content-Type` are not returned. Redirects are not followed
  (`redirect: "manual"`; a 3xx is an upstream error). `UPSTREAM_BASE_URL` must be `https`
  (plain `http` only for a loopback mock router), or the Worker answers 500.
- **Budget (reserve, then reconcile)**: before the upstream call the Durable Object reserves
  the worst case (every body byte priced as a prompt token, plus `max_tokens` output) and
  checks `DAILY_SPEND_CAP_MICRODOLLARS` ($5, per UTC day), `TOTAL_SPEND_CAP_MICRODOLLARS`
  ($20), the per-visitor `PER_VISITOR_DAILY_SPEND_CAP_MICRODOLLARS` (local default $0.50; $1.50 on staging and
  production, 30% of the daily cap) and the per-visitor `PER_VISITOR_HOURLY_REQUEST_LIMIT` /
  `PER_VISITOR_DAILY_REQUEST_LIMIT`. A visitor is a full IPv4 address or an IPv6 /64.
  Afterwards it replaces the reservation with the reported usage:
  - completed (streaming or not) with `usage`: actual cost;
  - upstream refused with 400–429 (incl. 402) or 424: 0;
  - 3xx, 5xx, timeout, unreachable, broken or cancelled stream, or no `usage`: the worst
    case stays charged (the provider may have billed it).
  A reservation is booked to the UTC day it was made on, even if it reconciles after
  midnight.
- **Over a limit**: 429, `Content-Type: text/plain`, `Retry-After` (none for the total cap,
  which does not reset), and a message for the
  visitor that suggests adding their own key, e.g. "Free demo budget used up today. Add your
  own key in AI model settings." Upstream answers are mapped too, both as plain-text 429
  (the status the TenderLens UI answers with its "Use your own key" button):
  - 401, 402 (out of funds), 403, 404, 424 (e.g. `provider_not_configured`): "The free
    site-paid AI model is currently unavailable. Use your own key in AI model settings.",
    no `Retry-After`, reservation released to 0;
  - 429 (provider rate limit): "busy, try again shortly", `Retry-After: 60`.
  The log records `upstream_status` and the body's `code` (`code` or `error.code`) only,
  never the message or detail (they can carry a URL with the Otari organisation id).
- **Upstream timeout** `UPSTREAM_TIMEOUT_MS` (idle time: waiting for headers, then between
  chunks): 504 before headers; mid-stream, the stream is cut. Unreachable or non-2xx
  upstream: 502 (the provider's error body is not passed on; the log has its status).
- **One retry**: an upstream 502, 503 or 504, or a network error, before any reply reached the
  browser is retried once after 300-799 ms, within the same `UPSTREAM_TIMEOUT_MS` deadline
  (only if at least half of it is left), and not if the visitor has disconnected (checked
  before and after the wait). One reservation and one reconcile per visitor request; the
  visitor's request counts go up by one. The reconcile charges the last attempt's cost (by
  the rules above) plus the worst case for each failed attempt, since a 5xx or network error
  may have been billed. That can put recorded spend over a cap by up to one worst case per
  retry; the next request is then refused. Logged as `upstream_retry`; `chat_completion`
  carries `upstream_attempts`, `actual_microdollars` (last attempt) and
  `charged_microdollars`.
- **Visitor-facing errors are plain text** (403, 413, 429, 502, 503, 504) so the runtime
  shows them as written; developer errors (400, 404, 405, 500) are OpenAI-style JSON.
- **Misconfiguration** (missing secret or var): 500 `proxy_not_configured`; the log names the
  variable, never its value.

## Logs and spend alert

One JSON line per chat request (`event: "chat_completion"`, outcome, status, model,
reserved and actual micro-dollars, duration, `visitor_ip_hash`). The IP hash is the first
32 hex digits of SHA-256(`IP_HASH_SALT:ip`), from `CF-Connecting-IP`. Raw IPs, keys and
prompt or reply text are never logged. Workers Logs is on (`[observability]`).

The first time daily or total spend reaches `SPEND_ALERT_PERCENT` (80%) the Durable Object
logs one `{"event":"spend_alert","cap_scope":"daily"|"total",...}` line. Watch for it in
Workers Logs or with `wrangler tail` (filter on `spend_alert`).

**Top-up / cap change needs Ryan's approval.** To raise a cap: edit the var in
`wrangler.toml`, then redeploy (approval required). To top up: add Otari credit (approval
required). Prepaid Otari credit stays the hard backstop.

## Configuration

Money is integer **micro-dollars** (1 USD = 1,000,000). Prices are micro-dollars per million
tokens in `ALLOWED_MODEL_PRICES`, a TOML table (or a JSON string with `--var`):

```toml
ALLOWED_MODEL_PRICES = { "alibaba/qwen3-30b-a3b-instruct-2507" = { input_microdollars_per_million_tokens = 130000, output_microdollars_per_million_tokens = 400000 } }
```

**Current prices: $0.13 per million prompt tokens, $0.40 per million completion tokens**
(`130000` / `400000`), about 30% above Otari's list prices:

- Model ID `alibaba/qwen3-30b-a3b-instruct-2507` (no reasoning mode) confirmed via Otari's
  `GET /api/v1/models` on 2026-12-08; list price $0.10 / $0.30 per M prompt / completion
  tokens. It replaced `alibaba/qwen3.8-flash`, which was unreliable on Otari (see ADR 0002
  amendment).
- Otari lists only `tools`, `tool_choice`, `response_format` and `temperature` (plus the
  basics) as supported parameters for it; nothing here depends on a reasoning field, and
  `UPSTREAM_REASONING_CONTROL_FIELDS` stays off.
- Otari's response `usage` also includes `cost_usd`. It could later replace the token-price
  calculation as the reconcile source; not implemented (prices stay the source of truth).

> **Pre-deploy (hard requirement, every environment):** re-confirm the model ID from Otari's
> `GET /api/v1/models` and its real prices, and set `DEFAULT_MODEL` / `ALLOWED_MODEL_PRICES`
> to that ID with prices **at or above** Otari's. Never deploy on unconfirmed prices: the
> caps are only as accurate as these numbers. (Also listed in `docs/deploy.md`.)
 Per-visitor limits: local 200/hour, 600/day; staging and production 600/hour, 2000/day,
raised for judging (several judges may share one office IP; a price check is about 15
model calls). The $5/day and $20 total caps still bound spend.

| Environment | Section | Worker | Origins | Upstream |
| --- | --- | --- | --- | --- |
| local | top level (never deployed) | `tenderlens-proxy-local` | `http://127.0.0.1:8080`, `http://localhost:8081-8084` | mock router `http://localhost:8790/v1` |
| staging | `[env.staging]` | `tenderlens-proxy-staging` | `https://staging.<project>.pages.dev` ×5 | `https://api.otari.ai/api/v1` |
| production | `[env.production]` | `tenderlens-proxy` | `https://<project>.pages.dev` ×5 | `https://api.otari.ai/api/v1` |

Each environment has its own vars, migrations and Durable Object (so its own budget). The
top level is local so that a `wrangler deploy` without `--env` can't ship production
settings; `scripts/deploy.mjs` always passes `--env staging` or `--env production`. The
origin lists must match `config/environments.json` (a unit test checks this).

**The real workers.dev subdomain is still TBD** (`todo-account-subdomain` in
`config/environments.json`).

Secrets, per environment, never in git: `OTARI_API_KEY` and `IP_HASH_SALT`. Deployed: `wrangler
secret put <NAME> --env <staging|production>` in `proxy/` (Ryan's approval required). Local: copy `.dev.vars.example`
to `.dev.vars` (gitignored).

## Run and test

```shell
npm run test:unit                         # from the repo root; mocked upstream, no network
cd proxy
../node_modules/.bin/wrangler dev     # local top-level config, http://127.0.0.1:8787, needs .dev.vars
# or, with no real key (fine against the mock router; /usage always works):
../node_modules/.bin/wrangler dev --var OTARI_API_KEY:dummy --var IP_HASH_SALT:dummy
```

Deploys go through `node scripts/deploy.mjs <staging|production> --confirm`, only with
Ryan's explicit OK (see `docs/deploy.md`).
