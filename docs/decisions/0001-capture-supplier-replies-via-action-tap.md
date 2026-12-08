# 0001: Capture market supplier replies via an action-registry tap

Date: 2026-12-07 · Status: accepted

## Context
In the runtime (nsDeploy copy in agentic-web, HEAD e648b7e), a peer network's result reaches the caller **only as text to the model**; there is no event or hook for page code. If the model copies 20 lines of prices into `compute_fair_range`, numbers can be mistyped. That undermines the claim that "fixed rules, not the AI, decide".

Every bridge action a peer runs (including each supplier's `quote_items`) executes through the caller's shared `engine.actions` registry (`runtime/engine.js:453`, `runtime/action-transport.js:142-181`).

## Decision
After `boot()`, TenderLens wraps `engine.actions.execute` once. It records `{origin, args, result}` for every `…#quote_items` receipt into page state. `compute_fair_range` takes **no numbers from the model**: it reads the captured receipts. It also checks the captured `args` against the loaded schedule and flags any mismatch.

The model only passes a verbatim request string obtained from the `get_supplier_request` read action. `quote_items` takes `{request_text}` in the fixed `TENDERLENS-QUOTE/1` format, and the supplier's code parses it. `compute_fair_range` requires the captured `request_text` to equal the expected text exactly.

The tap only records during an active price-check run (keyed by run id, cleared on each new check). It only accepts `status:"succeeded"`, an included supplier origin and a schema-valid result. This stops later chat turns from changing results after the fingerprint is computed.

## Consequences
- Prices are exact, and the "model never decides" claim holds.
- This relies on an undocumented property of the runtime. It's safe because the runtime copy is frozen in our repo. **Never edit `runtime/`**: wrap, don't patch, so any byte-for-byte validation still passes.
- If the tap ever sees no receipt for a supplier, that supplier is marked "couldn't read reply". The fair range uses the remaining suppliers (minimum 2, otherwise the line is "not checked").
