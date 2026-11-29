# Zerno visual UX scorecard

**Status:** baseline protocol; ratings are intentionally pending inspected screenshots.  
**Baseline source:** `pizza` branch.  
**Production reference:** https://friday.andcoffee.online/  
**Audit owner:** storefront first; staff interfaces after the customer baseline stabilizes.

## Purpose

This scorecard measures the quality of the customer experience and visual presentation screen by screen. It is not a product-image audit, an automated test summary, or a source-code review. Images are considered only as one part of the page composition and content hierarchy.

Each screen gets a stable screenshot ID, its own criterion scores out of 10, a weighted total, evidence-backed findings, and a before/after comparison after implementation.

## Baseline capture contract

Every screenshot record must include:

- Screenshot ID and relative file path.
- Capture timestamp and exact commit SHA (or production URL/build where a commit cannot be established).
- Brand: coffee or delivery.
- Role/auth state: cold guest, hydrated guest, authenticated customer; staff roles are a later phase.
- Exact URL and query parameters.
- Viewport width × height and device scale factor.
- State: first paint, hydrated menu, scrolled catalog, product detail/variant, cart, checkout, profile, bonuses, modal/overlay.
- Capture source: dedicated Playwright visual-audit run, Firecrawl browser capture, or historical CI artifact.
- Evidence quality: `baseline` (isolated, repeatable and visually inspected), `supporting` (component/regression test), or `preliminary` (unknown session or unverified visibility).

Never score a preliminary capture as a final baseline. A Firecrawl HTML scrape does not prove a guest-visible state. A test screenshot taken against a seeded test database is not a production screenshot. DOM presence is not visibility. Do not include customer personal data, active order details, tokens, or staff secrets.

## Viewport matrix

| Key | Viewport | Purpose |
|---|---:|---|
| XS | 320 × 740 | Very compact phone |
| M | 390 × 844 | Primary phone |
| T | 768 × 1024 | Tablet |
| D | 1440 × 900 | Desktop |

At minimum, record XS and M for the mobile-first storefront. T and D are required before declaring a page responsive and visually accepted across breakpoints.

## Score dimensions

Each dimension is rated 0–10. Use integer or half-point scores. A high score requires positive visual evidence, not merely the absence of an obvious defect.

| Dimension | Weight | 10 means |
|---|---:|---|
| Visual hierarchy | 20% | The primary purpose, key information and next action are immediately obvious |
| Composition and spacing | 15% | Alignment, balance, rhythm and whitespace feel intentional |
| Typography and readability | 15% | Text hierarchy, line length, size, contrast and wrapping are comfortable |
| Navigation and orientation | 15% | Users know where they are and how to move between relevant sections |
| Action clarity and feedback | 15% | Controls are discoverable; selected, loading, success and error states are understandable |
| Density and content quality | 10% | No distracting clutter or unhelpful empty areas; content is easy to scan |
| Responsive fit and accessibility | 10% | No clipping/overflow; touch, focus, safe area and contrast are usable |

**Weighted screen score** = sum(score × weight). Report to one decimal place. Never average away a critical defect: add a severity flag and state the blocker separately.

### Score interpretation

- 9.0–10.0: polished; only minor refinements.
- 8.0–8.9: strong; a few focused improvements.
- 7.0–7.9: usable but visibly inconsistent or unnecessarily effortful.
- 6.0–6.9: several notable usability or presentation problems.
- 4.0–5.9: substantial friction; redesign of the screen structure may be needed.
- 0.0–3.9: broken, confusing or inaccessible for the tested task.

Do not invent scores when a screenshot has not been inspected. Use `—` (not assessed).

## Screen inventory and stable IDs

For every screen, capture the first viewport and a full-page/scroll capture where the content makes that useful. The following is the initial screen inventory; add states when a real workflow reveals them.

| Screen ID | Brand | Screen/state | XS | M | T | D | Priority |
|---|---|---|---:|---:|---:|---:|---|
| COF-HOME | Coffee | Alias of COF-MENU route; header and first viewport scored with menu | same route | same route | same route | same route | — |
| COF-MENU | Coffee | Catalog, search, category navigation and scroll | pending | pending | pending | pending | P0 |
| COF-ITEM | Coffee | Product preview, description and composition | pending | baseline | pending | baseline | P1 |
| COF-PROFILE | Coffee | Customer profile | pending | pending | pending | pending | P1 |
| COF-BONUS | Coffee | Loyalty stamps, progress, gift and QR entry | pending | pending | pending | pending | P1 |
| COF-CART | Coffee | Cart / selected items | pending | pending | pending | pending | P1 |
| COF-CHECKOUT | Coffee | Checkout and validation | pending | pending | pending | pending | P1 |
| DEL-HOME | Delivery | Alias of DEL-MENU route; header, ticker and first viewport scored with menu | same route | same route | same route | same route | — |
| DEL-MENU | Delivery | Catalog, search, category rail and scroll | pending | pending | pending | pending | P0 |
| DEL-ITEM | Delivery | Pizza preview, size/crust variants and nutrition | pending | baseline | pending | baseline | P1 |
| DEL-CART | Delivery | Cart, quantities, modifiers and totals | baseline | baseline | baseline | baseline | P0 |
| DEL-CHECKOUT | Delivery | Address, delivery/pickup, slot, payment and validation | pending | pending | pending | pending | P0 |
| DEL-PROFILE | Delivery | Customer profile, orders and settings | pending | pending | pending | pending | P2 |
| DEL-ORDER | Delivery | Order confirmation/tracking | pending | pending | pending | pending | P1 |

