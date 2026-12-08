import { describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import {
  jobs,
  partnerEvents,
  partnerWebhooks,
  reservations,
} from "@/db/schema";
import {
  bearerToken,
  findPartnerByToken,
  parsePartnerKeys,
  partnerErrorResponse,
} from "@/lib/partner";
import {
  createReservation,
  getReservationState,
  purchaseReservation,
} from "@/lib/reservations";
import { createTestDb, duneEvent, seedTestEvents } from "./helpers";

const KEYS = "partner-a:key-aaa,partner-b:key-bbb";

describe("partner keys", () => {
  test("parses labeled test keys", () => {
    expect(parsePartnerKeys(KEYS)).toEqual([
      { key: "key-aaa", partner: { id: "partner-a", name: "partner-a" } },
      { key: "key-bbb", partner: { id: "partner-b", name: "partner-b" } },
    ]);
  });

  test("ignores malformed entries and empty values", () => {
    expect(
      parsePartnerKeys(" , broken, partner-c:key-c , :nope, partner-d:"),
    ).toEqual([
      { key: "key-c", partner: { id: "partner-c", name: "partner-c" } },
    ]);
  });

  test("returns no partners when the variable is unset", () => {
    expect(parsePartnerKeys(undefined)).toEqual([]);
    expect(parsePartnerKeys("")).toEqual([]);
  });

  test("finds the partner that owns the token", () => {
    expect(findPartnerByToken("key-bbb", KEYS)).toEqual({
      id: "partner-b",
      name: "partner-b",
    });
  });

  test("rejects unknown and empty tokens", () => {
    expect(findPartnerByToken("key-ccc", KEYS)).toBeNull();
    expect(findPartnerByToken("", KEYS)).toBeNull();
  });
});

describe("bearerToken", () => {
  test("reads a bearer token case-insensitively", () => {
    const request = new Request("http://localhost/api/partner/v1/events", {
      headers: { authorization: "bEaReR key-aaa" },
    });

    expect(bearerToken(request)).toBe("key-aaa");
  });

  test("returns null without an Authorization header", () => {
    expect(bearerToken(new Request("http://localhost/"))).toBeNull();
  });

  test("returns null for a non-bearer scheme or an empty token", () => {
    const basic = new Request("http://localhost/", {
      headers: { authorization: "Basic abc" },
    });
    const empty = new Request("http://localhost/", {
      headers: { authorization: "Bearer   " },
    });

    expect(bearerToken(basic)).toBeNull();
    expect(bearerToken(empty)).toBeNull();
  });
});

describe("partnerErrorResponse", () => {
  test("uses the nested partner error shape", async () => {
    const response = partnerErrorResponse(
      404,
      "RESERVATION_NOT_FOUND",
      "Reservation not found.",
    );

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: {
        code: "RESERVATION_NOT_FOUND",
        message: "Reservation not found.",
      },
    });
  });
});

let keyCounter = 0;

function partnerSetup() {
  const db = createTestDb();
  seedTestEvents(db);
  db.insert(partnerWebhooks)
    .values({
      id: "wh-a",
      partnerId: "partner-a",
      url: "https://partner.test/hooks",
      secret: "whsec_a",
      active: true,
    })
    .run();

  return db;
}

function partnerReservation(
  db: ReturnType<typeof createTestDb>,
  partnerId = "partner-a",
  seatId = "A2",
) {
  keyCounter += 1;

  return createReservation(db, {
    eventId: duneEvent.id,
    seatId,
    customerName: "Ada Lovelace",
    email: "ada@example.com",
    partnerId,
    idempotencyKey: `partner-key-${keyCounter}`,
  });
}

describe("partner reservations", () => {
  test("stores the partner that created the hold", () => {
    const db = partnerSetup();
    const created = partnerReservation(db);

    expect(created.ok).toBe(true);

    if (!created.ok) {
      return;
    }

    const row = db
      .select()
      .from(reservations)
      .where(eq(reservations.id, created.reservationId))
      .get();

    expect(row?.partnerId).toBe("partner-a");
  });

  test("hides another partner's reservation from reads", () => {
    const db = partnerSetup();
    const created = partnerReservation(db);

    if (!created.ok) {
      throw new Error("reservation was not created");
    }

    expect(
      getReservationState(db, created.reservationId, "partner-a")?.status,
    ).toBe("held");
    expect(
      getReservationState(db, created.reservationId, "partner-b"),
    ).toBeNull();
  });

  test("confirms a sale without points or a Stripe payment", () => {
    const db = partnerSetup();
    const created = partnerReservation(db);

    if (!created.ok) {
      throw new Error("reservation was not created");
    }

    const confirmed = purchaseReservation(db, created.reservationId, {
      partnerId: "partner-a",
    });

    expect(confirmed).toEqual({ ok: true, code: expect.any(String) });

    if (!confirmed.ok) {
      return;
    }

    const row = db
      .select()
      .from(reservations)
      .where(eq(reservations.id, created.reservationId))
      .get();

    expect(row?.status).toBe("paid");
    expect(row?.code).toBe(confirmed.code);
    expect(row?.pointsUsed).toBe(0);
    expect(row?.pointsEarned).toBe(0);

    const events = db.select().from(partnerEvents).all();
    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe("ticket.purchased");
    expect(events[0]?.payload.data).toMatchObject({
      reservationId: created.reservationId,
      status: "paid",
      code: confirmed.code,
    });

    expect(
      db.select().from(jobs).where(eq(jobs.task, "partner-webhook")).all(),
    ).toHaveLength(1);
  });

  test("refuses to confirm another partner's reservation", () => {
    const db = partnerSetup();
    const created = partnerReservation(db);

    if (!created.ok) {
      throw new Error("reservation was not created");
    }

    expect(
      purchaseReservation(db, created.reservationId, {
        partnerId: "partner-b",
      }),
    ).toEqual({ ok: false, reason: "reservation_not_found" });
  });

  test("confirms idempotently without a second event", () => {
    const db = partnerSetup();
    const created = partnerReservation(db);

    if (!created.ok) {
      throw new Error("reservation was not created");
    }

    const first = purchaseReservation(db, created.reservationId, {
      partnerId: "partner-a",
    });
    const second = purchaseReservation(db, created.reservationId, {
      partnerId: "partner-a",
    });

    expect(first).toEqual(second);
    expect(db.select().from(partnerEvents).all()).toHaveLength(1);
  });

  test("emits reservation.expired once when a partner hold lapses", () => {
    const db = partnerSetup();
    const created = partnerReservation(db);

    if (!created.ok) {
      throw new Error("reservation was not created");
    }

    db.update(reservations)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(reservations.id, created.reservationId))
      .run();

    expect(
      getReservationState(db, created.reservationId, "partner-a")?.status,
    ).toBe("expired");
    expect(
      getReservationState(db, created.reservationId, "partner-a")?.status,
    ).toBe("expired");

    const events = db.select().from(partnerEvents).all();
    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe("reservation.expired");
    expect(events[0]?.payload.data.status).toBe("expired");
  });
});
