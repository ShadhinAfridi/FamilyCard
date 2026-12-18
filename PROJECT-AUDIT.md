# FamilyCard Project Audit

Audit date: 2026-12-18

## Post-Remediation Status

The findings below are the original pre-remediation assessment. The following
status reflects the current implementation and local validation:

| # | Current status | Notes |
|---|----------------|-------|
| 1 | Fixed | Protected Worker and production Node APIs require authorization; room-scoped sessions/tokens isolate data. |
| 2 | Fixed in code; deployment configuration pending | Protected OCR access has a 5 MB request cap and a 60-per-hour IP/room limit. Configure room tokens and admin credentials in Cloudflare before production use. |
| 3 | Fixed | Browser clients no longer persist provider API keys; pairing exchanges short-lived codes for scoped sessions without credential-bearing links. |
| 4 | Fixed | Required house/card R2 document writes are checked and failures return HTTP 502. |
| 5 | Fixed for production edge APIs | Worker OCR requests are authenticated and rate/size limited; production Node protected APIs proxy to the Worker. |
| 6 | Fixed for production | Worker pairing codes are persisted in R2 and single-use; production Node pairing requests proxy to the Worker. Local development pairing state remains process-local. |
| 7 | Partially addressed | OCR malformed JSON returns HTTP 400; malformed JSON behavior across every other route has not been fully re-audited. |
| 8 | Partially mitigated | Production protected APIs use Worker/R2 storage and production Socket.IO is disabled. Local JSON and in-memory state remain development-only fallbacks. |
| 9 | Fixed | The root package exposes `npm test`. |
| 10 | Partially addressed | Deployment and architecture guidance was updated, but legacy Firebase references remain in some documentation. |

Production deployment and live sync have not been verified. This report does not
confirm that Cloudflare secrets or bindings are configured.

## Fix Status

The following hardening changes were implemented after the audit:

- Added fail-closed production protection for sensitive API prefixes in the Node
  server and Cloudflare Worker.
- Added explicit invalid-JSON handling for the Cloudflare OCR route.
- Changed the Cloudflare house synchronization route to return HTTP 502 when the
  required house/card R2 documents cannot be persisted.
- Removed companion-web and bookmarklet persistence of Gemini/DeepSeek API keys.
- Added collector/admin environment variables to the deployment example.
- Added `npm test` to the root package and rebuilt worker/bookmarklet artifacts.
- Worker pairing records are stored in R2 and single-use; production Node pairing
  requests proxy to the Worker. The in-memory Node pairing fallback is limited to
  local development.

## Scope

This review covered the Node.js server, Cloudflare Worker, web companion application,
bookmarklet, Manifest V3 extension, shared household automation, build scripts,
deployment configuration, and the existing regression suite.

Validation performed:

- Ran `node --test tests/audit_fixes.test.js`
- Result: **80 tests passed, 0 failed**
- Reviewed authentication, authorization, secret handling, room isolation,
  persistence, request validation, and public API behavior

## Historical Audit Findings (Pre-Remediation)