Staff phase (after guest baseline): CASHIER, DISPATCH, ADMIN. Use the same capture metadata and scoring dimensions, but do not combine these with customer-facing averages.

## Preliminary visual review — CI screenshot set (2026-11-05)

**Evidence class:** supporting, not final production baseline. Screenshots are actual rendered pixels from the Playwright CI test server with fixture/test catalog data. They are suitable for evaluating shell geometry, hierarchy, typography, navigation and visible overlays; they are not suitable for judging real production product photography, catalog completeness, live promotion content or the final production guest state.

**Weighted scores (7 dimensions, out of 10):**

| Screen / viewport | Score | Primary evidence |
|---|---:|---|
| COF-MENU · 320×740 | 7.5 | Ticker is an intentional looping marquee; support/chat launcher crowded the next card in this pre-#167 capture |
| COF-MENU · 390×844 | 7.4 | Ticker clips; support/chat FAB crowds card media |
| COF-MENU · 768×1024 | 8.1 | Better two-column balance; ticker uses the intended continuous marquee |
| COF-MENU · 1440×900 | 7.5 | Menu and bonus sign-up card are visible; lower sidebar area remains quiet, pending production review |
| DEL-MENU · 320×740 | 6.6 | Floating support/chat FAB obscures the Add area; horizontal filter chips are clipped |
| DEL-MENU · 390×844 | 6.6 | Support/chat FAB overlapped Add in the pre-#167 capture; ingredient filters continue horizontally; ticker is an intentional marquee |
| DEL-MENU · 1440×900 | 7.8 | Profile sign-in card is visible; ingredient-filter chips clip at the right edge; category rail and ingredient filters are distinct navigation levels |

These are provisional screen scores for the rendered CI state, not product acceptance scores. Replace/reconfirm them with the production capture before considering the baseline frozen. The seven component scores are recorded in the score register above.

### Screenshot evidence inspected

| Screenshot ID | Viewport | Capture state | Evidence notes |
|---|---:|---|---|
| COF-MENU-XS | 320×740 | Guest first viewport | Header, ticker, rail, search and first card inspected |
| COF-MENU-M | 390×844 | Guest first viewport | Header, ticker, rail, search and card overlay inspected |
| COF-MENU-T | 768×1024 | Guest first viewport | Two-column menu and navigation inspected |
| COF-MENU-D | 1440×900 | Guest first viewport | Three-column catalog and right-side panel inspected |
| DEL-MENU-XS | 320×740 | Guest first viewport | Filter clipping and floating support FAB/Add overlap inspected |
| DEL-MENU-M | 390×844 | Guest first viewport | Floating support/chat button visibly covers part of the Add control |
| DEL-MENU-D | 1440×900 | Guest first viewport | Three-column cards, hydrated guest profile prompt and ingredient-filter clipping inspected |

Artifact: `visual-ux-baseline-test-42089915249.zip` (GitHub Actions run `42089915249`). It contains 16 viewport PNGs and 8 state metadata JSON files. The full-page hydrated catalog PNGs are supplementary; score rows above use first-viewport captures at the same viewport.

**Ticker behavior clarification (2026-11-06, source/test review):** the ticker's clipped viewport is intentional. `admin-extra.js` adds a hidden duplicate announcement group only when the complete text group overflows, then loops the pair with `zt-marquee`. Under `prefers-reduced-motion: reduce`, the animation is disabled and `.tickerViewport` becomes horizontally scrollable. `tests/pour-accessibility.spec.js` verifies the duplicate group, animation, 34px height, zero header gap, reduced-motion mode, and manual scroll. Do not file a ticker defect solely because text extends beyond the viewport in a static screenshot; verify that the marquee runs or that reduced-motion scrolling works.

**Hydration/capture correction (2026-11-06, run `42185234269`, test server):** the earlier “empty right-side delivery profile” observation was invalid. The cold screenshot was captured before the guest profile resolver completed; the stable hydrated desktop capture shows the selected Profile tab and visible phone sign-in prompt. At widths up to 1180px the profile panel is an intentionally closed drawer, so its body is not expected to be visible in the storefront viewport. The horizontal row contains ingredient filters; the left rail contains menu categories and they are not duplicate navigation.

