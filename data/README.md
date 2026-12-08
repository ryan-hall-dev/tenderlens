# TenderLens demo data

All organisations, people and products here are **fictional** (Umzimvelo Local Municipality, Goldline Projects, Thandeka Supply Co., Bulkline Wholesale, Umzimvelo Hardware, Cartwheel Online, Halo Hygiene Distributors). Prices are sample data. Town names used only as delivery depots (Durban, Johannesburg, Pietermaritzburg) are places, not organisations.

| Path | What it is | Consumed by |
|---|---|---|
| `catalogues/<supplierId>.json` | One market supplier's catalogue, prices and delivery rules | quote engine (2.1), supplier sites (3.1, copied to `data/catalogue.json` by `scripts/copy-assets.mjs`) |
| `bids/bid_A_thandeka.csv` | Bid A, fairly priced (19 within range, 1 not checked) | TenderLens samples, tests |
| `bids/bid_B_goldline.csv` | Bid B, the problem bid from the design | TenderLens samples, tests |
| `template/pricing_schedule_template.csv` | The pricing schedule template a municipality puts in its tender documents (items and quantities filled in, bidder name and prices blank) | TenderLens "Download the CSV template" |
| `expected/bid-a.json`, `expected/bid-b.json` | Golden results at policy defaults, all four suppliers included | fair-range tests (2.3), golden pipeline (2.7), e2e (4.1) |

These files are hand-maintained source data. If you change a price, re-check `expected/*.json` (the 2.7 golden pipeline test will fail until they agree).

## Rules the numbers follow
Exactly the plan's "Money and rules" (docs/plans/tenderlens-v1.md): integer cents, half-up rounding, VAT 15%, each line priced as a stand-alone order, `deliveryPerUnitCents = roundHalfUp(deliveryCents / qty)`, `deliveredInclVatCents = roundHalfUp((unitExclVat + deliveryPerUnit) × 115 / 100)`, bottom = minimum, top = median × (1 + 10% + 5% [+ 10% if qty < 20]) rounded once (even count: `roundHalfUp((a+b) × (10000+allowanceBp) / 20000)`), rating thresholds at top and top × 1.25.

Derived fields in `expected/*.json`:
- `percentAbove = roundHalfUp((bid − top) × 100 / top)` for lines above the top; `null` for Within range and Not checked.
- `amountAboveCents = (bid − top) × qty` for lines above the top; `0` for Within range; `null` for Not checked.
- `totals.amountAbovePercentOfBidTotal = roundHalfUp(totalAbove × 100 / bidTotal)` (the "32% of the bid total" header).

## Catalogue schema (`catalogues/<supplierId>.json`)
File name = `supplier.supplierId` = the `siteId` in `config/environments.json`.

```jsonc
{
  "supplier": {
    "supplierId": "bulkline",              // stable id used in receipts and expected results
    "supplierName": "Bulkline Wholesale",
    "agentName": "bulkline_quotes",        // the supplier's quotes agent / network name
    "displayHost": "bulkline.example",     // display only; real origins come from config/environments.json
    "supplierKind": "National wholesaler · cheap in bulk, charges delivery"  // copy from Start.dc.html
  },
  "pricing": {
    "currency": "ZAR",
    "pricesIncludeVat": false,             // all catalogue prices are excl. VAT
    "bulkMinimumQuantity": 50              // qty >= this uses bulkUnitPriceExclVatCents
  },
  "delivery": {
    "chargeBasis": "per_order",            // one charge per order; each tender line is a stand-alone order
    "fromTown": "Durban",
    "townDistancesKm": { "Umzimvelo": 140, "Exampleton": 420 },  // towns the supplier delivers to
    "distanceBands": [                     // first band with distance <= maxDistanceKm wins; null = any distance
      { "maxDistanceKm": 300, "deliveryCents": 45000 },
      { "maxDistanceKm": null, "deliveryCents": 89000 }
    ],
    "summary": "Flat R450 per order within 300 km of our Durban depot; R890 beyond."  // display copy
  },
  "items": [
    {
      "sku": "BL-1010",
      "productName": "PP bucket 10 L, steel handle",
      "spec": "Steel handle, food-safe polypropylene",
      "singleUnitPriceExclVatCents": 3490,   // price per unit when qty < bulkMinimumQuantity
      "bulkUnitPriceExclVatCents": 2990,     // price per unit when qty >= bulkMinimumQuantity
      "matchTerms": {
        "requiredTerms": ["bucket", "10l"],                 // identify the product: all must be in the description
        "specificationTerms": ["plastic", "handle"]         // other description terms the product satisfies
      },
      "intendedMatch": { "line": 1, "match": "exact" }      // TEST METADATA ONLY: never read by the quote engine
    }
  ]
}
```