| # | Severity | File | Lines | Vulnerability | Confidence |
|---|----------|------|-------|---------------|------------|
| 1 | 🔴 CRITICAL | cloudflare/worker.js; server/server.js | 3331-3446; 3955-4257; 3038-3116; 3832-4371 | Public application, media, card, and room APIs allow unauthenticated reads, writes, and room clearing | 10/10 |
| 2 | 🔴 CRITICAL | cloudflare/worker.js; server/server.js | 2458-2479; 2594-2600 | Hosted Gemini/DeepSeek keys are usable without authentication when collector-token configuration is absent | 10/10 |
| 3 | 🔴 CRITICAL | public/app.js; bookmarklet/bookmarklet.js; server/server.js; cloudflare/worker.js | 656-657; 1968-1969; 4446-4467; 4675-4700 | API keys and collector tokens can be exposed through browser storage or pairing payloads | 9/10 |
| 4 | 🟠 HIGH | cloudflare/worker.js | 3905-3917; 3944 | House and card synchronization reports success when required R2 document writes fail | 9/10 |
| 5 | 🟠 HIGH | server/server.js; cloudflare/worker.js | 214-216; 2450-2452 | No authentication, authorization, or per-user OCR/rate limiting; large OCR requests can trigger provider cost or resource abuse | 9/10 |
| 6 | 🟠 HIGH | cloudflare/worker.js; server/server.js | 4675-4700; 4437-4478 | Pairing codes are stored in process/isolate memory and are not reliably shared across worker/server instances | 8/10 |
| 7 | 🟡 MEDIUM | cloudflare/worker.js | 2442-2449; 3236 | Malformed JSON request bodies can become HTTP 500 responses instead of HTTP 400 responses | 8/10 |
| 8 | 🟡 MEDIUM | server/server.js; server/data; render.yaml | 1628-1685; 4506-4511; render.yaml | Node JSON storage is local and may be lost during restarts or redeployment; realtime Socket.IO state is also process-local | 8/10 |
| 9 | 🟡 MEDIUM | package.json | 5-10 | No `npm test` script; build, test, and audit execution is not exposed through the package task runner | 9/10 |
| 10 | ⚪ LOW | README.md; docs/ARCHITECTURE.md; docs/DEPLOYMENT_AND_SETUP.md | Multiple locations | Documentation contains stale Firebase/Firestore and model-cost claims that do not match the current R2-based implementation | 8/10 |

## Historical Finding Details (Pre-Remediation)

### 1. Unauthorized application, card, media, and room access

**Severity: CRITICAL**

The Cloudflare application, card, house, and room routes expose data and mutation
operations without verifying an authenticated user or room membership. The Node
server repeats the same pattern for cards, applications, and rooms.

Evidence:

- Application reads and writes: [cloudflare/worker.js](/C:/Users/shadh/Desktop/FamilyCard/cloudflare/worker.js:3955)
- Application routes on Node: [server/server.js](/C:/Users/shadh/Desktop/FamilyCard/server/server.js:3832)
- Room message read/post/delete: [cloudflare/worker.js](/C:/Users/shadh/Desktop/FamilyCard/cloudflare/worker.js:3331)
- Room routes on Node: [server/server.js](/C:/Users/shadh/Desktop/FamilyCard/server/server.js:3038)

Impact:

- Anyone knowing an application ID or NID can retrieve stored data and media.
- A caller can claim/release applications, change statuses, link family IDs, or
  overwrite records.
- Anyone knowing a room code can read or clear room messages.
- The `nid` and `doc` application lookup paths can expose applications outside
  a caller's requested room context.

Recommended fix:

- Add identity-based authentication to every API route.
- Require authorization for the exact room/application being read or changed.
- Use opaque server-issued sessions or signed tokens instead of room codes as
  authorization credentials.
- Add authorization tests for cross-room reads and mutations.

### 2. Hosted AI keys are effectively public when tokens are not configured

**Severity: CRITICAL**

Both backends treat an absent collector-token configuration as unrestricted access.
When the deployment has no `FC_COLLECTOR_TOKENS`, server-hosted Gemini/DeepSeek
keys are accepted for OCR requests.

Evidence:

- Cloudflare key selection and collector-token check:
  [cloudflare/worker.js](/C:/Users/shadh/Desktop/FamilyCard/cloudflare/worker.js:2458)
- Node collector-token check:
  [server/server.js](/C:/Users/shadh/Desktop/FamilyCard/server/server.js:2594)
- Deployment environment example:
  [server/.env.example](/C:/Users/shadh/Desktop/FamilyCard/server/.env.example)

Impact:

- Unauthenticated users can consume paid API quota.
- Attackers can generate arbitrary provider spend.
- Disabling the key list by misconfiguration becomes an immediate security failure.

Recommended fix:

- Fail closed: hosted keys must require valid authentication.
- Start the server in a safe error state if hosted keys exist but authentication
  configuration is missing.
- Add Cloudflare and Render secrets for collector tokens and admin tokens.
- Never allow caller-supplied API keys to replace server authorization checks.

### 3. API credentials are stored or transported in browser-accessible state

**Severity: CRITICAL**