The capture now records three separate states: cold first viewport, hydrated first viewport (normal CSS, `fullPage: false`), and supplementary full-page catalog. The full-page capture temporarily sets `content-visibility: visible` on catalog cards so off-screen content is rendered; metadata records `fullPageContentVisibilityOverride: true`. Do not use that supplemental image as a first-viewport score source. The screenshots remain test-server evidence, not production acceptance evidence.

**First confirmed UX finding from the test screenshots:** the fixed support launcher `#chatFab.chat-fab` (distinct from the cart launcher `#cartFab`) overlaps the product card's `Добавить` control on delivery XS/M. This should be the first focused improvement candidate. Keep order/cart behavior unchanged; adjust only the support FAB collision/placement and add a screenshot regression asserting that `#chatFab` and the product `[data-add]` bounding boxes do not intersect.

## Screenshot register

Keep one row per physical screenshot, even when several screenshots belong to one screen ID.

| Screenshot ID | Screen ID | Commit/build | Brand/role | Viewport | State | Source | Evidence quality | File |
|---|---|---|---|---|---|---|---|---|
| COF-MENU-XS | COF-MENU | f06a94b | coffee / guest-cold-context | 320×740 | first-viewport | Playwright CI test server, run 42089915249 | supporting | `COFFEE-GUEST-INITIAL-GUEST-STATE-XS.png` |
| COF-MENU-M | COF-MENU | f06a94b | coffee / guest-cold-context | 390×844 | first-viewport | Playwright CI test server, run 42089915249 | supporting | `COFFEE-GUEST-INITIAL-GUEST-STATE-M.png` |
| COF-MENU-T | COF-MENU | f06a94b | coffee / guest-cold-context | 768×1024 | first-viewport | Playwright CI test server, run 42089915249 | supporting | `COFFEE-GUEST-INITIAL-GUEST-STATE-T.png` |
| COF-MENU-D | COF-MENU | f06a94b | coffee / guest-cold-context | 1440×900 | first-viewport | Playwright CI test server, run 42089915249 | supporting | `COFFEE-GUEST-INITIAL-GUEST-STATE-D.png` |
| DEL-MENU-XS | DEL-MENU | f06a94b | delivery / guest-cold-context | 320×740 | first-viewport | Playwright CI test server, run 42089915249 | supporting | `DELIVERY-GUEST-INITIAL-GUEST-STATE-XS.png` |
| DEL-MENU-M | DEL-MENU | f06a94b | delivery / guest-cold-context | 390×844 | first-viewport | Playwright CI test server, run 42089915249 | supporting | `DELIVERY-GUEST-INITIAL-GUEST-STATE-M.png` |
| DEL-MENU-D | DEL-MENU | f06a94b | delivery / guest-cold-context | 1440×900 | first-viewport | Playwright CI test server, run 42089915249 | supporting | `DELIVERY-GUEST-INITIAL-GUEST-STATE-D.png` |

| COF-MENU-HYDRATED-D | COF-MENU | d5e1ddc | coffee / guest | 1440×900 | hydrated first viewport | Playwright CI test server, run 42185234269 | supporting | `COFFEE-GUEST-HYDRATED-MENU-VIEWPORT-D.png` |
| DEL-MENU-HYDRATED-D | DEL-MENU | d5e1ddc | delivery / guest | 1440×900 | hydrated first viewport | Playwright CI test server, run 42185234269 | supporting | `DELIVERY-GUEST-HYDRATED-MENU-VIEWPORT-D.png` |
| COF-MENU-FULL-D | COF-MENU | d5e1ddc | coffee / guest | 1440×900 | full-page supplemental | Playwright CI test server, run 42185234269; content-visibility override | supporting only | `COFFEE-GUEST-HYDRATED-MENU-D.png` |
| DEL-MENU-FULL-D | DEL-MENU | d5e1ddc | delivery / guest | 1440×900 | full-page supplemental | Playwright CI test server, run 42185234269; content-visibility override | supporting only | `DELIVERY-GUEST-HYDRATED-MENU-D.png` |

