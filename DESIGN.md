# Design System: TenderLens v2

Source: v2 designs from Claude Design, agreed with Ryan on 2026-12-13: [v2-01 check a bid](docs/design/screens/v2-01-check-a-bid.html), [v2-02 ready to check](docs/design/screens/v2-02-ready-to-check.html), [v2-03 results](docs/design/screens/v2-03-results.html). The v1 `.dc.html` screens in [docs/design/screens/](docs/design/screens/) (canvas: https://claude.ai/artifact/LsmfapFvdvvrDU6o936qru) are history only. All mock-ups are a visual reference, not production code. Plan: [docs/plans/tenderlens-v2-presentation.md](docs/plans/tenderlens-v2-presentation.md). Last updated: 2026-12-13.

## Principles
- **Serious, with character.** Sober and trustworthy enough for an official file, but distinctive: dark band, gold action, thick ink borders.
- **Evidence over verdicts.** Every rating shows the numbers behind it. Prices are flagged; people are never accused.
- **The human decides.** The agent drafts and explains; approvals and exports are explicit buttons.
- **Show what's shared.** What leaves the browser is shown on the permission card, and only there.
- **Tamper-evident.** Settings changes, exclusions and the fingerprint are always visible on results and reports.
- **One obvious action per screen.** One gold button; everything else is outline or a text link.
- **Say it once.** Each point appears once, where it matters. Cut the obvious. Privacy reassurance lives only on the permission card.

## Color tokens (light only, dark band for chrome)
| Token | Hex | Use |
|---|---|---|
| `band` | `#16181a` | Top bar, hero and verdict bands |
| `ink` | `#111311` | Text, thick panel borders |
| `ink-muted` | `#3D4440` | Secondary text |
| `line` | `#D7DDD9` | Dividers, input borders |
| `surface` | `#FFFFFF` | Cards, tables, page |
| `subtle` | `#F1F3F1` | Inset panels, table header |
| `gold` | `#F4C20D` | Primary action ONLY, one per screen (also the logo tile) |
| `green` | `#0B4A35` | Links, accent, ticks |
| `on-dark-muted` | `#DCEBE3` | Secondary text on the dark band |
| `error` | `#8A1C12` | Error text and required marks |

Status chips (always text plus colour):
| Status | Background | Text |
|---|---|---|
| Significantly above range | `#7F1D1D` | `#FFFFFF` |
| Above range | `#F2A65A` | `#111311` |
| Within range | `#D6EADF` | `#0B4A35` |
| Not checked | `#FFFFFF`, dashed 1px `#8A918D` border | `#3D4440` |

- **Demo badge:** "DEMO · FICTIONAL DATA", mono uppercase, 4px radius, on the top bar.
- **Contrast:** all pairs above are ≥4.5:1 on their backgrounds.

**Market supplier sites** (unchanged, they keep their own look):
- `ink` `#1C1A17`, `paper` `#F4F1EC`, `line` `#E5E1DA`, input border `#CFC9BF`.
- One `brand` accent per supplier: Bulkline `#B23A0B`, Umzimvelo Hardware `#0F6E5C`, Cartwheel `#3B4DA8`, Halo Hygiene `#7A2E8E`.
- Font: `Archivo` (400-800) plus a mono face.

## Typography
- **UI:** `Overpass` 400/600/800/900 (700 in the designs renders as 800).
- **Labels and numbers:** `Overpass Mono` 400/600 (the release has no 500; 500 in the designs renders as 400), uppercase with letter-spacing for labels; `tabular-nums` for every price, quantity, code and fingerprint.
- **Clarification letter:** `Source Serif 4` (400/600).
- **Hosting:** self-hosted woff2 in each site's `/fonts` (no Google Fonts at runtime, strict CSP). All OFL.
- **Scale (px):**
  - Hero 64 (clamp down on small screens)
  - Page title ~60 (`clamp(36px, 4.4vw, 60px)`)
  - Section title 24; card title 18-20
  - Body 15-18
  - Mono labels 12-14
- **Line heights:** 1.1 display, 1.5 body.

## Spacing, radii, borders
- **Spacing:** 4 · 6 · 8 · 12 · 16 · 20 · 24 · 32 · 48 (px). Page padding 32 (16 on phones); content max ~1200-1440.
- **Radii:** 6 buttons and inputs, 8 cards, 10-14 large panels (drop zone), 4 badges.
- **Borders:** thick 4px `ink` on key panels (drop zone, ready details, verdict, evidence); 2px dividers; 1px table rows.
- **Shadows:** none. Use borders. (Dialog overlay only: 55% `ink`.) Exception: the report annex tables fade at the edge where they scroll sideways on phones.

## Components
| Component | Spec |
|---|---|
| **Top bar** (shared) | `band`, logo tile in `gold` plus "TenderLens", How it works, Verify a report, demo badge, "AI model: …" button (`#ai-model-button`) and "Ask the agent" button (`#ask-agent-button`). Wraps on narrow screens. "Ask the agent" opens the agent panel as a bottom-right drawer on views that lack it (full screen on phones; Close button or Esc closes it); on progress and results the panel is already shown and the button just focuses the chat box. While a check exists, Verify and How it works open in a new tab |
| **Footer** (shared) | "Decision support only. The committee decides." on every screen and report |
| **Gold drop zone** | `gold` fill, 4px `ink` border, large radius; "Drop the bidder's price list here", CSV or .xlsx; "Choose file" button; small "Download the Excel template" link beneath |
| **Details box** | Outline (white, 4px `ink` border, not gold) "Ready to check": details read from the file; inline inputs for missing ones; "Wrong file? Choose another" link |
| **Supplier checklist** | "Market suppliers to ask (fictional) · set by your municipality", all ticked. Unticking reveals a short reason input (printed on the report) |
| **Rules row** | One collapsible row "Fair-range rules", editable in place; single control, changes are shown as such |
| **Primary button** | `gold`, `ink` 800 text, min height 48, radius 6; one per screen; disabled = `subtle` with the reason beside it; focus 2px `ink` outline offset 2 |
| **Secondary button** | White, 2px `ink` border, `ink` text; hover `subtle` |
| **Text link** | `green`, underlined |
| **Verdict band** | `band`, hero-size headline with the amount above range, one gold "Draft clarification request" |
| **Check-record strip** | Sticky under the band: tender · bidder · "N of N suppliers replied" · rules · fingerprint (`TL-XXXX-XXXX-XXXX`, mono 600) |
| **Filter chips** | Pill, min height 40; selected = `ink` fill, white text |
| **Rating chips** | The four status chips above |
| **Lines table** | `subtle` header, 1px row dividers, numbers right-aligned mono; lines needing an explanation first (`button[data-line]`). Below 700px: stacked cards, one per line |
| **Evidence panel** (`#evidence-panel`) | White, 4px `ink` border. Supplier rows with a match tag Exact / Close and an "Exclude a match" link (recorded); calculation tiles; one-sentence verdict |
| **Chat panel** | Compact "Ask about this bid"; suggested-question chips; labelled input (`#ns-input`); bubbles: user = `ink`, agent = `subtle` |
| **Permission card** | Modal on a 55% `ink` overlay, max 600; "Allow TenderLens to ask {supplier} for prices?"; exact payload in a mono block; the only place for privacy reassurance. Buttons: Allow · Always allow this site · Decline (Escape = Decline). Keeps `.permission-card*` and `data-consent-choice` |
| **Progress list** | Status dot per supplier (green replied, amber waiting, grey queued; red error with a reason) |
| **Report and letter** | Sober white document: org header, thin gold/green accent rule, Summary, table, Method, Limitations, Integrity (fingerprint, any change from policy in `error`), disclaimer. Letter in Source Serif 4. Prints in clean black and white (accents drop out) |
| **Form field** | Label above (14/600), input 1px `line` (2px `ink` on focus), radius 6, help text 12 `ink-muted`, required marked `error` `*` |

## Patterns
- **Flow:** first visit → ready to check → progress (permission cards) → results → report. Verify is a separate entry point. The sample bid goes straight to ready.
- **Forms:** "Check prices" stays disabled until details are complete (and, for uploads, the "matches signed schedule" tick-box is ticked); the reason sits next to it.
- **Feedback:** inline status; no toasts. Errors say what happened and what to do next. Error text never echoes file cell values.
- **Layout:** content column plus right aside that stacks on narrow screens; no `100vh` sidebars.

## Accessibility
- Text ≥4.5:1; never colour alone for status (text label plus chip).
- Real `<button>`, `<a href>`, `<input>`, `<label>`; `aria-label` on icon-only buttons; dialog `role="dialog"`, `aria-modal`, focus trapped and returned.
- Touch targets ≥44px (chips ≥40px); visible 2px focus ring; everything keyboard reachable.
- Respect `prefers-reduced-motion`.
- Desktop first, tablet works; phones get stacked cards instead of the table.

## Screens
| # | Screen | File |
|---|---|---|
| 1 | Check a bid (first page) | [v2-01-check-a-bid.html](docs/design/screens/v2-01-check-a-bid.html) |
| 2 | Ready to check | [v2-02-ready-to-check.html](docs/design/screens/v2-02-ready-to-check.html) |
| 3 | Results | [v2-03-results.html](docs/design/screens/v2-03-results.html) |

Progress and permission card, Verify, How it works, conformance, 404, AI model settings, and the report and letter have no separate mock-up; they follow the same language and Ryan approves them from screenshots. The market supplier sites keep their own look. v1 screens (`FirstVisit`, `Start`, `Consent`, `Main`, `Report`, `Settings`, `HowItWorks`, `Supplier`, `Verify` `.dc.html`) remain in `docs/design/screens/` as history.

## Copy rules (mandatory)
- **Four step lines** (first page, "The route your bid takes"):
  1. "The bidder's price list. Upload it. The tender details are read from the file."
  2. "Market suppliers quote. Each supplier's agent prices the same items."
  3. "Fixed rules set a fair range. Sensible defaults you can adjust."
  4. "Report and draft letter. Nothing is sent without your approval."
- Say it once; cut the obvious; privacy reassurance only on the permission card ("Never stored on our servers. The AI model sees item lines and prices to explain them, never the bidder name or tender number.").
- Use "**market supplier**" for price sources and "bidder" only for the party that submitted the bid; never mix them.
- Say "overpricing", "above the fair range" and "explanation required"; never "inflated", "corrupt" or "fraud".
- Prices are labelled "incl. VAT, delivered" or "excl. VAT".
- A percentage that rounds to 0 but isn't zero shows "<1%", never "0%" (display only).
- Fictional organisations carry "(fictional)" on first mention per screen.