- **Unit price at a quantity:** `qty >= pricing.bulkMinimumQuantity ? bulkUnitPriceExclVatCents : singleUnitPriceExclVatCents`. The design's supplier catalogue grid shows both ("bulk excl. VAT, 50+" and "each under 50"), so every item has both. The receipt's `unitPriceExclVatCents` is the one applied.
- **Delivery charge to a town:** look the town up in `townDistancesKm` (case-insensitive, trimmed). Not listed, or no band covers the distance, means the supplier does not deliver there; the quote engine must say so explicitly (all lines unpriced, with a reason), never guess a charge. Umzimvelo Hardware only delivers inside Umzimvelo (free); the others also list the fictional `Exampleton` (the town in the FirstVisit template example) so the R890 Bulkline band can be tested.
- **`intendedMatch`** is `null` for each supplier's one extra product (broom, hose, laundry basket, air freshener), which must match no tender line. It exists so tests can check the matcher; the engine must ignore it.

### Reference matching algorithm (deterministic; verified against all four catalogues)
1. Description terms: NFKC, lower-case, replace `×` with `x`, split on anything that is not `a-z`, `0-9` or `%`, drop empty tokens.
2. Merge a unit token (`l`, `ml`, `g`, `kg`, `mm`, `cm`, `m`) into the previous token when that token ends with a digit: `10 L` → `10l`, `750×950 mm` → `750x950mm`. (`size L` stays `size`, `l`.)
3. Drop stop words: `with`, `of`, `and`, `a`, `the`, `for`.
4. For each item: `none` unless every `requiredTerms` entry is a description term. Otherwise `exact` if every description term is in `requiredTerms ∪ specificationTerms`, else `close`.
5. If several items in one catalogue match a line: prefer `exact` over `close`, then the lowest delivered price, then the lowest `sku`. (With this data every line has at most one matching item per catalogue, and every item matches only its intended line.)

Example: line 1 "Bucket, plastic, 10 L, with handle" → `bucket plastic 10l handle`. Cartwheel's `CW-10010` has required `bucket, 10l` and specification `plastic` only (its spec says "no handle"), so `handle` is uncovered → `close`. Halo's `HH-1300` squeegee lacks `600mm` (it is 550 mm) → `close`. These are the only two close matches, as the Report's Limitations section states.

### Coverage (matches out of 20 lines)
| Supplier | Matches | Lines not stocked | Delivery to Umzimvelo |
|---|---|---|---|
| Bulkline Wholesale | 19 | 19 | R450 per order (140 km, ≤ 300 km band) |
| Umzimvelo Hardware | 17 | 11, 17, 19 | Free (local) |
| Cartwheel Online | 18 | 18, 19 | R890 per order |
| Halo Hygiene Distributors | 16 | 12, 15, 16, 19 | R650 per order |

Line 19 (sharps container) is in no catalogue, so it is Not checked. Lines 11, 12, 15, 16, 17 and 18 have 3 comparables (odd-count median); all others have 4.

## Pricing schedule CSV format
Saved like Excel's "CSV UTF-8 (Comma delimited)": UTF-8 **with BOM**, **CRLF** line endings, every row padded to 5 columns, fields containing commas quoted. Rand values have two decimals and no thousands separator (`1180.00`).

```
tender_number,UMZ/SCM/2026/041,,,
municipality,Umzimvelo Local Municipality,,,
tender_description,"Cleaning, hygiene & protective supplies for clinics and depots",,,
delivery_town,Umzimvelo,,,
bidder_name,Goldline Projects,,,
,,,,
line,description,quantity,unit,unit_price_incl_vat
1,"Bucket, plastic, 10 L, with handle",120,each,412.00
```

- Top fields are `key,value` rows until the `line,...` header row. `tender_number`, `delivery_town` and `bidder_name` are the brief's required fields; `municipality` and `tender_description` are optional (they feed the results header).
- `unit_price_incl_vat` is per unit, VAT-inclusive and delivered (SBD 3.1 convention). The template leaves it and `bidder_name` blank.
- Units used: `each`, `box`, `roll`, `case`, `set`, `pair`.
- The files' SHA-256 is printed in the report, so their bytes must not change. **Git must not convert their line endings**: add `data/**/*.csv -text` to `.gitattributes` (outside this task's files).

