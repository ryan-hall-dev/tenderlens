# Environments, builds and deploys

> **Deploys are public and need Ryan's explicit OK every time** (staging included), as do
> setting Worker secrets and touching production. Nothing in tests or builds deploys.

## Environments

`config/environments.json` lists the five sites and, per environment (`local`, `staging`,
`production`), each site's origin, the proxy (Worker) URL and the BYOK router base URL.

| Site id | Source | Pages project | Pages host | Local origin |
| --- | --- | --- | --- | --- |
| `tenderlens` | `sites/tenderlens` | `tenderlens` | `tenderlens-e9e.pages.dev` | `http://127.0.0.1:8080` |
| `bulkline` | `sites/suppliers/bulkline` | `bulkline-wholesale` | `bulkline-wholesale.pages.dev` | `http://localhost:8081` |
| `umzimvelo-hardware` | `sites/suppliers/umzimvelo-hardware` | `umzimvelo-hardware` | `umzimvelo-hardware.pages.dev` | `http://localhost:8082` |
| `cartwheel` | `sites/suppliers/cartwheel` | `cartwheel-online` | `cartwheel-online.pages.dev` | `http://localhost:8083` |
| `halo-hygiene` | `sites/suppliers/halo-hygiene` | `halo-hygiene` | `halo-hygiene.pages.dev` | `http://localhost:8084` |

The TenderLens project is named `tenderlens`, but its host is `tenderlens-e9e.pages.dev`
because `tenderlens.pages.dev` was taken. Deploys use the project name; origins (in
`siteOrigins`) use the host. `proxy/wrangler.toml` `ALLOWED_ORIGINS` must list the same
origins (`proxy/test` checks this).

