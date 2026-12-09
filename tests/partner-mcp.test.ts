import { describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { jobs, reservations } from "@/db/schema";
import {
  createPartnerMcpHandler,
  getPartnerReservation,
  getPartnerSeats,
  reservePartnerSeat,
  searchPartnerEvents,
} from "@/lib/partner-mcp";
import { processStripeEvent } from "@/lib/payments";
import { startCheckout } from "@/lib/reservations";
import type { CheckoutGateway } from "@/lib/stripe";
import { createTestDb, duneEvent, seedTestEvents } from "./helpers";

function fakeGateway(url = "https://checkout.stripe.test/session-1") {
  const sessions: { id: string; amount: number; pointsUsed: number }[] = [];
  const gateway: CheckoutGateway = {
    async createCheckoutSession(input) {
      sessions.push({
        id: `cs_test_${sessions.length + 1}`,
        amount: input.amount,
        pointsUsed: input.pointsUsed,
      });

      return { id: `cs_test_${sessions.length}`, url };
    },
    async expireCheckoutSession() {},
  };

  return { gateway, sessions };
}

describe("partner reservations and loyalty", () => {
  const customer = {
    eventId: duneEvent.id,
    seatId: "C3",
    customerName: "Ada Lovelace",
    email: "ada@example.com",
  };

  test("refuses a points checkout for a partner reservation", async () => {
    const db = createTestDb();
    seedTestEvents(db);
    const hold = await reservePartnerSeat(db, "partner-a", customer, {
      gateway: null,
    });

    if (!hold.ok) {
      throw new Error("reservation was not created");
    }

    const { gateway, sessions } = fakeGateway();

    expect(
      await startCheckout(db, hold.reservationId, gateway, { points: 100 }),
    ).toEqual({ ok: false, reason: "points_not_allowed" });
    expect(sessions).toHaveLength(0);
  });

  test("earns points but sends no ticket email after a Stripe payment", async () => {
    const db = createTestDb();
    seedTestEvents(db);
    const { gateway } = fakeGateway();
    const hold = await reservePartnerSeat(db, "partner-a", customer, {
      gateway,
    });

    if (!hold.ok) {
      throw new Error("reservation was not created");
    }

    expect(
      processStripeEvent(db, {
        id: "evt_partner_paid",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_test_1",
            object: "checkout.session",
            payment_status: "paid",
            currency: "pln",
            amount_total: duneEvent.price,
            client_reference_id: hold.reservationId,
            metadata: { reservationId: hold.reservationId, pointsUsed: "0" },
            payment_intent: "pi_partner_1",
          },
        },
      }),
    ).toEqual({ ok: true });

    const tasks = db
      .select({ task: jobs.task })
      .from(jobs)
      .all()
      .map((job) => job.task);

    expect(tasks).toContain("credit-points");
    expect(tasks).not.toContain("send-ticket-email");
  });
});

describe("searchPartnerEvents", () => {
  test("lists events and filters by title, venue or description", () => {
    const db = createTestDb();
    seedTestEvents(db);

    expect(searchPartnerEvents(db).map((event) => event.id)).toEqual([
      "event-interstellar",
      "event-dune",
    ]);
    expect(searchPartnerEvents(db, "dune").map((event) => event.id)).toEqual([
      "event-dune",
    ]);
    expect(searchPartnerEvents(db, "hall 2").map((event) => event.id)).toEqual([
      "event-interstellar",
    ]);
    expect(searchPartnerEvents(db, "desert").map((event) => event.id)).toEqual([
      "event-dune",
    ]);
  });

  test("caps the number of returned events", () => {
    const db = createTestDb();
    seedTestEvents(db);

    expect(searchPartnerEvents(db, undefined, 1)).toHaveLength(1);
  });
});

describe("getPartnerSeats", () => {
  test("returns the seat map with free seats", () => {
    const db = createTestDb();
    seedTestEvents(db);

    const seats = getPartnerSeats(db, duneEvent.id);

    expect(seats?.event.price).toBe(3200);
    expect(seats?.takenSeats).toEqual([]);
    expect(seats?.soldOut).toBe(false);
    expect(seats?.freeSeats).toHaveLength(
      duneEvent.rows * duneEvent.seatsPerRow,
    );
    expect(seats?.freeSeats[0]).toBe("A1");
  });

  test("hides taken seats from the free list", async () => {
    const db = createTestDb();
    seedTestEvents(db);
    const { gateway } = fakeGateway();

    await reservePartnerSeat(
      db,
      "partner-a",
      {
        eventId: duneEvent.id,
        seatId: "A2",
        customerName: "Ada Lovelace",
        email: "ada@example.com",
      },
      { gateway, idempotencyKey: "seats-key-1" },
    );

    const seats = getPartnerSeats(db, duneEvent.id);

    expect(seats?.takenSeats).toEqual(["A2"]);
    expect(seats?.freeSeats).not.toContain("A2");
  });

  test("returns null for an unknown event", () => {
    const db = createTestDb();

    expect(getPartnerSeats(db, "missing")).toBeNull();
  });
});