## Expected results schema (`expected/bid-*.json`)
```jsonc
{
  "bidFileName": "bid_B_goldline.csv",
  "tender": { "tenderNumber", "municipality", "tenderDescription", "deliveryTown", "bidderName" },
  "requestDeliveryTown": "Umzimvelo",
  "settings": { "paymentDelayAllowanceBp": 1000, "handlingAllowanceBp": 500, "smallOrderAllowanceBp": 1000,
                "smallOrderBelowQuantity": 20, "significantlyAboveThresholdBp": 2500 },
  "supplierMatchCounts": { "bulkline": 19, "umzimvelo-hardware": 17, "cartwheel": 18, "halo-hygiene": 16 },
  "lines": [{
    "line": 1, "description": "...", "unit": "each", "qty": 120, "bidUnitCents": 41200,
    "comparables": [{ "supplierId", "sku", "productName", "match": "exact|close",
                      "unitPriceExclVatCents", "deliveryCents", "deliveryPerUnitCents", "deliveredInclVatCents" }],
    "bottomCents": 3870, "topCents": 5491,
    "rating": "within_range|above_range|significantly_above|not_checked",
    "percentAbove": 650, "amountAboveCents": 4285080
  }],
  "totals": { "bidTotalCents", "amountAboveCents", "amountAbovePercentOfBidTotal", "linesAboveRange",
              "ratingCounts": { "significantly_above", "above_range", "within_range", "not_checked" },
              "closeMatchCount" }
}
```
Comparables are in supplier order (Bulkline, Umzimvelo Hardware, Cartwheel, Halo), matching the evidence panel. The median is not stored because an even-count median can be half a cent; derive it from the comparables if needed.

### Headline figures
| | Bid B (Goldline Projects) | Bid A (Thandeka Supply Co.) |
|---|---|---|
| Bid total | R400,355.00 | **R272,977.50** (design shows R331,870.00, see discrepancy 1) |
| Ratings | 3 significantly above, 2 above, 14 within, 1 not checked | 19 within, 1 not checked |
| Amount above top | R129,474.80 (32% of bid total) | R0.00 |

Bid B flagged lines: 1 bucket +650% R42,850.80 · 5 sanitiser +196% R46,890.00 · 7 goggles +426% R35,424.00 · 3 gloves +10% R3,140.00 · 4 masks +9% R1,170.00.

## Design discrepancies and how they were resolved
1. **Bid A total R331,870.00 (Start.dc.html) cannot be "almost all green".** With the design's ranges, the most a bid can total with every rated line within range is R284,913.20 (every line at its top, sharps at R72.00). Reaching R331,870.00 would need a R658.96 sharps container or several lines above range, which breaks the brief ("Bid A: fairly priced, almost all green") and the task. Resolution: Bid A prices sit 85% of the way from bottom to top (rounded down to 50c), sharps R68.50, total **R272,977.50**. The Start screen's Bid A card must show R272,977.50.
2. **Three design bottoms are impossible under the rounding rule.** No integer excl.-VAT amount x gives `roundHalfUp(x × 1.15)` = R58.00 (line 7), R104.00 (line 8) or R149.00 (line 18). Resolution: the lowest delivered prices are **R57.99, R103.99 and R148.99**. Tops, ratings and all totals are unchanged.
3. **Bulkline catalogue prices on Supplier.dc.html conflict with the Main ranges** for gloves, masks and sanitiser: R99.00, R52.00 and R239.00 (bulk) would deliver at R116.44, R63.25 and R283.48, below the design bottoms R118.00, R64.50 and R289.00. Resolution: Bulkline bulk prices are **R100.36 (BL-3100), R53.09 (BL-3350) and R243.80 (BL-4500)**, which deliver exactly at those bottoms. Their single prices (R112.00, R59.00, R269.00) and the bucket, mop and goggles prices (R29.90/R34.90, R58.50/R64.90, R46.00/R52.00) match the design. The supplier screen grid must show the new bulk prices.
4. **No Bid B line has qty < 20**, so the small-order allowance never applies to the demo tender. Resolution: quantities are kept as designed; the check sheet below includes a hypothetical small-order calculation, and fair-range tests (2.3) must cover it with fixture receipts.
5. **Bulkline bucket product name:** Main's evidence panel says "PP bucket 10 L, steel handle"; the supplier grid says "PP bucket 10 L" with spec "Steel handle, food-safe polypropylene". The catalogue uses the Main wording as `productName` and the grid's spec as `spec`.
6. **Halo "widest range"** (Start.dc.html supplier list) while Halo has the fewest matches (16, per Main and Consent). Copy kept verbatim in `supplierKind`; consider rewording to "specialist range".
7. **Template preview** on FirstVisit.dc.html shows `0.00` prices and placeholder top fields (`ABC/SCM/2026/012`, `Exampleton`). The downloadable template uses the demo tender's details with **blank** prices and bidder name, as the brief and plan specify.
8. **Column order:** the task note said "line, description, unit, quantity"; the brief and FirstVisit preview say `line, description, quantity, unit, unit_price_incl_vat`. The design order is used.