Other local ports: Worker (`wrangler dev`) `8787`; mock model router `8790` (it is the local
BYOK router and the Worker's upstream in tests). Only loopback `http` passes the runtime's
`build_network` checks; everything else must be `https`.

**Why TenderLens is on `127.0.0.1` and everything else on `localhost`:** on loopback hosts the
runtime copies saved BYOK setups (keys included) into a cookie for that host name, readable on
every port (`runtime/byok.js`). If TenderLens shared a host name with the suppliers, a
visitor's key would ride along on bridge requests to supplier origins. Different host names
keep TenderLens's cookie away from the suppliers, the Worker and the mock router. Both names
resolve to loopback; `serve-all` binds `127.0.0.1` for both (browsers and Node fall back from
`::1` to `127.0.0.1` for `localhost`).

- **staging**: `https://staging.<pages host>` (Pages preview branch `staging`), Worker
  `https://tenderlens-proxy-staging.<subdomain>.workers.dev`.
- **production**: `https://<pages host>` (branch `main`), Worker
  `https://tenderlens-proxy.<subdomain>.workers.dev`.
- BYOK router for staging/production: `https://api.otari.ai/api/v1` (confirm against Otari's `/models`).

The workers.dev subdomain is still `todo-account-subdomain` in the config (it is set on the
first Worker deploy). Building or deploying staging/production fails until it is filled in.

The five Pages projects were created (empty) with
`wrangler pages project create <project> --force`. Cloudflare now
steers new Pages projects to Workers by default, and `--force` only skips that prompt on
**create**; it is never used for deploys. `wrangler pages deploy --project-name <project>`
targets these projects directly.

## Placeholder tokens

Write these in site sources instead of hard-coded URLs. `scripts/build-env.mjs` replaces them
in text files (`.html .js .mjs .json .hocon .css .txt .md .csv .svg .xml .webmanifest`,
`_headers`, `_redirects`). Any `%%name%%` that is not in the table below (including lowercase
or hyphenated misspellings) fails the build. Files without a token, and everything in
`runtime/` and `samples/`, are copied byte-for-byte.

| Token | Value | Example (local) |
| --- | --- | --- |
| `%%ORIGIN_TENDERLENS%%` | TenderLens origin | `http://127.0.0.1:8080` |
| `%%ORIGIN_BULKLINE%%` | Bulkline Wholesale origin | `http://localhost:8081` |
| `%%ORIGIN_UMZIMVELO_HARDWARE%%` | Umzimvelo Hardware origin | `http://localhost:8082` |
| `%%ORIGIN_CARTWHEEL%%` | Cartwheel Online origin | `http://localhost:8083` |
| `%%ORIGIN_HALO_HYGIENE%%` | Halo Hygiene Distributors origin | `http://localhost:8084` |
| `%%PROXY_URL%%` | Worker origin (no path) | `http://localhost:8787` |
| `%%BYOK_ROUTER_BASE_URL%%` | BYOK router base URL | `http://localhost:8790/v1` |
| `%%BYOK_ROUTER_ORIGIN%%` | Its origin, for CSP `connect-src` | `http://localhost:8790` |

Origins never have a trailing slash. The publisher-funded router `base_url` in a manifest is
`%%PROXY_URL%%/v1`; a network URL is `%%ORIGIN_BULKLINE%%/<network_name>`.

## Build

```shell
npm run build:local        # or build:staging / build:production
```

**local vs staging/production:** a local build warns about and skips a missing site folder,
`.hocon`, `agent-manifest.json`, shared source, catalogue or sample folder. Staging and
production builds fail on any of them. Broken sources always fail. A secrets file in a site
source (`.env*`, `.dev.vars*`; `*.example` templates are skipped) always fails the build.

1. `scripts/copy-assets.mjs <env>` copies, into the site folders (`shared/` and `samples/` are
   cleared first):
   - the vendored runtime → `<site>/runtime/` (all 5 sites, replaced whole);
   - `shared/request-format.js` → `<site>/shared/` (all 5 sites);
   - `shared/quote-engine.js` → `<supplier>/shared/`, `data/catalogues/<siteId>.json` → `<supplier>/data/catalogue.json`;
   - `data/bids/*.csv`, `data/template/*.csv` → `sites/tenderlens/samples/`.

   These copies are generated and gitignored (`sites/**/runtime/`, `sites/**/shared/`,
   `sites/suppliers/*/data/catalogue.json`, `sites/tenderlens/samples/`), so don't author files
   there. The one committed frozen copy of the runtime is `vendor/agentic-web/`.
2. `scripts/build-env.mjs <env>` recreates `dist/<env>/<siteId>/`, substitutes the tokens, then
   runs the vendored `build_network.mjs <network>.hocon --manifest agent-manifest.json` in each
   built site. `dist/local` keeps each site's `tests/` (for `npm run test:agents`);
   staging/production leave it out.

## Serve locally

```shell
npm run serve              # node scripts/serve-all.mjs local [--dist-directory <path>]
```

One port per site from the table above, bound to loopback. It applies each site's `_headers`
file (Cloudflare syntax: `*` splats, `:name` segments, `! Header` to detach), sets
`Cache-Control: no-store`, serves `index.html` for directories and refuses paths outside the
site. It does not copy Cloudflare Pages' own default headers or its `.html`-stripping
redirects, so check those on staging.

Local key caution: even with the split host names above, use a low-limit key for local BYOK
checks and delete the saved setup afterwards (the cookie lasts 180 days).

## Deploy (Ryan's explicit OK required)

```shell
npm run build:staging
node scripts/deploy.mjs staging              # prints the plan only
node scripts/deploy.mjs staging --confirm    # deploys
```

Production is the same with `production`. The script deploys the Worker first
(`wrangler deploy --env <staging|production>` in `proxy/`, from `wranglerEnvironment`), then each site with
`wrangler pages deploy dist/<env>/<siteId> --project-name <project> --branch <staging|main>`.
It uses the project's `node_modules/.bin/wrangler`. Before deploying anything it checks that
`proxy/wrangler.toml` exists and that every `dist` site has `runtime/` and its
`<network>.network.json`, then stops at the first failure. Production branch `main` must be the production branch set
on each Pages project.

The top level of `proxy/wrangler.toml` is the local-only config (`wrangler dev`, mock
router upstream); staging and production are `[env.staging]` (Worker
`tenderlens-proxy-staging`) and `[env.production]` (Worker `tenderlens-proxy`), each with
its own vars and Durable Object budget. `wranglerEnvironment` is `null` for local because
the top level is not a named wrangler environment (`--env local` would fail).

### Pre-deploy checklist (Worker)

- [ ] **Confirm the model ID and price on Otari** (`GET https://api.otari.ai/api/v1/models`
      and its pricing). Set `DEFAULT_MODEL` and `ALLOWED_MODEL_PRICES` in that environment's
      section of `proxy/wrangler.toml` to the real ID, with prices **at or above** Otari's
      real per-token prices. Last confirmed 2026-12-08:
      `alibaba/qwen3-30b-a3b-instruct-2507` via `/models`; list prices $0.10 / $0.30 per M
      prompt / completion tokens; configured $0.13 / $0.40 (~30% margin). It replaced
      `alibaba/qwen3.8-flash` (unreliable on Otari; ADR 0002 amendment). Otari's
      `usage.cost_usd` is a possible future reconcile source (not used yet).
- [ ] Secrets set for that environment (Ryan's approval):
      `wrangler secret put OTARI_API_KEY --env <staging|production>` and
      `wrangler secret put IP_HASH_SALT --env <staging|production>` (run in `proxy/`).
- [ ] Prepaid Otari credit in place (the hard backstop).

Rollback: redeploy the previous commit's `dist/<env>` or roll back in the Pages dashboard;
`wrangler rollback` for the Worker.

## Open items

- Cloudflare Pages redirects `/page.html` to `/page` and adds its own default headers;
  `serve-all` does neither. Check on the first staging deploy that `bridge/action-bridge.html`
  still loads in the caller's frame and that `_headers` rules written for `.html` paths still
  match (write `/bridge/*` style patterns to be safe).
