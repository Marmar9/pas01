# Partner API, Webhooks and MCP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let partners sell tickets through a keyed REST API and an MCP server, and notify them about sold and expired reservations with signed webhooks.

**Architecture:** Partner reservations are ordinary reservations with a nullable `partnerId`. The existing reservation, hold, paid-transition and outbox-job code stays the single source of truth; partner events are written to a `partner_events` inbox and delivered by a `partner-webhook` outbox job per (event, endpoint). MCP tools call the same reservation logic as the REST API.

**Tech Stack:** Next.js 16 route handlers, Drizzle + better-sqlite3, `@universal-rate-limit/nextjs`, `mcp-handler` v2 + `@modelcontextprotocol/server` v2 + zod 4, `node:crypto` HMAC.

**Spec:** `AGENTS.md` (ETAP V section added by Task 8)

## Global Constraints

- Partner endpoints live under `/api/partner/v1` and require `Authorization: Bearer <key>`.
- Every partner key is limited to 60 requests per minute, shared between REST and MCP.
- A partner only sees reservations created with its own key; another partner's id is `404`.
- Partner errors use `{ error: { code, message } }`; public endpoints keep `{ error, code, details? }`.
- `confirm` sells without Stripe: `pointsUsed = 0`, `pointsEarned = 0`, code issued once.
- Webhook signature: `X-Signature = hex(HMAC-SHA256(secret, "X-Timestamp.body"))`.
- No external call inside a database transaction; events and deliveries use the outbox.
- Never log or return API keys or webhook secrets after registration.
- Everything from etap I–IV must keep working.

## Review Focus

- Partner key absent/invalid/malformed → `401`, never a 500.
- A partner reads or confirms another partner's reservation → `404`, never data leakage.
- Concurrent confirm/payment/expiry → exactly one code, one `ticket.purchased`, one `reservation.expired`.
- Webhook receiver returns 4xx/5xx or times out → retried, then dead-lettered; never blocks the paid transition.
- `reserve_seat` called twice with the same idempotency key → same reservation, same payment link.

---

### Task 1: Partner keys, auth and error shape

**Files:**
- Create: `src/lib/partner.ts`
- Test: `tests/partner.test.ts`

**Interfaces:**
- Produces:
  - `type Partner = { id: string; name: string }`
  - `parsePartnerKeys(raw: string | undefined): Partner[]`
  - `findPartnerByToken(token: string, raw?: string): Partner | null`
  - `bearerToken(request: Request): string | null`
  - `partnerErrorResponse(status: number, code: PartnerErrorCode, message: string): Response`
  - `PartnerErrorCode` union including `UNAUTHORIZED`, `VALIDATION_ERROR`, `EVENT_NOT_FOUND`, `RESERVATION_NOT_FOUND`, `RESERVATION_EXPIRED`, `SEAT_TAKEN`, `IDEMPOTENCY_KEY_REUSED`, `WEBHOOK_NOT_FOUND`, `PAYMENT_UNAVAILABLE`, `RATE_LIMITED`, `INTERNAL_ERROR`

- [ ] Write failing tests for parsing `PARTNER_API_KEYS=partner-a:key-a,partner-b:key-b`, token lookup, bearer extraction, and the `{ error: { code, message } }` body.
- [ ] Run `bun test tests/partner.test.ts`; expect failures.
- [ ] Implement `src/lib/partner.ts`; compare SHA-256 digests with `timingSafeEqual`; cache parsed keys by the raw env string.
- [ ] Run the test; expect pass.
- [ ] Commit `feat(partner): add partner keys and auth helpers`.

---

### Task 2: Schema, migration and partner event outbox

**Files:**
- Modify: `src/db/schema.ts`
- Create: `src/lib/partner-events.ts`
- Modify: `src/lib/jobs.ts` (add `partner-webhook` to `JOB_TASKS`)
- Modify: `src/lib/worker.ts`
- Modify: `src/lib/rate-limit.ts`
- Create migration via `bun run db:generate`
- Test: `tests/partner-events.test.ts`

**Interfaces:**
- Produces:
  - `reservations.partnerId: string | null`
  - `partnerWebhooks` table: `id, partnerId, url, secret, active, createdAt, updatedAt`
  - `partnerEvents` table: `id, partnerId, reservationId, type, payload, createdAt`
  - `type PartnerEventType = "ticket.purchased" | "reservation.expired"`
  - `enqueuePartnerEvent(tx, reservation, type, now?)` where `reservation` has `id, partnerId, eventId, seatId, amount, expiresAt, code`
  - `signPartnerWebhook(secret, timestamp, body): string`
  - `createPartnerWebhookHandler(db, fetchImpl?): JobHandler`
  - `partnerRateLimited(handler)` (60/min, key = SHA-256 of bearer token, shared store)

