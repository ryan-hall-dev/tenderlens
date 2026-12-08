# Real-model tuning run (task 5.1)

Date 2026-12-08 · model `alibaba/qwen3-30b-a3b-instruct-2507` via Otari · local Worker (`wrangler dev`, upstream `https://api.otari.ai/api/v1`, key server-side from `proxy/.dev.vars`; the browser sent no Authorization header) · five local sites from `dist/local` · headless Chromium, one fresh browser per check.

**Measured:** from the click on "Start price check" (including clicking Allow on the 4 permission cards) to the results band. Calls, tokens and duration come from the browser's own requests to the Worker. Spend comes from the Worker's `/usage`, at the Worker's prices ($0.13 / $0.40 per M tokens, about 30% above Otari's list price). **Success** means 4 of 4 market suppliers used, totals equal to `data/expected/<bid>.json`, every line's rating and top of range equal to the golden values, and both request texts verbatim (the caller's and every supplier's `quote_items`).

## Decision: one supplier asker per market supplier (option b)
`bid_checker` now calls four internal agents (`ask_bulkline`, `ask_umzimvelo_hardware`, `ask_cartwheel`, `ask_halo_hygiene`) in one reply, each with request "Ask now.". Each asker reads `website_get_supplier_request` and sends `request_text` to its one market supplier.
- **Why it's faster:** the slow step was one caller reply that wrote the 20-line request text 4 times (about 1,600 output tokens). Now the four askers each write it once, in parallel model calls (about 400 tokens each).
- **What doesn't change:** the request text sent to each supplier, the permission card text, the exact-text consent match, the tap's verbatim check and the privacy rules. The runtime isn't patched.
- **Deadline:** every remote call now starts within about 5 s of the turn starting, far inside the runtime's 90 s deadline. The 120 s watchdog stays.
- **Removed:** the 2+2 split flag. It was slower and also broken in the browser (see below).

## Options evaluated (Bid B, 20 lines)
| Option | Checks | Success | Duration | Slowest call | Calls | Tokens (prompt / completion) | Spend per check |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Before: caller writes the text 4× | 4 | 4/4 | 32, 33, 38, 44 s | 17–28 s | 12 | 35.2k / 3.3k | $0.0059 |
| (a) `SPLIT_PRICE_CHECK_INTO_TWO_TURNS` | 2 | 0/2 | half-turn 28 s, so about 56 s in total | 11.6 s | 8 per half | — | — |
| (b) supplier askers | 5 | 5/5 | 23, 26, 27, 27, 32 s | 8–12 s | 23 | 50.8k / 3.5k | $0.0080 |
| (c) raise the watchdog | not run | — | — | — | — | — | — |

- **A/B in the same minutes:** baseline 44 s → askers 23 s, then baseline 38 s → askers 27 s.
- **(a) split:**
  - Each half-turn takes about 28 s: the caller writes 2× (11.6 s), then suppliers about 10 s. A full check would take about 56 s, slower than before.
  - It failed 2/2: the second turn started while the runtime still showed `data-turn-active="true"`, so `startTurnThroughChat` threw "An agent turn is already running".
  - It was never covered by a test. Removed rather than fixed.
- **(b) first attempt (fixed):** the caller put `website_compute_fair_range` in the same reply as the four askers. The runtime runs website tools with `parallelSafe:false`, so the whole batch ran one by one, taking 103 s. The 4th remote call started after 90 s and was skipped ("no reply" for Halo).
  - This also shows the 90 s risk of a slow first round. Fixed with the instruction "Your first reply must be exactly four tool calls … and nothing else … Only after all four have answered, call website_compute_fair_range". 0 repeats in the 25 checks since.
- **(c):** not needed. With askers, the 90 s deadline (checked only when a call starts) is no longer near. Raising the watchdog alone would leave the 103 s / skipped-supplier failure mode in place.

## Final runs (askers, after all instruction changes)
| Bid | Success | Duration p50 / max (min) | Slowest call p50 / max | Calls per check | Tokens per check (prompt / completion) | Spend |
| --- | --- | --- | --- | --- | --- | --- |
| Bid B | **10/10** | 29.3 s / 42.2 s (24.5 s) | 10.3 s / 20.9 s | 23 | 50.8k / 3.5k | $0.0080 per check; $0.0851 for the 10, including 2 Turn 2s and 2 chats |
| Bid A | **10/10** | 34.4 s / 38.7 s (26.4 s) | 11.8 s / 14.8 s | 23 | 50.7k / 3.5k | $0.0080 per check; $0.0817 for the 10, including 2 chats |