Values reproduced exactly from the design: every Bid B description, quantity, bid price, top of range, rating and % above; the other 16 bottoms; the five amounts above; R400,355.00, R129,474.80 and 32%; the bucket evidence row (R29.90/R3.75/R38.70 exact, R39.12/free/R44.99 exact, R36.50/R7.42/R50.51 close, R39.00/R5.42/R51.08 exact; median R47.75; top R54.91; R357.09 per unit, R42,850.80 total); the match counts 19/17/18/16; "2 close matches"; and the Bulkline chat quote (120 × R29.90 + R450 = R4,038.00 excl., R4,643.70 incl. VAT).

## Hand-computed check sheet
All amounts in cents unless shown in rand. `rhu` = round half up.

**Line 1, bucket (qty 120, 4 comparables, bulk prices, Bid B significantly above)**
| Supplier | Unit excl. | Delivery / unit | Sum | × 1.15 | Delivered |
|---|---|---|---|---|---|
| Bulkline | 2990 | rhu(45000/120 = 375) = 375 | 3365 | 3869.75 | 3870 (R38.70) |
| Umzimvelo Hardware | 3912 | 0 | 3912 | 4498.80 | 4499 (R44.99) |
| Cartwheel (close) | 3650 | rhu(741.67) = 742 | 4392 | 5050.80 | 5051 (R50.51) |
| Halo | 3900 | rhu(541.67) = 542 | 4442 | 5108.30 | 5108 (R51.08) |

Sorted 3870, 4499, 5051, 5108. Bottom 3870. Top = rhu((4499 + 5051) × 11500 / 20000) = rhu(5491.25) = **5491 (R54.91)**. Bid 41200 > 5491 × 1.25 = 6863.75 → significantly above. % = rhu(35709 × 100 / 5491 = 650.32) = **650**. Amount = 35709 × 120 = **4285080 (R42,850.80)**.

**Line 3, gloves (qty 200, 4 comparables, Bid B above range)**
| Supplier | Unit excl. | Delivery / unit | Delivered |
|---|---|---|---|
| Bulkline | 10036 | 225 | rhu(10261 × 1.15 = 11800.15) = 11800 |
| Umzimvelo Hardware | 12899 | 0 | rhu(14833.85) = 14834 |
| Cartwheel | 10050 | 445 | rhu(10495 × 1.15 = 12069.25) = 12069 |
| Halo | 12212 | 325 | rhu(12537 × 1.15 = 14417.55) = 14418 |

Sorted 11800, 12069, 14418, 14834. Top = rhu(26487 × 11500 / 20000 = 15230.025) = **15230**. Bid 16800: above 15230 but ≤ 15230 × 1.25 = 19037.5 → above range. % = rhu(157000 / 15230 = 10.31) = **10**. Amount = 1570 × 200 = **314000 (R3,140.00)**.

**Line 18, wet-floor sign (qty 25 < 50 so single prices, 3 comparables, includes a half-up case)**
| Supplier | Unit excl. | Delivery / unit | Delivered |
|---|---|---|---|
| Bulkline | 11156 | 45000/25 = 1800 | rhu(12956 × 1.15 = 14899.40) = 14899 |
| Umzimvelo Hardware | 16750 | 0 | rhu(19262.50) = **19263** (half up) |
| Halo | 12371 | 65000/25 = 2600 | rhu(14971 × 1.15 = 17216.65) = 17217 |

Sorted 14899, 17217, 19263. Odd count: top = rhu(17217 × 11500 / 10000 = 19799.55) = **19800**. Bid B 18900 ≤ 19800 → within range.

**Small-order hypothetical: line 18 at qty 12** (not in the demo tender; uplift applies because 12 < 20)
- Bulkline: 45000/12 = 3750 exactly (rhu of 3750.0); rhu((11156 + 3750) × 1.15 = 17141.90) = 17142.
- Umzimvelo Hardware: 19263 (as above).
- Halo: rhu(65000/12 = 5416.67) = 5417; rhu((12371 + 5417) × 1.15 = 20456.20) = 20456.
- Median 19263; allowance 10% + 5% + 10% = 2500 bp; top = rhu(19263 × 12500 / 10000 = 24078.75) = **24079**. A R189.00 bid is within range; without the uplift the top would be 22152 (rhu(22152.45)).

**Other edge cases in the data:** line 9 has qty 50 = `bulkMinimumQuantity` (bulk price applies); line 5 Bulkline delivers at rhu(25130 × 1.15 = 28899.5) = 28900 (half up); line 16 Cartwheel shows the R890 / 60 = 1483.33 → 1483 case; the task's R890 / 120 = R7.42 case is the line 1 bucket.