| COF-MENU-PROD-XS | COF-MENU | capture b328900 / last deploy 3797e1c | coffee / isolated guest | 320×740 | hydrated first viewport | Visual UX Baseline #46286440684, production | baseline | `artifacts/visual-audit/COFFEE-GUEST-HYDRATED-MENU-VIEWPORT-XS.png` |
| COF-MENU-PROD-M | COF-MENU | capture b328900 / last deploy 3797e1c | coffee / isolated guest | 390×844 | hydrated first viewport | Visual UX Baseline #46286440684, production | baseline | `artifacts/visual-audit/COFFEE-GUEST-HYDRATED-MENU-VIEWPORT-M.png` |
| COF-MENU-PROD-T | COF-MENU | capture b328900 / last deploy 3797e1c | coffee / isolated guest | 768×1024 | hydrated first viewport | Visual UX Baseline #46286440684, production | baseline | `artifacts/visual-audit/COFFEE-GUEST-HYDRATED-MENU-VIEWPORT-T.png` |
| COF-MENU-PROD-D | COF-MENU | capture b328900 / last deploy 3797e1c | coffee / isolated guest | 1440×900 | hydrated first viewport | Visual UX Baseline #46286440684, production | baseline | `artifacts/visual-audit/COFFEE-GUEST-HYDRATED-MENU-VIEWPORT-D.png` |
| DEL-MENU-PROD-XS | DEL-MENU | capture b328900 / last deploy 3797e1c | delivery / isolated guest | 320×740 | hydrated first viewport | Visual UX Baseline #46286440684, production | baseline | `artifacts/visual-audit/DELIVERY-GUEST-HYDRATED-MENU-VIEWPORT-XS.png` |
| DEL-MENU-PROD-M | DEL-MENU | capture b328900 / last deploy 3797e1c | delivery / isolated guest | 390×844 | hydrated first viewport | Visual UX Baseline #46286440684, production | baseline | `artifacts/visual-audit/DELIVERY-GUEST-HYDRATED-MENU-VIEWPORT-M.png` |
| DEL-MENU-PROD-T | DEL-MENU | capture b328900 / last deploy 3797e1c | delivery / isolated guest | 768×1024 | hydrated first viewport | Visual UX Baseline #46286440684, production | baseline | `artifacts/visual-audit/DELIVERY-GUEST-HYDRATED-MENU-VIEWPORT-T.png` |
| DEL-MENU-PROD-D | DEL-MENU | capture b328900 / last deploy 3797e1c | delivery / isolated guest | 1440×900 | hydrated first viewport | Visual UX Baseline #46286440684, production | baseline | `artifacts/visual-audit/DELIVERY-GUEST-HYDRATED-MENU-VIEWPORT-D.png` |
| DEL-CART-PROD-XS | DEL-CART | capture b328900 / last deploy 3797e1c | delivery / guest-cold-context | 320×740 | cart open, one item, checkout form scroll | Visual UX Baseline #46286440684, production, 2026-11-29 16:54:34Z | baseline | `artifacts/visual-audit/DELIVERY-GUEST-CART-OPEN-320X740.png` |
| DEL-CART-PROD-M | DEL-CART | capture b328900 / last deploy 3797e1c | delivery / guest-cold-context | 390×844 | cart open, one item, checkout form scroll | Visual UX Baseline #46286440684, production, 2026-11-29 16:53:40Z | baseline | `artifacts/visual-audit/DELIVERY-GUEST-CART-OPEN-390X844.png` |
| DEL-CART-PROD-T | DEL-CART | capture b328900 / last deploy 3797e1c | delivery / guest-cold-context | 820×1024 | cart open, one item, checkout form scroll | Visual UX Baseline #46286440684, production, 2026-11-29 16:54:05Z | baseline | `artifacts/visual-audit/DELIVERY-GUEST-CART-OPEN-820X1024.png` |
| DEL-CART-PROD-D | DEL-CART | capture b328900 / last deploy 3797e1c | delivery / guest-cold-context | 1440×900 | cart open, one item, checkout form scroll | Visual UX Baseline #46286440684, production, 2026-11-29 16:54:12Z | baseline | `artifacts/visual-audit/DELIVERY-GUEST-CART-OPEN-1440X900.png` |
| COF-ITEM-PROD-M | COF-ITEM | capture b328900 / last deploy 3797e1c | coffee / isolated guest | 390×844 | product preview open | Visual UX Baseline #46286440684, production, 2026-11-29 16:54:38Z | baseline | `artifacts/visual-audit/COFFEE-GUEST-PRODUCT-DETAIL-OPEN-390X844.png` |
| COF-ITEM-PROD-D | COF-ITEM | capture b328900 / last deploy 3797e1c | coffee / isolated guest | 1440×900 | product preview open | Visual UX Baseline #46286440684, production, 2026-11-29 16:54:40Z | baseline | `artifacts/visual-audit/COFFEE-GUEST-PRODUCT-DETAIL-OPEN-1440X900.png` |
| DEL-ITEM-PROD-M | DEL-ITEM | capture b328900 / last deploy 3797e1c | delivery / isolated guest | 390×844 | product preview / variant selection open | Visual UX Baseline #46286440684, production, 2026-11-29 16:54:42Z | baseline | `artifacts/visual-audit/DELIVERY-GUEST-PRODUCT-DETAIL-OPEN-390X844.png` |
| DEL-ITEM-PROD-D | DEL-ITEM | capture b328900 / last deploy 3797e1c | delivery / isolated guest | 1440×900 | product preview / variant selection open | Visual UX Baseline #46286440684, production, 2026-11-29 16:54:45Z | baseline | `artifacts/visual-audit/DELIVERY-GUEST-PRODUCT-DETAIL-OPEN-1440X900.png` |

