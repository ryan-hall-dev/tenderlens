# Design System: TenderLens

Source: [TenderLens design canvas](https://claude.ai/artifact/LsmfapFvdvvrDU6o936qru). Screen sources are copied into [docs/design/screens/](docs/design/screens/) as `.dc.html` mock-ups, which are a visual reference, not production code. Last updated: 2026-12-09.

## Principles
- **Official document, not a startup.** The look is sober, legible and trustworthy. Committee members must feel safe putting this in an official file.
- **Evidence over verdicts.** Every rating shows the numbers behind it. Prices are flagged; people are never accused.
- **The human decides.** The agent drafts and explains; approvals and exports are explicit buttons.
- **Show what's shared.** Anything that leaves the browser is shown first: the permission card, plus the "shared / never shared" lists.
- **Tamper-evident.** Settings changes, exclusions and the fingerprint are always visible on results and reports.

## Color tokens (light only)
| Token | Hex | Use |
|---|---|---|
| `ink` | `#16191D` | Text, header background, primary dark buttons |
| `ink-muted` | `#4A5059` | Secondary text |
| `ink-subtle` | `#59606A` | Labels, captions (≥4.5:1 on white) |
| `paper` | `#F6F5F1` | Page background, inset panels |
| `surface` | `#FFFFFF` | Cards, tables |
| `line` | `#DAD8D1` | Borders and dividers |
| `line-strong` | `#B9B6AC` | Input and secondary button borders |
| `line-faint` | `#EEEEEA` | Table row dividers |
| `primary` | `#1D4E89` | Primary buttons, links, selected state |
| `primary-hover` | `#123660` | Link hover |
| `primary-tint` | `#EEF3FA` | Selected card, info notes (border `#C9D7EA`) |
| `header-chip` | `#2A2F36` | Active nav item on the dark header |
| `demo-badge` | `#F2C14E` | "Demo · fictional data" badge and banner |
| `status-red-fg` / `-bg` / `-border` | `#A4231B` / `#FBE4E1` / `#F0C2BC` | Significantly above |
| `status-amber-fg` / `-bg` / `-border` | `#8A5300` / `#FBEFD9` / `#EED6A6` | Above range |
| `status-green-fg` / `-bg` / `-border` | `#1F6B3F` / `#E6F2EA` / `#BEDCC8` | Within range |
| `status-grey-fg` / `-bg` / `-border` | `#4A5059` / `#EEEEEA` / `#D6D5CF` | Not checked |
| `disabled-bg` / `-fg` | `#C9CDD2` / `#4A5059` | Disabled primary button |

**Market supplier sites** use their own brand palette:
- `ink` `#1C1A17`, `paper` `#F4F1EC`, `line` `#E5E1DA`, input border `#CFC9BF`.
- One `brand` accent per supplier: Bulkline `#B23A0B`, Umzimvelo Hardware `#0F6E5C`, Cartwheel `#3B4DA8`, Halo Hygiene `#7A2E8E`.

## Typography
- **TenderLens:** `Public Sans` (400/500/600/700) for all UI text.
- **Numbers:** `IBM Plex Mono` (400/500/600) with `tabular-nums` for every price, quantity, code and fingerprint (class `.num`).
- **Letters:** the clarification request uses `Source Serif 4` (400/600) to read as a letter.
- **Supplier sites:** `Archivo` (400–800) plus IBM Plex Mono.
- **Font hosting:** self-host the fonts (woff2 in each site's `/fonts`), not Google Fonts at runtime. This keeps the spec's "minimise third-party scripts/requests" and a strict CSP. Check each font's licence (all OFL).
- **Scale (px):**
  - Page title 40 / 32 (settings, verify) / 28 (results header)
  - Section title 20–24
  - Card title 16–18
  - Body 15–16
  - Table and secondary text 14
  - Captions 12–13
- **Line heights:** 1.1 for display, 1.5 for body.

## Spacing scale
4 · 6 · 8 · 10 · 12 · 14 · 16 · 20 · 24 · 32 · 40 · 48 (px).
- **Page padding:** 32 horizontal; 24–48 vertical.
- **Gaps:** 20–24 between cards; 12–16 inside them.
- **Content width:** max 1440 (results, start), 1200 (settings, how it works), 960–1100 (verify, progress).

## Radii & shadows
- **Radii:**
  - Cards 8
  - Buttons and inputs 6
  - Pills and badges 999
  - Documents (report, letter) 4
- **Shadows:**
  - Documents: `0 2px 8px rgba(0,0,0,0.06)`
  - Dialog: `0 20px 60px rgba(0,0,0,0.3)`
  - None elsewhere; use borders instead.

## Components
| Component | Spec | States |
|---|---|---|
| **App header** | Dark `ink` bar, 64 min height. Logo: a lens icon with a tick plus "TenderLens" (700, 20). Nav: Check a bid · Verify a report · How it works. Then the demo badge and an "AI model: …" button linking to settings | Active nav = `header-chip` background; wraps on narrow screens |
| **Primary button** | `primary` background, white 600–700 text, padding 12×20 (large: 14×24, 17px), min height 44 | hover darker; focus 2px `primary` outline offset 2; disabled = `disabled-bg`, `cursor:not-allowed`, with the reason shown next to it |
| **Secondary button** | White, 1px `line-strong`, `ink` text | Destructive variant uses `status-red-fg` text ("Decline", "Delete setup"); disabled = `paper` background, `ink-subtle` text, `cursor:not-allowed`, with the reason shown next to it |
| **Filter pill** | Pill, 1px `line-strong`, min height 40 | Selected = `ink` background, white text |
| **Status badge** | Pill, 13/600, fg/bg from the status tokens; labels "Significantly above", "Above range", "Within range", "Not checked" | Always text plus colour. Summary cards add a shape icon: octagon (red), triangle (amber), tick (green), minus-in-circle (grey) |
| **Summary card** | Status bg/border, icon, label, big number (32, mono), caption | Four in a 4-column grid |
| **Step section** | White card, numbered black circle (28) plus h2 | Collapsed variant = one line with a "Change" link (first-visit screen) |
| **Line table** | Header row on `paper`; rows divided by `line-faint`; numbers right-aligned in mono | Selected or flagged-open row: tinted red background plus 2px red outline; horizontal scroll inside a box on narrow screens |
| **Evidence panel** | White card, 2px status border. Market supplier table (supplier + host, matched product, unit excl. VAT, delivery per unit, delivered incl. VAT, match). 4 calculation tiles (lowest, median, plus allowances, bid). One-sentence verdict | Match label: Exact / Close; "Exclude a match" is recorded |
| **Agent panel** | Right column, max 460. Header with status dot, "Bid checker agent", agent and partner counts. Chat bubbles: user = `primary`, agent = `paper`. Partner reply rows with tick plus "N of 20 matched". Action buttons ("Draft clarification request" is secondary here; the results band holds the primary). Input with a visible label | Hosts the runtime's chat slot, restyled to these tokens. A reply that claims a download no export started gets an amber notice under it (`role="alert"`): "No file was downloaded. Use the download buttons on the Evidence report & clarification screen." The next turn or "New chat" removes it |
| **Permission card (dialog)** | Modal on a 55% `ink` overlay, max 600. Title "Allow TenderLens to ask {supplier} for prices?" Site URL plus purpose. "Exactly what will be sent" in a mono pre block. Sent / not-sent tiles. Note that the reply is treated as information. Buttons: Allow · Always allow this site · Decline | Must reflect the runtime's consent mechanism (see plan) |
| **Progress list** | Rows with a status dot: green replied, amber waiting for permission, grey queued; plus status text | Error state: red dot plus "Couldn't read reply" or "No reply in time" |
| **Document** | White, 4 radius, document shadow, 40×44 padding | Report: org header with a 2px rule, Summary, table, Method, Limitations, Integrity, disclaimer |
| **Integrity block** | Table: Settings / Market suppliers / Bid file / Fingerprint (mono, 0.04em tracking) | Any change from policy is shown with the reason, in `status-amber-fg` |
| **Fingerprint** | `TL-XXXX-XXXX-XXXX` in mono 600 | Shown on the results header, the report and the verify screen |
| **Form field** | Label above (14/600), input with 1px `line-strong`, radius 6, padding 11×12, help text 12 `ink-subtle`; required fields marked with a red `*` | Focus outline `primary`; error text in `status-red-fg` under the field |
| **Upload box** | 2px dashed `line-strong`, `#FAFAF8` background, upload icon, label, file input, privacy line, plus the "matches signed schedule" tick-box | Loaded state shows the file name and line count |
| **Approval box** | 2px `primary` border; explains what the files contain and where they go; one button per file: "Save report (PDF)" (print dialog), "Download clarification request", "Download check record" (notes that Verify needs this .json, not the PDF); "Copy request text"; a "Verify this report" link (new tab, `verify.html?fingerprint=<full hash>`) once the fingerprint is ready | The file buttons are secondary while drafting the request is still the next step, primary once a draft exists (or when no line needs one) | Nothing downloads before a click; each click starts at most one download (browsers may block a second one from the same click). A disabled button shows its reason. After a click: "Download started: {file name}. Check your Downloads folder." |
| **Footer disclaimer** | "**Decision support only; the committee decides.** Prices come from sample market suppliers in this demo. All organisations are fictional." | On every TenderLens screen and in every report |

## Patterns
- **Page layout:** content column (`flex: 999 1 640px`) plus a right aside (360–460px) that stacks below on narrow screens. No sticky or `100vh` sidebars.
- **Flow:** First visit (empty) → Check a bid → Permission cards and progress → Results → Report and clarification → Download. Verify a report is a separate entry point.
- **Forms:** required fields gate the primary button; a checklist next to the disabled button lists what's missing.
- **Feedback:** inline status in the progress list and agent panel; no toasts. Errors say what happened and what to do next.
- **One primary next step:** each screen shows a single primary button for what to do next.
  - First visit: "Try it with a sample bid" (large primary, in a "First time here?" card above "Before you start"). After the sample loads, "Start price check" is scrolled into view (smoothly, instantly with `prefers-reduced-motion`) and focused, with a green "Ready: Bid B loaded" line next to it (read as the button's description, not a live region). An uploaded file does not move focus: the "matches signed schedule" tick-box is the next step and sits next to the upload.
  - Results band: "Draft clarification request" (drafts and opens the report; "View clarification request" once a draft exists); "Evidence report" and "Check another bid" are secondary. With no line above the range, "Evidence report" is the primary.
  - Report: "Draft clarification request" until a draft exists, then the approval box's file buttons.
- **Keep the check on screen:** nothing is persisted, so while a check is running or its results exist, the header's "Verify a report" and "How it works" and the report's verify links open a new tab (`target="_blank" rel="noopener"` plus a visually hidden "(opens in a new tab)"). With no check, they are normal links.
- **Copy rules (mandatory):**
  - Never say "inflated", "corrupt" or "fraud"; say "above the fair range" and "explanation required".
  - Bidders vs **market suppliers** must never be confused; always use "market supplier" for price sources.
  - Prices are always labelled "incl. VAT, delivered" or "excl. VAT".
  - A percentage that rounds to 0 but isn't zero shows "<1%" (a line's "+<1%" above the top; "<1% of the bid total"), never "0%". Display only; stored values are unchanged.
  - Fictional organisations carry "(fictional)" on first mention per screen.
  - **Privacy copy (Ryan's decision, 2026-12-07):** use "Never stored on our servers. The AI model sees item lines and prices to explain them, never the bidder name or tender number." It replaces any "stays in your browser / never uploaded" wording in the mock-ups.
- **Market supplier site template:**
  - A yellow fictional-supplier banner, then the brand header with search.
  - A dark hero with delivery facts.
  - A catalogue grid (SKU placeholder, name, spec, bulk price excl. VAT at 50+, single price).
  - A "Delivery to your town" panel, a "For agents" panel (manifest, network, shared action), and a quotes-agent chat aside.

## Accessibility
- **Contrast:** text ≥4.5:1, including 12–13px captions. All tokens above pass on their backgrounds.
- **Status:** never colour alone; always a text label, plus a shape icon on summary cards.
- **Controls:** real `<button>`, `<a href>`, `<input>` and `<label>`; `aria-label` on icon-only buttons; dialog with `role="dialog"`, `aria-modal`, focus trapped and returned; decorative SVG `aria-hidden`.
- **Touch targets:** ≥44px; filter pills ≥40px.
- **Keyboard:** everything reachable by Tab, with a visible 2px focus ring; Escape closes the permission card only as "Decline".
- **Motion:** none required; respect `prefers-reduced-motion` for any progress animation.
- **Devices:** desktop and laptop first, tablet works; on phones, tables scroll horizontally and the layout stacks (read-only use).

## Screens
All screens are on the [design canvas](https://claude.ai/artifact/LsmfapFvdvvrDU6o936qru); sources are in `docs/design/screens/`.

| # | Screen | File | Notes agreed with Ryan |
|---|---|---|---|
| 0 | First visit (empty) | `FirstVisit.dc.html` | "First time here?" card with a primary "Try it with a sample bid" button (2026-12-09: was a link in the checklist box). "Before you start" checklist. Tender details (tender number*, municipality, delivery town*, bidder name*). Upload the bidder's pricing schedule file plus a required "matches signed schedule" tick-box. Template preview "for your tender documents". Collapsed allowances and market suppliers. Disabled start button with a checklist |
| 1 | Check a bid (sample loaded) | `Start.dc.html` | Bid A / Bid B / upload. Allowances at policy defaults with a tamper-evident note. 4 market supplier tick-boxes (excluding one needs a reason). "Start price check" |
| 2 | Permission card and progress | `Consent.dc.html` | Exactly what is sent; never the bidder, prices or tender number |
| 3 | Results (Bid B) | `Main.dc.html` | Summary cards, amount above range, filter pills, 20-line table, evidence panel (bucket), agent panel, fingerprint in the header |
| 4 | Evidence report and clarification request | `Report.dc.html` | Report with an Integrity section. Neutral draft letter. Approval box with one button per file (report PDF via print, request text, check record `check-record-YYYY-MM-DD-TL-….json`) |
| 5 | AI model settings | `Settings.dc.html` | Site-paid default with a usage bar. Own key via Connect with Otari/OpenRouter or manual entry. Delete setup. Session activity log |
| 6 | How it works | `HowItWorks.dc.html` | Verified AGSA figures, five-website flow, worked fair-range example, open files, safety by design |
| 7 | Market supplier site (Bulkline Wholesale) | `Supplier.dc.html` | Template reused by all 4 suppliers with their own brand colour and catalogue |
| 8 | Verify a report | `Verify.dc.html` | Fingerprint plus check record → "Matches" or a list of differences. `?fingerprint=` (short code or 64-hex only; anything else ignored) fills in the fingerprint; the visitor still chooses the record |
