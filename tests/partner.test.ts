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
  createPartnerReservation,
  disablePartnerWebhook,
  MAX_PARTNER_WEBHOOKS,
  partnerRoute,
  registerPartnerWebhook,
  validatePartnerWebhookUrl,
} from "@/lib/partner-api";
import {
  createReservation,
  getReservationState,
  purchaseReservation,
} from "@/lib/reservations";
import { idempotencyKeySchema } from "@/lib/validation";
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

describe("partner webhook URL validation", () => {
  test("accepts public http and https endpoints", () => {
    expect(validatePartnerWebhookUrl("https://webhook.site/abc-123")).toBe(
      "https://webhook.site/abc-123",
    );
    expect(validatePartnerWebhookUrl("http://example.com/hooks/cinema")).toBe(
      "http://example.com/hooks/cinema",
    );
  });

  test("rejects loopback, private and link-local addresses", () => {
    for (const url of [
      "http://localhost:3000/hook",
      "http://app.localhost/hook",
      "http://127.0.0.1/hook",
      "http://10.0.0.5/hook",
      "http://172.16.4.2/hook",
      "http://192.168.1.10/hook",
      "http://169.254.169.254/latest/meta-data",
      "http://192.0.0.8/hook",
      "http://198.18.0.1/hook",
      "http://224.0.0.1/hook",
      "http://255.255.255.255/hook",
      "http://[::1]/hook",
      "http://intranet/hook",
      "http://intranet./hook",
      "http://localhost./hook",
      "http://foo.localhost./hook",
      "http://app.local./hook",
    ]) {
      expect(validatePartnerWebhookUrl(url)).toBeNull();
    }
  });

  test("rejects non-http schemes and credentials", () => {
    expect(validatePartnerWebhookUrl("ftp://example.com/hook")).toBeNull();
    expect(validatePartnerWebhookUrl("javascript:alert(1)")).toBeNull();
    expect(
      validatePartnerWebhookUrl("https://user:pass@example.com/hook"),
    ).toBeNull();
    expect(validatePartnerWebhookUrl("not a url")).toBeNull();
  });
});

describe("partner webhook registration", () => {
  test("returns a secret once and stores an active endpoint", () => {
    const db = partnerSetup();

    const registered = registerPartnerWebhook(
      db,
      "partner-a",
      "https://webhook.site/abc-123",
    );

    expect(registered.webhookId).toBeTruthy();
    expect(registered.secret.startsWith("whsec_")).toBe(true);

    const row = db
      .select()
      .from(partnerWebhooks)
      .where(eq(partnerWebhooks.id, registered.webhookId))
      .get();

    expect(row).toMatchObject({
      partnerId: "partner-a",
      url: "https://webhook.site/abc-123",
      secret: registered.secret,
      active: true,
    });
  });

  test("caps the number of active endpoints per partner", () => {
    const db = partnerSetup();

    // partnerSetup already registered one endpoint for partner-a.
    for (let index = 0; index < MAX_PARTNER_WEBHOOKS - 1; index += 1) {
      expect(
        registerPartnerWebhook(
          db,
          "partner-a",
          `https://webhook.site/endpoint-${index}`,
        ),
      ).not.toBeNull();
    }

    expect(
      registerPartnerWebhook(
        db,
        "partner-a",
        "https://webhook.site/one-too-many",
      ),
    ).toBeNull();
    // Another partner still has its own allowance.
    expect(
      registerPartnerWebhook(db, "partner-b", "https://webhook.site/b-1"),
    ).not.toBeNull();
  });

  test("disables only an endpoint owned by the partner", () => {
    const db = partnerSetup();
    const registered = registerPartnerWebhook(
      db,
      "partner-a",
      "https://webhook.site/abc-123",
    );

    expect(disablePartnerWebhook(db, "partner-b", registered.webhookId)).toBe(
      false,
    );
    expect(disablePartnerWebhook(db, "partner-a", registered.webhookId)).toBe(
      true,
    );

    const row = db
      .select()
      .from(partnerWebhooks)
      .where(eq(partnerWebhooks.id, registered.webhookId))
      .get();

    expect(row?.active).toBe(false);
  });
});

describe("partner reservation idempotency", () => {
  test("keeps the partner prefix out of the public key space", () => {
    expect(
      idempotencyKeySchema.safeParse("partner:partner-a:abc").success,
    ).toBe(false);
    expect(idempotencyKeySchema.safeParse("order-12345").success).toBe(true);
  });

  test("namespaces the client key per partner", () => {
    const db = partnerSetup();
    const input = {
      eventId: duneEvent.id,
      seatId: "B2",
      customerName: "Ada Lovelace",
      email: "ada@example.com",
    };

    const first = createPartnerReservation(
      db,
      "partner-a",
      input,
      "shared-key",
    );
    const other = createPartnerReservation(
      db,
      "partner-b",
      { ...input, seatId: "B4" },
      "shared-key",
    );

    expect(first.ok).toBe(true);
    expect(other.ok).toBe(true);

    if (!first.ok || !other.ok) {
      return;
    }

    expect(first.reservationId).not.toBe(other.reservationId);
  });

  test("replays the same reservation for the same key and payload", () => {
    const db = partnerSetup();
    const input = {
      eventId: duneEvent.id,
      seatId: "B3",
      customerName: "Ada Lovelace",
      email: "ada@example.com",
    };

    const first = createPartnerReservation(
      db,
      "partner-a",
      input,
      "repeat-key",
    );
    const second = createPartnerReservation(
      db,
      "partner-a",
      input,
      "repeat-key",
    );

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);

    if (!first.ok || !second.ok) {
      return;
    }

    expect(second.reservationId).toBe(first.reservationId);
    expect(second.replayed).toBe(true);
  });
});

describe("partnerRoute", () => {
  const keys = "partner-a:key-aaa";

  test("answers 401 without a bearer key", async () => {
    const handler = partnerRoute(() => Response.json({ ok: true }));

    const response = await handler(
      new Request("http://localhost/api/partner/v1/events"),
      undefined,
    );

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      error: {
        code: "UNAUTHORIZED",
        message: "Missing or invalid partner API key.",
      },
    });
  });

  test("answers 401 for an unknown key", async () => {
    const previous = process.env.PARTNER_API_KEYS;
    process.env.PARTNER_API_KEYS = keys;
    const handler = partnerRoute(() => Response.json({ ok: true }));

    try {
      const response = await handler(
        new Request("http://localhost/api/partner/v1/events", {
          headers: { authorization: "Bearer key-nope" },
        }),
        undefined,
      );

      expect(response.status).toBe(401);
    } finally {
      process.env.PARTNER_API_KEYS = previous;
    }
  });

  test("passes the resolved partner to the handler", async () => {
    const previous = process.env.PARTNER_API_KEYS;
    process.env.PARTNER_API_KEYS = keys;
    let seen: string | null = null;
    const handler = partnerRoute((_request, _context, partner) => {
      seen = partner.id;

      return Response.json({ ok: true });
    });

    try {
      const response = await handler(
        new Request("http://localhost/api/partner/v1/events", {
          headers: { authorization: "Bearer key-aaa" },
        }),
        undefined,
      );

      expect(response.status).toBe(200);
      expect(seen).toBe("partner-a");
    } finally {
      process.env.PARTNER_API_KEYS = previous;
    }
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