- [ ] Write failing tests: signature vector, delivery headers/body, 2xx ack, 5xx retry, 4xx `PermanentJobError`, inactive endpoint ack, rate-limit policy is 60/min.
- [ ] Run tests; expect failures.
- [ ] Add tables/column/task, generate and inspect `drizzle/0010_*.sql`.
- [ ] Implement event enqueue and delivery; register `partner-webhook` in the worker.
- [ ] Run tests and `bun run db:migrate`; expect pass.
- [ ] Commit `feat(partner): add partner webhook outbox and delivery job`.

---

### Task 3: Partner-scoped reservations and lifecycle events

**Files:**
- Modify: `src/lib/reservations.ts`
- Modify: `src/lib/holds.ts`
- Modify: `src/lib/payments.ts`
- Test: `tests/partner.test.ts`

**Interfaces:**
- Consumes: `enqueuePartnerEvent` from Task 2.
- Produces:
  - `CreateReservationInput.partnerId?: string`
  - `getReservationState(db, id, partnerId?)` returns `null` for another partner
  - `purchaseReservation(db, id, options?: { partnerId?: string })`
  - `ticket.purchased` enqueued once in the paid transaction (Stripe and confirm)
  - `reservation.expired` enqueued once when a held partner reservation expires

- [ ] Write failing tests: partner id persisted; scoping hides another partner; confirm issues a code with `pointsUsed = pointsEarned = 0` and enqueues the event + job; expiry enqueues the expired event; double confirm keeps one event.
- [ ] Run tests; expect failures.
- [ ] Implement the three hooks and partner scoping.
- [ ] Run tests; expect pass.
- [ ] Commit `feat(partner): scope reservations and emit partner lifecycle events`.

---

### Task 4: Partner REST endpoints and rate limiting

**Files:**
- Create: `src/app/api/partner/v1/events/route.ts`
- Create: `src/app/api/partner/v1/events/[id]/route.ts`
- Create: `src/app/api/partner/v1/reservations/route.ts`
- Create: `src/app/api/partner/v1/reservations/[id]/route.ts`
- Create: `src/app/api/partner/v1/reservations/[id]/confirm/route.ts`
- Create: `src/app/api/partner/v1/webhooks/route.ts`
- Create: `src/app/api/partner/v1/webhooks/[id]/route.ts`
- Modify: `src/lib/partner.ts` (webhook URL validation)
- Test: `tests/partner.test.ts`

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces: the six endpoints from the etap V contract.

- [ ] Write failing tests for URL validation (accept `https://webhook.site/...`, reject `localhost`, private IPs, non-http).
- [ ] Run tests; expect failures.
- [ ] Implement `validateWebhookUrl`, auth wrapper and all routes; optional `Idempotency-Key` is namespaced `partner:<partnerId>:<key>`.
- [ ] Run tests; expect pass.
- [ ] Commit `feat(partner): expose partner REST API`.

---

### Task 5: MCP server

**Files:**
- Create: `src/lib/partner-mcp.ts`
- Create: `src/app/api/mcp/route.ts`
- Test: `tests/partner-mcp.test.ts`

**Interfaces:**
- Produces:
  - `searchPartnerEvents(db, query?, limit?)`
  - `getPartnerSeats(db, eventId)`
  - `reservePartnerSeat(db, partnerId, input, gateway)` → `{ reservationId, expiresAt, paymentUrl }` or an error result
  - `getPartnerReservation(db, partnerId, id)`
  - `/api/mcp` with `search_events`, `get_seats`, `reserve_seat`, `get_reservation`

- [ ] Write failing tests for search, free seats, reservation + payment URL, replay by idempotency key, and partner scoping.
- [ ] Run tests; expect failures.
- [ ] Implement the tool logic, then mount `createMcpHandler` + `withMcpAuth` + the shared partner limiter.
- [ ] Run tests; expect pass.
- [ ] Commit `feat(mcp): expose partner booking tools`.

---

### Task 6: Documentation page and env/README

**Files:**
- Create: `src/app/docs/page.tsx`
- Modify: `src/components/site-footer.tsx` (link to `/docs`)
- Modify: `.env.example`
- Modify: `README.md`

- [ ] Add `PARTNER_API_KEYS` to `.env.example` with placeholder values.
- [ ] Build `/docs` with auth, endpoints, error shape, webhook events + signature example, MCP connector JSON.
- [ ] Add the footer link and README section.
- [ ] Run `bun run lint`; expect pass.
- [ ] Commit `docs: document partner API and MCP`.

---

### Task 7: Contract update in AGENTS.md

**Files:**
- Modify: `AGENTS.md`

- [ ] Add the ETAP V goal, `/api/partner/v1` contract, event/signature rules, MCP contract, key/rate-limit rules, env vars, job task, techstack additions and risks.
- [ ] Run `bun run lint`; expect pass.
- [ ] Commit `docs: add etap V partner API contract`.

---

### Task 8: Verification

- [ ] Run `bun run lint`.
- [ ] Run `bun test`.
- [ ] Run `bun run build`.
- [ ] Fix failures, then commit any follow-up fix.
