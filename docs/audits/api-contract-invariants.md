# API contract guard — F-003 invariant matrix

Baseline: `pizza@2e49849eeff76190d89ed6c8b5da78dbef456eb0`  
Audit evidence: [F-003 report](https://github.com/h0wller/zerno-app/blob/audit/openapi-contract-2026-11-26/docs/audits/openapi-contract-audit-2026-11-26.md)

This matrix is deliberately **not a second route registry**. Route/method inventory is extracted from Express registrations at test time. The sentinels below pin audited contract invariants. The status table records what the current automated checks establish on the exact `pizza` baseline; a PASS does not imply complete OpenAPI equivalence.

| F-003 invariant | Current automated result on `pizza@2e49849` | Residual/manual check |
|---|---|---|
| C-01 `Customer.id` | **PASS** — server generates a prefixed string ID; OpenAPI type is `string` | Runtime response scalar type |
| C-02 `MenuItem.id` | **PASS** — server generates a prefixed string ID; OpenAPI type is `string` | Runtime response scalar type |
| C-03 consent | **PASS** — handler accepts only `1` or `true`; OpenAPI documents both variants | Full input coercion/validation behavior |
| C-04 SMS/Telegram registration | **PASS** — SMS branch and Telegram response variant are represented in the contract | Live SMS provider response |
| C-05 Telegram phone-link consent | **PASS** — runtime requires consent when `phone` is supplied and accepts only `true` or `1`; OpenAPI conditional `oneOf` and unit/integration tests pin the rule | Live Telegram bot confirmation/webhook delivery is not exercised by this contract test |
| C-06 staff activation code | **PASS** — runtime trims then validates 16–64 ASCII letters/digits/underscore/hyphen; OpenAPI pattern reflects trimming and tests cover 15/16/64/65 boundaries, invalid characters and whitespace | Live production role-code configuration and each role's successful activation are not exercised by this format test |
| C-08 QR pattern | **PASS** — generated `Z-` plus six uppercase hex characters matches the exact OpenAPI pattern | Full QR scan flow and DB response |
| C-10 order status | **PASS** — OpenAPI enum matches the accepted server status set | Verify exact map against every server transition |
| C-09 delay minutes | **PASS** — required integer `min` is constrained to 1–180 in both handler and OpenAPI | Runtime coercion for strings/fractions |
| C-11 promo info | **PASS** — HTTP 200 documents both error and success payload variants; stale 404 is absent | Every promo state (expired, exhausted, scope) |
| C-12 promo creation | **PASS** — OpenAPI documents the request body and fields consumed by the handler | Complete validation/error matrix |
| C-15 chat botlog | **PASS** — source upserts thread metadata; OpenAPI documents automatic first-write creation without stale 409; integration test verifies an authorized botlog can precede the guest's first message and that history remains ordered | Simultaneous concurrent botlog/send stress ordering is not claimed |
| C-14 push subscription | **PASS** — handler requires a string endpoint; OpenAPI marks it required | Full Web Push subscription validation |
| C-16 audited error responses | **PARTIAL** — selected reviewed operations declare their observed status codes; Redocly validates the OpenAPI document, not parity between runtime and response bodies | A route-by-route runtime error matrix is not yet automated; 400/401/403/404/409/413/429/503 behavior still needs systematic status-and-body comparison |
| C-17 role guards | **PASS (19 audited operations)** — `x-authorization` records the runtime guard and exact role set; staff chat also documents cashier→coffee, dispatch→delivery, admin→both brand scope. Unit test cross-checks route registrations and middleware role lists; API contract sentinel pins representative admin/staff/dispatch/chat cases | Other BearerAuth operations outside this 19-operation audit set are not claimed as individually role-matrix tested |

**Verification note (2026-11-28):** Current baseline is `pizza@2e49849eeff76190d89ed6c8b5da78dbef456eb0` (after PRs #388–#391). Post-merge CI #5442 ran against the equivalent PR head `109daaffcfe80812616f764478554d64737d9c6e`: [workflow run](https://github.com/h0wller/zerno-app/actions/runs/46186829460). The run reported 80 production routes, 80 OpenAPI operations and 12 F-003 sentinels with no contract-guard diagnostics; Redocly validated the OpenAPI document with zero errors and 108 non-blocking warnings. All 12 activated E2E groups passed. Auth registration baseline and Lighthouse were skipped by workflow conditions. This establishes the listed machine-checkable invariants only; it does not establish full runtime schema equivalence or replace the residual checks below.

## Automated checks

- AST-based extraction from `server.js` and every `server/routes/*.js`.
- Literal and simple constant route paths; Express `:param` normalized to OpenAPI `{param}`.
- Test-only `/__test/*` routes excluded.
- Dynamic/unresolved route paths are reported rather than silently omitted.
- Strict YAML parsing with duplicate mapping key rejection using the already-installed `yaml` package.
- Production route inventory parity (missing and extra operations).
- Duplicate server registrations and duplicate OpenAPI operations.
- Baseline sentinels above produce actionable diagnostics with file, method/path, expected and actual values.

## Explicit limitations

The guard does not infer all Express middleware semantics, runtime status codes, response payloads, nullable fields, external provider behavior or arbitrary JavaScript data flow. It does not prove complete OpenAPI schema equivalence. Those checks require targeted integration tests, contract-specific invariants and/or runtime verification.

When an implementation PR changes one of these invariants, update the corresponding sentinel and its regression fixture in that PR. Keep the sentinel focused on the proven invariant; do not use it as a substitute for broader request/response contract tests.

| NV-01 OpenAPI standards validation | **PASS** — Redocly CLI 2.84.0 with the minimal ruleset runs in CI; post-merge Code Quality validates the current OpenAPI document with zero structural errors | 108 non-blocking warnings remain, primarily missing operationId/tag descriptions, a placeholder server URL, and absent explicit security declarations on public operations |
| NV-02 Postman compatibility | **BLOCKED** — existing `Zerno App API` spec is stale (69 paths vs 72 in `pizza`, `Customer.id` is integer instead of string, Telegram phone-link consent is absent); no generated collection is linked | Updating the Postman workspace spec and generating a collection requires explicit user approval |
| NV-03 Telegram Update schema | **OPEN** — webhook request body remains a generic object with `additionalProperties: true`; the Telegram Update variants are not modeled as reusable schemas | Exact Update schema/versioning and provider payload compatibility need a separate contract decision |
| NV-04 runtime response validation | **OPEN** — representative contract smoke tests exist, but no general route-by-route response serialization/error-envelope matrix | Runtime response schema enforcement and uncaught-exception leakage still need dedicated tests |