Gemini and DeepSeek keys are stored in `localStorage` or browser extension storage,
and pairing endpoints accept and return credential-bearing payloads.

Evidence:

- Companion key storage:
  [public/app.js](/C:/Users/shadh/Desktop/FamilyCard/public/app.js:656)
- Bookmarklet key storage:
  [bookmarklet/bookmarklet.js](/C:/Users/shadh/Desktop/FamilyCard/bookmarklet/bookmarklet.js:1968)
- Pairing payload:
  [server/server.js](/C:/Users/shadh/Desktop/FamilyCard/server/server.js:4446)
- Cloudflare pairing payload:
  [cloudflare/worker.js](/C:/Users/shadh/Desktop/FamilyCard/cloudflare/worker.js:4675)

Impact:

- Any malicious script executing in the same origin or a compromised browser profile
  can read or transmit the keys.
- Browser synchronization and browser backups may copy credentials.
- Pairing codes can carry sensitive credentials into another device or browser.

Recommended fix:

- Prefer server-managed keys and short-lived authenticated sessions.
- Remove API-key storage from web pages and bookmarklets.
- Keep private credentials out of pairing responses and URL fragments.
- If a key must remain user-controlled, document that it is for personal use and
  restrict backend access through it.

### 4. R2 writes can be lost while clients receive success

**Severity: HIGH**

The house synchronization route updates the compact R2 index successfully but
silently ignores failures to write full house/card documents.

Evidence:

- House and card writes are swallowed:
  [cloudflare/worker.js](/C:/Users/shadh/Desktop/FamilyCard/cloudflare/worker.js:3905)
- Route returns success:
  [cloudflare/worker.js](/C:/Users/shadh/Desktop/FamilyCard/cloudflare/worker.js:3944)

Impact:

- Clients can believe survey or card data is durable when it is only in an index.
- A later refresh can lose application details, media, GPS, or backup fields.
- Silent retries are not currently reported or queued by the API response.

Recommended fix:

- Await all required R2 writes.
- Return 502/partial-success with the exact failed document type.
- Preserve a local pending queue until server confirmation for every required object.

### 5. OCR endpoint has no abuse protection

**Severity: HIGH**

The server accepts 25 MB request bodies and exposes OCR endpoints without
authentication or request throttling. The implementation has no Express rate
limiter and no per-client cost limit.

Evidence:

- Broad CORS and large JSON limit:
  [server/server.js](/C:/Users/shadh/Desktop/FamilyCard/server/server.js:214)
- OCR route:
  [server/server.js](/C:/Users/shadh/Desktop/FamilyCard/server/server.js:2655)
- Cloudflare OCR route:
  [cloudflare/worker.js](/C:/Users/shadh/Desktop/FamilyCard/cloudflare/worker.js:2446)

Impact:

- A public endpoint can cause repeated expensive OCR calls.
- Large concurrent uploads can exhaust memory or worker limits.
- Provider quotas and Cloudflare/R2 cost can be consumed by bots.

Recommended fix:

- Require authentication.
- Add request and IP/identity-based rate limits.
- Add a maximum base64/decoded-size check independent of the HTTP body limit.
- Add quota accounting and concurrency limits per collector/account.

### 6. Pairing codes are not horizontally reliable

**Severity: HIGH**

Both pairing implementations store codes in process memory. A Cloudflare request
can be served by a different isolate or a server restart can clear the map.

Evidence:

- Cloudflare in-memory cache:
  [cloudflare/worker.js](/C:/Users/shadh/Desktop/FamilyCard/cloudflare/worker.js:4675)
- Node in-memory map:
  [server/server.js](/C:/Users/shadh/Desktop/FamilyCard/server/server.js:4437)

Impact:

- Pairing code creation can succeed while retrieval fails.
- Codes become invalid after an instance restart or isolate rotation.
- Failover behavior becomes nondeterministic.

Recommended fix:

- Store short-lived pairing records in R2 with CAS or another shared, TTL-capable
  store.
- Bound retrieval to one use and enforce expiry atomically.
- Do not include credentials in pairing records.

### 7. Malformed JSON may return HTTP 500

**Severity: MEDIUM**