describe("reservePartnerSeat", () => {
  test("creates a hold and returns a payment link", async () => {
    const db = createTestDb();
    seedTestEvents(db);
    const { gateway, sessions } = fakeGateway();

    const result = await reservePartnerSeat(
      db,
      "partner-a",
      {
        eventId: duneEvent.id,
        seatId: "B2",
        customerName: "Ada Lovelace",
        email: "ada@example.com",
      },
      { gateway, idempotencyKey: "reserve-key-1" },
    );

    expect(result.ok).toBe(true);

    if (!result.ok) {
      return;
    }

    expect(result.paymentUrl).toBe("https://checkout.stripe.test/session-1");
    expect(sessions).toEqual([
      { id: "cs_test_1", amount: 3200, pointsUsed: 0 },
    ]);

    const row = db
      .select()
      .from(reservations)
      .where(eq(reservations.id, result.reservationId))
      .get();

    expect(row?.partnerId).toBe("partner-a");
    expect(row?.amount).toBe(3200);
  });

  test("replays the same reservation for the same idempotency key", async () => {
    const db = createTestDb();
    seedTestEvents(db);
    const { gateway, sessions } = fakeGateway();
    const input = {
      eventId: duneEvent.id,
      seatId: "B3",
      customerName: "Ada Lovelace",
      email: "ada@example.com",
    };

    const first = await reservePartnerSeat(db, "partner-a", input, {
      gateway,
      idempotencyKey: "reserve-key-2",
    });
    const second = await reservePartnerSeat(db, "partner-a", input, {
      gateway,
      idempotencyKey: "reserve-key-2",
    });

    expect(first.ok && second.ok).toBe(true);

    if (!first.ok || !second.ok) {
      return;
    }

    expect(second.reservationId).toBe(first.reservationId);
    // The second call reuses the pending session instead of creating another.
    expect(sessions).toHaveLength(1);
  });

  test("reports a taken seat without creating a reservation", async () => {
    const db = createTestDb();
    seedTestEvents(db);
    const { gateway } = fakeGateway();
    const input = {
      eventId: duneEvent.id,
      seatId: "B4",
      customerName: "Ada Lovelace",
      email: "ada@example.com",
    };

    await reservePartnerSeat(db, "partner-a", input, {
      gateway,
      idempotencyKey: "reserve-key-3",
    });
    const taken = await reservePartnerSeat(db, "partner-b", input, {
      gateway,
      idempotencyKey: "reserve-key-4",
    });

    expect(taken).toEqual({ ok: false, reason: "seat_taken" });
  });

  test("keeps the hold when Stripe is unavailable", async () => {
    const db = createTestDb();
    seedTestEvents(db);

    const result = await reservePartnerSeat(
      db,
      "partner-a",
      {
        eventId: duneEvent.id,
        seatId: "B5",
        customerName: "Ada Lovelace",
        email: "ada@example.com",
      },
      { gateway: null, idempotencyKey: "reserve-key-5" },
    );

    expect(result.ok).toBe(true);

    if (!result.ok) {
      return;
    }

    expect(result.paymentUrl).toBeNull();
  });
});

describe("getPartnerReservation", () => {
  test("scopes a reservation to its partner", async () => {
    const db = createTestDb();
    seedTestEvents(db);
    const { gateway } = fakeGateway();

    const created = await reservePartnerSeat(
      db,
      "partner-a",
      {
        eventId: duneEvent.id,
        seatId: "C2",
        customerName: "Ada Lovelace",
        email: "ada@example.com",
      },
      { gateway, idempotencyKey: "reservation-key-1" },
    );

    if (!created.ok) {
      throw new Error("reservation was not created");
    }

    expect(
      getPartnerReservation(db, "partner-a", created.reservationId)?.status,
    ).toBe("held");
    expect(
      getPartnerReservation(db, "partner-b", created.reservationId),
    ).toBeNull();
  });
});

function sseJson(body: string): unknown {
  const data = body
    .split("\n")
    .filter((line) => line.startsWith("data: "))
    .map((line) => line.slice("data: ".length))
    .join("");

  return JSON.parse(data);
}

function mcpRequest(
  payload: Record<string, unknown>,
  token: string | null,
): Request {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };

  if (token) {
    headers.authorization = `Bearer ${token}`;
  }

  return new Request("http://localhost/api/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", ...payload }),
  });
}

describe("partner MCP handler", () => {
  test("rejects a request without a partner key", async () => {
    const db = createTestDb();
    const handler = createPartnerMcpHandler(db);

    const response = await handler(
      mcpRequest(
        {
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "test", version: "1.0.0" },
          },
        },
        null,
      ),
    );

    expect(response.status).toBe(401);
  });

  test("lists the partner tools and calls one", async () => {
    const previous = process.env.PARTNER_API_KEYS;
    process.env.PARTNER_API_KEYS = "partner-a:key-mcp";
    const db = createTestDb();
    seedTestEvents(db);
    const handler = createPartnerMcpHandler(db);

    try {
      const list = await handler(
        mcpRequest({ id: 2, method: "tools/list", params: {} }, "key-mcp"),
      );
      const listed = sseJson(await list.text()) as {
        result: { tools: { name: string }[] };
      };

      expect(listed.result.tools.map((tool) => tool.name)).toEqual([
        "search_events",
        "get_seats",
        "reserve_seat",
        "get_reservation",
      ]);

      const call = await handler(
        mcpRequest(
          {
            id: 3,
            method: "tools/call",
            params: { name: "search_events", arguments: { query: "dune" } },
          },
          "key-mcp",
        ),
      );
      const called = sseJson(await call.text()) as {
        result: { content: { text: string }[] };
      };
      const payload = JSON.parse(called.result.content[0]?.text ?? "{}");

      expect(payload.events).toHaveLength(1);
      expect(payload.events[0].id).toBe(duneEvent.id);

      // The MCP tool reuses the public email validation.
      const invalid = await handler(
        mcpRequest(
          {
            id: 4,
            method: "tools/call",
            params: {
              name: "reserve_seat",
              arguments: {
                eventId: duneEvent.id,
                seatId: "D2",
                customerName: "Ada Lovelace",
                email: "abc",
              },
            },
          },
          "key-mcp",
        ),
      );

      expect(await invalid.text()).toContain("email");
      expect(db.select().from(reservations).all()).toHaveLength(0);
    } finally {
      process.env.PARTNER_API_KEYS = previous;
    }
  });
});