Compact-landscape supplements were also captured at 844×390 and 1024×390 for both brands. Their category capsule is fixed at the bottom; the first product title/description remain above it, while deeper card controls are reached by scrolling. See `tests/menu-header-rail-layout.spec.js` and `tests/mobile-bottom-category-rail.spec.js`. The production screenshots are stored in artifact [run #46286440684](https://github.com/h0wller/zerno-app/actions/runs/46286440684/artifacts/15320352005).

Suggested filename: `<screenshot-id>__<commit-short>__<state>.png`.

## Score register

One row per screen and viewport. The eight `COF-MENU` / `DEL-MENU` rows, four `COF-ITEM` / `DEL-ITEM` product-preview rows, and four `DEL-CART` rows below are visually inspected production baseline states from run #46286440684; they supersede the earlier supporting/test-server values in the historical section above. Other screen/state rows remain unassessed. Do not substitute CI pass/fail for visual review.

| Screen ID | Viewport | Hierarchy | Composition | Typography | Navigation | Actions | Density | Responsive/a11y | Total /10 | Critical finding |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| COF-HOME | XS | — | — | — | — | — | — | — | — | Same public route as COF-MENU; no distinct home screen to score |
| COF-HOME | M | — | — | — | — | — | — | — | — | Same public route as COF-MENU; no distinct home screen to score |
| COF-HOME | T | — | — | — | — | — | — | — | — | Same public route as COF-MENU; no distinct home screen to score |
| COF-HOME | D | — | — | — | — | — | — | — | — | Same public route as COF-MENU; no distinct home screen to score |
| COF-MENU | XS | 8 | 7.5 | 7.5 | 7.5 | 8 | 7.5 | 7.5 | 7.7 | Production image, first card and category rail inspected; search placeholder is compact at 320px but remains usable |
| COF-MENU | M | 8.5 | 8 | 8 | 8 | 8 | 7.5 | 8 | 8.1 | Production hydrated menu inspected; header/search, cards and fixed dock are clear, no support/search collision |
| COF-MENU | T | 8.5 | 8 | 8.5 | 8 | 8 | 8 | 8 | 8.2 | Two-column catalog is balanced; fixed dock overlays only the next row at the viewport edge |
| COF-MENU | D | 8.5 | 8 | 8.5 | 8 | 8 | 7.5 | 8 | 8.1 | Three catalog columns plus the separate profile sign-in panel; no confirmed defect in the open whitespace |
| COF-ITEM | XS | — | — | — | — | — | — | — | — | Not assessed |
| COF-ITEM | M | 8.5 | 8.5 | 8 | 8 | 8 | 8.5 | 8 | 8.2 | Product image, name, volume, price, description and ingredient are visible; no clipping. Close/zoom actions are clear |
| COF-ITEM | T | — | — | — | — | — | — | — | — | Not assessed |
| COF-ITEM | D | 8.5 | 8.5 | 8.5 | 8 | 8 | 8.5 | 8 | 8.3 | Centered preview scales cleanly on desktop; image and product metadata remain balanced, no overflow |
| COF-PROFILE | XS | — | — | — | — | — | — | — | — | Not assessed |
| COF-PROFILE | M | — | — | — | — | — | — | — | — | Not assessed |
| COF-PROFILE | T | — | — | — | — | — | — | — | — | Not assessed |
| COF-PROFILE | D | — | — | — | — | — | — | — | — | Not assessed |
| COF-BONUS | XS | — | — | — | — | — | — | — | — | Not assessed |
| COF-BONUS | M | — | — | — | — | — | — | — | — | Not assessed |
| COF-BONUS | T | — | — | — | — | — | — | — | — | Not assessed |
| COF-BONUS | D | — | — | — | — | — | — | — | — | Not assessed |
| COF-CART | XS | — | — | — | — | — | — | — | — | Not assessed |
| COF-CART | M | — | — | — | — | — | — | — | — | Not assessed |
| COF-CART | T | — | — | — | — | — | — | — | — | Not assessed |
| COF-CART | D | — | — | — | — | — | — | — | — | Not assessed |
| COF-CHECKOUT | XS | — | — | — | — | — | — | — | — | Not assessed |
| COF-CHECKOUT | M | — | — | — | — | — | — | — | — | Not assessed |
| COF-CHECKOUT | T | — | — | — | — | — | — | — | — | Not assessed |
| COF-CHECKOUT | D | — | — | — | — | — | — | — | — | Not assessed |
| DEL-HOME | XS | — | — | — | — | — | — | — | — | Same public route as DEL-MENU; no distinct home screen to score |
| DEL-HOME | M | — | — | — | — | — | — | — | — | Same public route as DEL-MENU; no distinct home screen to score |
| DEL-HOME | T | — | — | — | — | — | — | — | — | Same public route as DEL-MENU; no distinct home screen to score |
| DEL-HOME | D | — | — | — | — | — | — | — | — | Same public route as DEL-MENU; no distinct home screen to score |
| DEL-MENU | XS | 8 | 7.5 | 7.5 | 7 | 7.5 | 7.5 | 7 | 7.5 | First card and option controls are legible; ingredient filters intentionally scroll horizontally; Add action sits below the first viewport at 320px |
| DEL-MENU | M | 8.5 | 8 | 8 | 8 | 8.5 | 8 | 8 | 8.2 | First pizza card exposes all size/crust choices and Add CTA; support action is in the toolbar and no longer covers the card action |
| DEL-MENU | T | 8.5 | 8 | 8 | 8 | 8.5 | 8 | 8 | 8.2 | Two-column catalog; first-row options and Add buttons are visible; bottom rail covers only the following row at the fold |
| DEL-MENU | D | 8.5 | 8 | 8.5 | 7.5 | 8.5 | 8 | 8 | 8.2 | Three product columns plus profile sign-in panel; ingredient-filter row has a visible horizontal-scroll cue; page width does not overflow |
| DEL-ITEM | XS | — | — | — | — | — | — | — | — | Not assessed |
| DEL-ITEM | M | 8.5 | 8 | 8 | 8 | 8.5 | 8 | 8 | 8.1 | Four size/crust options wrap 3+1 at 390px; nutrition metrics and disclaimer remain visible, no clipping |
| DEL-ITEM | T | — | — | — | — | — | — | — | — | Not assessed |
| DEL-ITEM | D | 8.5 | 8.5 | 8.5 | 8 | 8.5 | 8.5 | 8 | 8.4 | Centered desktop preview keeps all four variant choices on one row; nutrition block fits without overflow |
| DEL-CART | XS | 8.5 | 7.5 | 8 | 7.5 | 8.5 | 7.5 | 7.5 | 7.9 | Item, recommendations, pickup/delivery form and fixed totals/CTA are ordered clearly; checkout details continue below the fold as an intentional scroll area |
| DEL-CART | M | 8.5 | 8 | 8 | 8 | 8.5 | 8 | 8 | 8.2 | Quantity, modifier entry, recommendations and delivery method are visible; footer remains distinct while the form scrolls independently |
| DEL-CART | T | 8.5 | 8.5 | 8.5 | 8 | 8.5 | 8.5 | 8.5 | 8.4 | Full-width cart balances item/recommendation blocks and checkout form; fixed footer remains separated from the scroll body |
| DEL-CART | D | 8.5 | 8.5 | 8.5 | 8 | 8.5 | 8.5 | 8 | 8.4 | Right-side cart drawer preserves catalog context; delivery form scrolls independently above a persistent totals/CTA footer |
| DEL-CHECKOUT | XS | — | — | — | — | — | — | — | — | Not assessed |
| DEL-CHECKOUT | M | — | — | — | — | — | — | — | — | Not assessed |
| DEL-CHECKOUT | T | — | — | — | — | — | — | — | — | Not assessed |
| DEL-CHECKOUT | D | — | — | — | — | — | — | — | — | Not assessed |
| DEL-PROFILE | XS | — | — | — | — | — | — | — | — | Not assessed |
| DEL-PROFILE | M | — | — | — | — | — | — | — | — | Not assessed |
| DEL-PROFILE | T | — | — | — | — | — | — | — | — | Not assessed |
| DEL-PROFILE | D | — | — | — | — | — | — | — | — | Not assessed |
| DEL-ORDER | XS | — | — | — | — | — | — | — | — | Not assessed |
| DEL-ORDER | M | — | — | — | — | — | — | — | — | Not assessed |
| DEL-ORDER | T | — | — | — | — | — | — | — | — | Not assessed |
| DEL-ORDER | D | — | — | — | — | — | — | — | — | Not assessed |

## Findings ledger

Each finding needs a stable ID and:

- Severity: Blocker / High / Medium / Low.
- Screen ID(s) and screenshot ID(s).
- Observed evidence and reproduction context.
- Why it harms usability, comprehension, trust or visual quality.
- Proposed change and what must remain unchanged.
- Acceptance criteria and a Playwright or manual verification method.
- Before/after score impact.

Do not label a code smell or DOM scrape oddity as a UX defect without user-visible evidence. Keep visual-only work separate from order, pricing, promotion, loyalty, payment, API and database behavior.

## Improvement cycle

1. Freeze the baseline: record commit, source and screenshot set.
2. Review one screen (or one closely related group) at a time.
3. Agree the main issues and target visual direction before coding.
4. Implement one bounded UX concern per PR, based on `pizza`.
5. Run targeted Playwright and the relevant CI gates.
6. Capture the identical screen IDs, viewports, role and states again.
7. Inspect the actual before/after pixels and re-score the same seven dimensions.
8. Record score deltas, unresolved defects and regressions. Do not regenerate snapshots just to make tests green.
9. Only call a screen improved when both usability and visual evidence support the change.

## Evidence and current limitations

- Existing `tests/ui-baseline.spec.js` is a useful regression starting point, but it mixes guest, profile, cashier, dispatcher, admin and support captures and runs against a test server/database. It is not the visual scorecard.
- Existing CI has named feature jobs and artifact uploads. CI artifacts can support component-level review, but seeded data and interaction-specific screenshots must be clearly labeled.
- Firecrawl can capture production pages, but if its browser session cannot establish isolated cold-guest state or its screenshot cannot be retrieved for pixel inspection, mark that evidence preliminary.
- A dedicated Playwright capture lane should create deterministic, isolated guest contexts for both brands, capture first paint and hydrated states, emit screenshot metadata and JSON score-register rows, and upload PNGs as a named artifact. Staff capture remains a separate later workflow.
- No local browser/DevTools access is required from the user when GitHub Actions can run the capture. Do not imply a local interactive browser is attached when it is not.

### Production capture — 2026-11-29

- Workflow: [Visual UX Baseline #46286440684](https://github.com/h0wller/zerno-app/actions/runs/46286440684), `workflow_dispatch`, branch `pizza`, harness SHA `b328900bd5017c26e336b63ad4451816652bbed4`.
- Production URL: `https://friday.andcoffee.online`; manifest timestamp `2026-11-29T16:55:16Z`; device scale factor 1.
- Exact Playwright result: **62 passed, 0 failed, 0 flaky** in 1.7 minutes. Capture job and artifact upload both succeeded.
- Artifact: [visual-ux-baseline-46286440684](https://github.com/h0wller/zerno-app/actions/runs/46286440684/artifacts/15320352005), 30,048,989 bytes, 115 PNG files, 61 manifest records plus `manifest.json`. The run checked out the merged test harness; the latest recorded successful deployment remains run #46276073864 at app SHA `3797e1cb805bb4052a97fcfd95c71101b06c8719`. PR #406 only changed the test helper, so it did not require a production deployment.
- The eight hydrated menu first-viewport PNGs at 320×740, 390×844, 768×1024 and 1440×900 were opened and visually reviewed for both brands. These eight rows are now the production baseline scores above. Cold first-viewport frames and extended viewports (including 844×390 / 1024×390) were also captured; full-page captures with a `content-visibility` override are supplemental and were not scored as first-viewport evidence.
- Findings: at standard portrait/tablet viewports the delivery first-card size/crust choices and Add action are visible at 390px and 768px; at 320px the first card's Add action falls below the initial viewport and requires a short scroll. The ingredient subfilter row is a horizontal scroller with an explicit edge cue, not document overflow. The support launcher remains in the search toolbar and does not obscure the product CTA. Coffee has no cart/Add controls by design. At 1440px the production grid correctly shows three columns; four columns are expected at 1600px+ and are covered by the desktop grid tests.
- Compact landscape is deliberately denser: `160-11-canonical-grid-menu.css` reduces the media slot to 20px and keeps the first title/description above the fixed category capsule. Deeper card controls are reached by scrolling; the bottom-rail tests check the last card/CTA can clear the occupied rail. This is not being filed as an unintended overlap.
- The four product-preview captures and four delivery cart captures above are clean guest-cold production states (`imageFixture: false`, `staffRole: null`) and are scored separately. The cart capture records `cartOpen: true`, one item and matching document/client widths; no authenticated customer fixture is used. Other captured states remain supporting evidence, not clean live-user production states: coffee loyalty/profile and delivery checkout use synthetic customer fixtures; registration/pending activation use mocked responses; admin search/promo screens mock staff APIs; order tracking uses a synthetic order and never submits an order. Do not assign those rows a production guest score from this run.

## Current baseline verdict

**Partially accepted production baseline.** The hydrated guest menu for both brands is scored at all four agreed viewports; the coffee/delivery product-preview modal is scored at 390×844 and 1440×900; and the delivery cart is scored at 320×740, 390×844, 820×1024 and 1440×900. That gives 16 scored production rows across 48 distinct screen/viewport states; the eight nominal HOME rows are aliases of the same MENU routes and are not double-counted. Profile/loyalty, checkout, registration, order and staff states still need distinct review; the fixture-driven captures remain supporting evidence only. Issue #164 stays open until the remaining screen inventory is reviewed and the prioritized findings are recorded.

## Guardrails

- Base all implementation PRs on `pizza`, never `main`.
- Customer storefront first; staff second.
- No broad visual rewrite before evidence review.
- Preserve existing CLS, accessibility, keyboard/focus, safe-area and checkout contracts.
- No business logic/API/DB/order/discount/loyalty changes in visual-only work.
- Update the screenshot register and score register after each accepted visual PR.


## G. Merged implementation follow-ups and remaining acceptance

These items are tracked separately from the numeric production score register. A checked item means the implementation was merged and its documented browser/CI evidence exists; it does **not** certify native iOS/Telegram behavior or freeze the production visual baseline.

- [x] **Profile polish** — hint removed, promo action kept on one line, coffee social links distributed across the card, drawer dismissal cleaned up. [PR #177](https://github.com/h0wller/zerno-app/pull/177), merged into `pizza` as `401fa8fe727854249dbd4f93d1ddcf52cb599df8`.
- [x] **Mobile support launcher placement** — the existing `#chatFab` moved into the active mobile storefront toolbar; its collision with the product action was addressed. [PR #167](https://github.com/h0wller/zerno-app/pull/167), merged into `pizza` as `52083e2`.
- [x] **iOS install hint placement (implementation)** — [PR #221](https://github.com/h0wller/zerno-app/pull/221) moved `#iosHint` below the ticker in normal document flow, adds a 44×44 close target and regression coverage at 320×740 / 390×844. CI run #2908 passed 13/13 jobs. The original production overlap was observed in Chromium device emulation, not native iOS. Native iOS confirmation remains under [issue #231](https://github.com/h0wller/zerno-app/issues/231).
- [x] **Support icon, accessible name and overlay stacking (browser evidence)** — current markup provides the named `Поддержка` landmark and chat action; `core/views.js` updates the button name for open/closed states. `tests/mobile-support-entry.spec.js` checks the icon, toolbar target and that modal overlays cover the launcher in both brands at mobile and desktop widths; `tests/chat-support.spec.js` checks the announced action. Native gesture arbitration remains under [issue #231](https://github.com/h0wller/zerno-app/issues/231).
- [x] **Checkout recipient summary** — delivered by [PR #202](https://github.com/h0wller/zerno-app/pull/202), merged as `e4a77b7caac7a98b83b48fd863d7e434662f0612`. The checkout renders profile-derived name/phone in the semantic recipient summary; `cart.js` updates it through the existing `auth:user-changed` event. `tests/cart-checkout-clarity.spec.js` asserts the heading, summary and values. [PR #179](https://github.com/h0wller/zerno-app/pull/179) was closed unmerged; #202 implemented the fuller cart/checkout pass based on the same intent. The order API remains session-derived.
- [x] **Staff controls placement** — consolidated in [PR #185](https://github.com/h0wller/zerno-app/pull/185), merged as `06f11151d50133fb48632196d3f9e00b3b55f285`. It supersedes the unmerged [PR #182](https://github.com/h0wller/zerno-app/pull/182). The current `tests/staff-topbar-layout.spec.js` covers both brands, 320/390 mobile layout, desktop layout, boundary hit points and keyboard focus.
- [x] **iOS PWA staff header and controls (implementation)** — [PR #189](https://github.com/h0wller/zerno-app/pull/189), merged as `0c5980ea623ddfbf92b4e8f3a488d1bcaeff65c5`. It reserves consistent first-paint/deferred-CSS rows and scopes the staff safe-area/header behavior to iOS standalone. CI/browser regression evidence exists for both brands at 320×740 and 390×844. Native iOS confirmation remains under [issue #231](https://github.com/h0wller/zerno-app/issues/231).

### Still required for issue #164

- [x] Run the manual [Visual UX Baseline workflow](https://github.com/h0wller/zerno-app/actions/runs/46286440684) on `pizza` after merge #406.
- [x] Capture and inspect the hydrated coffee and delivery menu first viewport at 320×740, 390×844, 768×1024 and 1440×900; record the eight screenshot IDs and production scores above.
- [x] Record URL, manifest timestamp, harness SHA, last recorded deployed-app SHA, viewport, scale factor and isolated guest state.
- [x] Review and score the coffee and delivery product-preview states at 390×844 and 1440×900; all four captures are production guest-cold states from run #46286440684.
- [x] Review and score the delivery cart at 320×740, 390×844, 820×1024 and 1440×900; all four captures are production guest-cold states with one cart item and no customer fixture.
- [ ] Review the remaining distinct inventory (profile/loyalty, delivery checkout/order and staff screens) as separate states. COF-HOME and DEL-HOME are route aliases of the corresponding MENU rows, not independent screens. Fixture-driven profile, registration, checkout, admin and order screenshots from run #46286440684 are supporting evidence, not authenticated live-user baselines.
- [ ] Publish and prioritize the complete findings ledger; keep unreviewed screen/viewport score rows pending.
- [ ] Re-capture and visually inspect native iOS/Telegram states only on real clients; that platform acceptance is tracked independently in [issue #231](https://github.com/h0wller/zerno-app/issues/231).