Several edge route handlers call `request.json()` directly. JSON parsing errors
fall into generic error handlers and can be reported as HTTP 500.

Evidence:

- OCR JSON parse:
  [cloudflare/worker.js](/C:/Users/shadh/Desktop/FamilyCard/cloudflare/worker.js:2442)
- Generic edge route handling:
  [cloudflare/worker.js](/C:/Users/shadh/Desktop/FamilyCard/cloudflare/worker.js:3236)

Impact:

- Invalid client input is reported as a server failure.
- Monitoring and operators may misclassify user input as backend outages.
- API clients cannot consistently retry or surface validation errors.

Recommended fix:

- Catch JSON parsing separately and return 400 with `invalid_json`.
- Reject empty, oversized, or wrong-content-type requests clearly.

### 8. Node deployment persistence is not durable

**Severity: MEDIUM**

The Node server stores data in a local JSON file and keeps room presence and
message state in process memory. Render or container restarts can lose ephemeral
data depending on disk persistence.

Evidence:

- Local server store initialization:
  [server/server.js](/C:/Users/shadh/Desktop/FamilyCard/server/server.js:1628)
- Local fallback API:
  [server/server.js](/C:/Users/shadh/Desktop/FamilyCard/server/server.js:4506)
- Render deployment:
  [render.yaml](/C:/Users/shadh/Desktop/FamilyCard/render.yaml)

Impact:

- Cards, applications, and room state can disappear after restart.
- Multiple Node replicas will not share state.
- Socket.IO events and presence cannot be relied on across instances.

Recommended fix:

- Make R2/Postgres/Firestore the canonical durable store.
- Use shared Socket.IO adapters and shared presence stores.
- Document the Node service as LAN fallback only, not primary durable storage.

### 9. Test execution is not exposed by package scripts

**Severity: LOW**

The root package has build scripts but no `test` script, even though a large
audit regression suite exists.

Evidence:

- [package.json](/C:/Users/shadh/Desktop/FamilyCard/package.json)

Impact:

- CI and developers can miss the suite.
- Test invocation differs between environments.
- The suite is not consistently run after builds or deployments.

Recommended fix:

- Add `test: audit-fixes`: `node --test tests/audit_fixes.test.js`.
- Add a CI workflow that runs tests, syntax checks, and build parity.

### 10. Deployment documentation is stale

**Severity: LOW**

Several guides still describe Firestore/Firebase and older model domains while
the implementation has moved to R2 and Cloudflare Pages.

Evidence:

- [README.md](/C:/Users/shadh/Desktop/FamilyCard/README.md)
- [docs/ARCHITECTURE.md](/C:/Users/shadh/Desktop/FamilyCard/docs/ARCHITECTURE.md)
- [docs/DEPLOYMENT_AND_SETUP.md](/C:/Users/shadh/Desktop/FamilyCard/docs/DEPLOYMENT_AND_SETUP.md)

Impact:

- Operators can deploy unsupported variables or nonexistent services.
- Maintenance and security settings can be applied to the wrong infrastructure.
- Cost and model information can become inaccurate.

Recommended fix:

- Consolidate deployment truth around Cloudflare R2/Pages and the Node fallback.
- Remove Firebase/Firestore instructions where no longer used.
- Add a verified environment-variable checklist.

## Priority Fix Order

1. Add fail-closed authentication and room/application authorization.
2. Remove hosted-key use from unauthenticated routes.
3. Move credentials out of browser local storage and pairing payloads.
4. Fix R2 persistence acknowledgement.
5. Add OCR quotas/rate limits and request validation.
6. Move pairing codes to shared durable storage.
7. Make Node storage and Socket.IO horizontally persistent.
8. Add `npm test` and CI.
9. Update deployment documentation.

## Positive Findings

The project has substantial strengths:

- 80/80 regression tests pass after remediation.
- Build artifacts and source copies are checked for parity.
- OCR normalization and Bengali document rules are heavily tested.
- R2 CAS update helpers reduce concurrent-write conflict risk.
- The UI includes offline queues and retry mechanisms.
- Portal automation includes loop guards and post-submit cleanup tests.

*** End Patch
