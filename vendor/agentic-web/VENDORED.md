# Vendored: agentic-web

- Source: https://github.com/cognizant-ai-labs/agentic-web
- Commit: `e648b7ec701aa0150bdbca7f5029135aa7d876b5` (short `e648b7e`, 2026-12-06, "Merge pull request #158")
- Licence: Apache 2.0 (`LICENSE`); the runtime also carries `skills/agentify-website/runtime/LICENSE.txt`.

**Never modify anything in this folder.** Wrap it, don't patch it. To update, re-vendor from a
new commit and change the hash above.

## What was copied (paths unchanged from the upstream repo)

| Path | What it is |
| --- | --- |
| `skills/agentify-website/runtime/` | The browser runtime (patched nsdeploy copy, protocol name `nsdeploy`). `scripts/copy-assets.mjs` copies it into every site's `runtime/`. |
| `skills/agentify-website/scripts/build_network.mjs` | HOCON → `<network>.network.json`, discovery files, bridge page; `--check` validates without writing. |
| `skills/agentify-website/scripts/check_partner.mjs` | Checks a served partner network URL the way a calling browser would. |
| `skills/agentify-website/scripts/serve_site.mjs` | Upstream single-site server (we use `scripts/serve-all.mjs` instead). |
| `skills/agentify-website/templates/` | Site template: `network.hocon`, `agent-manifest.json`, `links.json`, `site.js`, `site-actions.js`, `bridge/`, and `tests/` (the `node --test` suite with `ScriptedModel` and DOM stubs). |
| `skills/agentify-website/SKILL.md`, `references/` | How-to and rules (site actions, linking, hosting headers, network design). |
| `docs/` | The spec (`worldwide_agentic_web_mvp_spec.md`), `agentic_websites.md`, `quickstart.md`, `providers/`. |
| `tests/skills/` | Upstream tests for the runtime and the scripts (they import `../../../../skills/agentify-website/...`). |
| `tests/linking/` | Upstream two-site linking tests, including `chrome/mock_router.mjs` (an OpenAI-compatible mock router). |
| `examples/` | Upstream demo sites. Kept because upstream tests read them and they show bridge and write-window patterns. |
| `LICENSE`, `README.md`, `SECURITY.md` | Upstream top-level files. |

Omitted: `.git`, the root `.gitignore` and `docs/images/`. Everything else is byte-identical to the commit.

## Verifying the copy

From this folder: `node --test "tests/skills/**/*.test.mjs"` (143 pass at vendoring time) and
`node --test tests/linking/linking.test.mjs` (60 pass, 3 skipped Chrome checks).