- **Calls per check:** caller 3, askers 4 × 3, suppliers 4 × 2.
- **Every run:** results equal to the golden values, 0 non-verbatim request texts, 0 CSP violations, 0 console or page errors, 0 Authorization headers from the browser, and the bidder name and tender number in no model or supplier request.
- **Speed varies with the provider:** Otari's speed changed during the session. Supplier `quote_items` calls with 403 tokens took 5–12 s, and the old 4× reply took 17–28 s.
- **Total session spend:** $0.257 at Worker prices, including the exploration runs. The budget was $0.30.

### Turn 2 and chat (checked by reading them)
- **Turn 2 "Draft clarification request" (Bid B #3, #7):**
  - Took 8.5 s and 9.5 s, using `report_writer` → `website_get_results` → `website_build_report`. No banned words, and the wording check refused nothing.
  - Prose: "The bid evaluation committee is reviewing the submitted bid and requests clarification of the unit prices listed below, which are above the fair range obtained from market suppliers for the same goods delivered to the delivery town." … "For each line, please provide a breakdown of the quoted price into product cost, delivery cost, and any other applicable costs, and specify the exact product offered."
  - Neutral, with no names, numbers or prices in the model's prose. Code added lines 1, 5, 7, 3 and 4 with their bid prices.
- **Chat "Explain line 1":** 4 checks, each 4–7 s, calling `website_get_results`.
  - **Bid B:** "R412.00, which is significantly above the fair range of R38.70 to R54.91. The highest market supplier price is R51.08 from Halo Hygiene, and the bidder's price is 650% above this top of the range." Correct.
  - **Bid A:** "R52.00, which is within the fair range of R38.70 to R54.91. The market suppliers' delivered prices are: Bulkline R38.70, Umzimvelo Hardware R44.99, Cartwheel R50.51, and Halo Hygiene R51.08." Correct.
  - With the renamed fields (`percentAboveTopOfRange`), answers measure the % from the top of the range. In one earlier pre-rename run, the model said "650% above that" right after naming R51.08.

## Instruction changes (`sites/tenderlens/tender_lens.hocon`)
- **New agents:** four asker agents sharing a new `supplier_asker_rules` string, each with `{partner_rules}` (unchanged, so "Partner tools ask another site's assistant" is kept) and one partner tool.
- **`bid_checker`:** "Start the price check." now calls the four askers in one reply and nothing else, then `website_compute_fair_range`. It no longer has partner tools or `{partner_rules}`.
- **Results wording:** the results line in `grounding_rules` is simplified to "In results, a line's fair range runs from fairRangeBottomCents to fairRangeTopCents." The field names (task 4.3) now explain themselves.
- **Supplier hocons:** no change needed. Every supplier `quote_items` call was verbatim in all 25 asker checks.

## Remaining risks
- **Provider speed:** the slowest observed check was 42 s, and the slowest single call 21 s. A provider slowdown of 3× or more would still fit the 120 s watchdog: every remote call starts within about 5 s, so the 90 s deadline doesn't apply.
- **Cost:** about 35% more per check ($0.0080 vs $0.0059 at Worker prices), from 11 more small calls. With the $20 cap that's still about 2,500 checks.
- **Instruction dependence:** the four-calls-only first reply depends on the model following instructions. If it batches `website_compute_fair_range` with the askers again, the check runs one by one and can lose the 4th supplier to the 90 s deadline. It happened 0 times in 25 checks after the fix.
- **Not measured:** declined or excluded suppliers with the real model (askers reply "Skipped"). The e2e suite covers these with the scripted router.

# Chat export: one file per request (fix for the staging failure)

Date 2026-12-08 · same model and setup as above (local Worker with upstream Otari, key server-side only; five local sites; headless Chromium). One Bid B price check and one "Draft clarification request" per batch, then every chat started with **New chat** on the same loaded check. For each turn the harness recorded the bid checker's tool calls (from its own model requests), the confirm dialogs, the downloads and the reply. A **false claim** is a reply that says a download started when that file did not download in that turn.

**Failure seen on staging:** "Export the files" ×3 in one chat. The 2nd and 3rd turns made no tool call, showed no dialog and downloaded nothing, but the reply said a download started. Cause: the runtime keeps only the reply text of earlier turns, so the model can copy an earlier "download started" reply instead of calling the tool.

## Change (instructions and the tool result only)
- **One file per chat request.** "The files", both files or no file named → the check record. It can always be exported once a check is done; the clarification request also needs a draft. The schema still allows one file (`maxItems 1`), and the action stays irreversible.
- **The result says what to tell you.** `export_files` now returns `reply_to_visitor`, e.g. "Your download of check-record-….json has started; you'll find it in your Downloads folder. To get the clarification request or the report too, use the "Download clarification request" or "Save report (PDF)" button on the Evidence report & clarification screen." This also ends the third-person wording ("the visitor finds it…").
- **Rules for `bid_checker`:**
  - Every download request is new, also when the same file was already downloaded in this chat. The first reply must be exactly one `website_export_files` call.
  - Answer only from that result: `reply_to_visitor`, "no file was downloaded" if cancelled, or the reason if ok false.
  - Without a result in this turn, never say a download started.

## Results
| Run | Turns (export requests) | False claims | Missed exports | Wrong file | Cancel reported correctly | Spend |
| --- | --- | --- | --- | --- | --- | --- |
| Before (old code): 3 chats × "Export the files" ×3 | 9 (9) | **2** (1 with no tool call; 1 named the check record, but only the letter downloaded) | 1 with no call; the 2nd file was missing in 7 of 9 turns (the old rule was both files) | — | — | $0.015 |
| After, iteration 1 | 43 (38) | **2** (repeat chats, 3rd turn, no tool call) | 2 | 0 | 3/3 | $0.042 |
| After, iteration 2 (+ "also when asked again") | 43 (38) | **0** | 1 (asked you to choose a file) | 19 (letter instead of the check record) | 3/3 | $0.045 |
| After, iteration 3 (final wording) | 43 (38) | **1** (repeat chat 13, 3rd turn, no tool call) | 1 (the same turn) | 0 | 3/3 | $0.043 |

Each "after" run had 10 fresh chats with one export request ("Export the files" ×4, "Download the files" ×2, "Download the check record" ×2, "Download the clarification request" ×2) and 5 chats with "Export the files" ×3. It also had 5 chats asking "Why is line 1 above the fair range?", then "Download the check record", then "Download the letter", and 3 chats with "Export the files" where Cancel was clicked.

Final wording (iteration 3), per scenario:
- **Single requests:** 10/10 correct file and reply.
- **Mixed chats:** 10/10 correct files; the 5 line-1 answers were correct (R412.00 vs top R54.91).
- **Cancel:** 3/3 replies were "No file was downloaded."
- **Repeat chats:** 14/15. The failure was a 3rd turn that copied the 2nd turn's reply word for word without calling the tool.
- **Downloads:** never more than one per turn.
- **First calls with two file names:** 17 of 38 export turns first tried a call with both file names. The schema rejects it with no dialog, and the model then retried with one file. This costs one extra model call.
- **Rate across iterations 2 and 3** (both with "also when asked again"): 1 false claim in 30 repeat turns, and 0 in the other 46 export turns.

**Price check and draft after the change:** 4 Bid B checks in this session (one per batch, 20–37 s). All had golden totals: R400,355.00, with R129,474.80 above the range. All 4 drafts were saved in 5–9 s with neutral prose.

**Spend:** $0.145 at Worker prices for the whole session (4 checks, 4 drafts, 138 chat turns). The limit was $0.30.

## Conclusion
Instructions alone cut false claims but did not reach zero: 1 in 43 turns (all from repeating the same request in one chat). Options that need approval:
1. **Code guard (recommended):** after a chat turn, site.js checks whether `export_files` ran in that turn, using the trace or the action registry. If the reply mentions a download and it did not run, the page replaces or flags the reply: "Nothing was downloaded. Ask again or use the report screen's buttons." This is deterministic and needs no runtime patch.
2. **Neutralise the history:** after an export turn, site code rewrites that turn's assistant text in `engine.history` (for example "A download was handled here; a new request needs a new website_export_files call"), so the model has no reply to copy. This edits runtime state from outside, so it's fragile.
3. **No chat export:** the chat only points to the report screen's buttons, which already download one file per click without the model.
