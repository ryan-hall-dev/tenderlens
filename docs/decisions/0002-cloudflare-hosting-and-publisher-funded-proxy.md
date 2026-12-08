# 0002: Cloudflare hosting and a publisher-funded model proxy

Date: 2026-12-07 · Status: accepted (Ryan approved hosting and the spend cap)

## Context
Judges must be able to test free and without restriction, so they shouldn't need their own key. The spec allows a publisher-funded router (`llm_router.publisher_funded: true`) as long as the visitor's key goes only to a separate `byok_router`. Five static sites need separate HTTPS origins and CORS headers on their public JSON.

## Decision
- **Sites:** five Cloudflare Pages projects (`*.pages.dev`), deployed with `wrangler pages deploy`. Headers come from each site's `_headers` file.
- **Proxy:** a Cloudflare Worker implementing the runtime's publisher-funded contract.
  - It accepts `POST /v1/chat/completions` with no `Authorization` header and adds the server-held Otari key (`wrangler secret`).
  - Responses are streamed unchanged. CORS includes preflight and error responses.
  - It enforces a model allow-list, a `max_tokens` cap and a body-size cap.
  - A SQLite Durable Object enforces a **$5/day and $20 total** spend cap (Ryan-approved) plus per-visitor (IP) hourly and daily limits.
  - At the limit it returns 429 with plain text: "Free demo budget used up today. Add your own key in AI model settings."
- **Backstop:** prepaid Otari credit is the hard limit.
- **Fallback:** `byok_router` is `https://api.otari.ai/api/v1` (to be confirmed against Otari's `/models`).

## Consequences
- Hosting is $0; model costs are about $0.01–0.02 per check.
- The proxy pays for market supplier model calls too, because peers run on the caller's router.
- Deploying and setting secrets need Ryan's explicit approval each time (a high-impact action).
- Create all five Pages projects early (Cloudflare restricts new projects in an account's first 48 h).

## Amendment 2026-12-08: default model
The default (and only allow-listed) model changes from `alibaba/qwen3.8-flash` to `alibaba/qwen3-30b-a3b-instruct-2507` (Ryan approved). On Otari, qwen3.8-flash was unreliable: it was routed to a provider without a configured credential (424 `provider_not_configured`) and failed many calls after the credit top-up. The replacement is an instruct model without a reasoning mode; Otari lists it at $0.10 / $0.30 per million prompt / completion tokens and the Worker prices it at $0.13 / $0.40 (about 30% margin). All five sites' `llm_config.model_name` and every Worker environment use the new ID. The rest of this decision is unchanged.
