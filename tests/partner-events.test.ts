import { describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import {
  type JobRow,
  jobs,
  partnerEvents,
  partnerWebhooks,
  reservations,
} from "@/db/schema";
import { PermanentJobError } from "@/lib/jobs";
import {
  createPartnerWebhookHandler,
  enqueuePartnerEvent,
  signPartnerWebhook,
} from "@/lib/partner-events";
import { PARTNER_RATE_LIMIT, partnerRateKey } from "@/lib/rate-limit";
import { createTestDb, duneEvent, seedTestEvents } from "./helpers";

const SECRET = "whsec_test";

function webhookJob(eventId: string, webhookId: string): JobRow {
  return {
    id: `job-${eventId}-${webhookId}`,
    task: "partner-webhook",
    input: { eventId, webhookId },
    visibleAt: new Date(),
    totalTried: 0,
    completedAt: null,
    hasError: false,
    lastError: null,
    createdAt: new Date(),
  };
}

function setup() {
  const db = createTestDb();
  seedTestEvents(db);
  db.insert(partnerWebhooks)
    .values({
      id: "wh-1",
      partnerId: "partner-a",
      url: "https://partner.test/hooks/cinema",
      secret: SECRET,
      active: true,
    })
    .run();
  db.insert(partnerWebhooks)
    .values({
      id: "wh-other",
      partnerId: "partner-b",
      url: "https://other.test/hooks/cinema",
      secret: "whsec_other",
      active: true,
    })
    .run();
  db.insert(reservations)
    .values({
      id: "reservation-1",
      eventId: duneEvent.id,
      seatId: "A2",
      customerName: "Ada Lovelace",
      email: "ada@example.com",
      partnerId: "partner-a",
      amount: 3200,
      status: "held",
      expiresAt: new Date(Date.now() + 60_000),
    })
    .run();

  return db;
}

describe("partner webhook signature", () => {
  test("signs X-Timestamp.body as hex HMAC-SHA256", () => {
    expect(signPartnerWebhook(SECRET, "1700000000", '{"hello":"world"}')).toBe(
      "f592bbf3951cfc94e560eecfb5d9dd4da6b0fff2e626235f8ab4b54860925d0b",
    );
  });
});

describe("enqueuePartnerEvent", () => {
  test("stores one event and one job per active endpoint of the partner", () => {
    const db = setup();
    const now = new Date("2026-12-08T10:00:00.000Z");
    const expiresAt = new Date("2026-12-08T10:15:00.000Z");

    const eventId = enqueuePartnerEvent(
      db,
      {
        id: "reservation-1",
        partnerId: "partner-a",
        eventId: duneEvent.id,
        seatId: "A2",
        amount: 3200,
        expiresAt,
        code: "ABC12345",
      },
      "ticket.purchased",
      now,
    );

    expect(eventId).toBeTruthy();

    const events = db.select().from(partnerEvents).all();
    expect(events).toHaveLength(1);
    expect(events[0]?.id).toBe(eventId);
    expect(events[0]?.partnerId).toBe("partner-a");
    expect(events[0]?.type).toBe("ticket.purchased");
    expect(events[0]?.payload).toMatchObject({
      id: eventId,
      type: "ticket.purchased",
      createdAt: now.toISOString(),
      data: {
        reservationId: "reservation-1",
        eventId: duneEvent.id,
        seatId: "A2",
        status: "paid",
        amount: 3200,
        expiresAt: expiresAt.toISOString(),
        code: "ABC12345",
      },
    });

    const queued = db
      .select()
      .from(jobs)
      .where(eq(jobs.task, "partner-webhook"))
      .all();
    expect(queued).toHaveLength(1);
    expect(queued[0]?.id).toBe(`partner-webhook:${eventId}:wh-1`);
    expect(queued[0]?.input).toEqual({ eventId, webhookId: "wh-1" });
  });

  test("does nothing for a public reservation or a partner without endpoints", () => {
    const db = setup();

    expect(
      enqueuePartnerEvent(
        db,
        {
          id: "public",
          partnerId: null,
          eventId: duneEvent.id,
          seatId: "A2",
          amount: 3200,
          expiresAt: new Date(),
          code: "ABC12345",
        },
        "ticket.purchased",
      ),
    ).toBeNull();

    expect(
      enqueuePartnerEvent(
        db,
        {
          id: "partner-c",
          partnerId: "partner-c",
          eventId: duneEvent.id,
          seatId: "A3",
          amount: 3200,
          expiresAt: new Date(),
          code: "ABC12345",
        },
        "ticket.purchased",
      ),
    ).toBeNull();

    expect(db.select().from(partnerEvents).all()).toHaveLength(0);
    expect(db.select().from(jobs).all()).toHaveLength(0);
  });
});

describe("partner webhook delivery", () => {
  test("posts the stored event with timestamp and signature", async () => {
    const db = setup();
    const eventId = enqueuePartnerEvent(
      db,
      {
        id: "reservation-1",
        partnerId: "partner-a",
        eventId: duneEvent.id,
        seatId: "A2",
        amount: 3200,
        expiresAt: new Date("2026-12-08T10:15:00.000Z"),
        code: "ABC12345",
      },
      "ticket.purchased",
    );
    const calls: { url: string; init: RequestInit }[] = [];
    const handler = createPartnerWebhookHandler(db, (async (url, init) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response("ok", { status: 200 });
    }) as typeof fetch);

    await handler(webhookJob(eventId as string, "wh-1"));

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://partner.test/hooks/cinema");
    const headers = new Headers(calls[0]?.init.headers);
    const body = String(calls[0]?.init.body);
    const timestamp = headers.get("x-timestamp");
    expect(timestamp).toBeTruthy();
    expect(headers.get("x-signature")).toBe(
      signPartnerWebhook(SECRET, timestamp as string, body),
    );
    expect(JSON.parse(body)).toMatchObject({
      id: eventId,
      type: "ticket.purchased",
    });
  });

  test("throws on a 5xx response so the job retries", async () => {
    const db = setup();
    const eventId = enqueuePartnerEvent(
      db,
      {
        id: "reservation-1",
        partnerId: "partner-a",
        eventId: duneEvent.id,
        seatId: "A2",
        amount: 3200,
        expiresAt: new Date(),
        code: "ABC12345",
      },
      "ticket.purchased",
    );
    const handler = createPartnerWebhookHandler(
      db,
      (async () => new Response("boom", { status: 503 })) as typeof fetch,
    );

    await expect(
      handler(webhookJob(eventId as string, "wh-1")),
    ).rejects.toThrow();
  });

  test("dead-letters a permanent 4xx refusal", async () => {
    const db = setup();
    const eventId = enqueuePartnerEvent(
      db,
      {
        id: "reservation-1",
        partnerId: "partner-a",
        eventId: duneEvent.id,
        seatId: "A2",
        amount: 3200,
        expiresAt: new Date(),
        code: "ABC12345",
      },
      "ticket.purchased",
    );
    const handler = createPartnerWebhookHandler(
      db,
      (async () => new Response("gone", { status: 410 })) as typeof fetch,
    );

    await expect(
      handler(webhookJob(eventId as string, "wh-1")),
    ).rejects.toBeInstanceOf(PermanentJobError);
  });

  test("refuses to follow a redirect to another host", async () => {
    const db = setup();
    const eventId = enqueuePartnerEvent(
      db,
      {
        id: "reservation-1",
        partnerId: "partner-a",
        eventId: duneEvent.id,
        seatId: "A2",
        amount: 3200,
        expiresAt: new Date(),
        code: "ABC12345",
      },
      "ticket.purchased",
    );
    let redirect: RequestRedirect | undefined;
    const handler = createPartnerWebhookHandler(db, (async (_url, init) => {
      redirect = init?.redirect;

      return new Response(null, {
        status: 307,
        headers: { location: "http://127.0.0.1:8080/internal" },
      });
    }) as typeof fetch);

    await expect(
      handler(webhookJob(eventId as string, "wh-1")),
    ).rejects.toBeInstanceOf(PermanentJobError);
    expect(redirect).toBe("manual");
  });

  test("acks without a request when the endpoint was disabled", async () => {
    const db = setup();
    const eventId = enqueuePartnerEvent(
      db,
      {
        id: "reservation-1",
        partnerId: "partner-a",
        eventId: duneEvent.id,
        seatId: "A2",
        amount: 3200,
        expiresAt: new Date(),
        code: "ABC12345",
      },
      "ticket.purchased",
    );
    db.update(partnerWebhooks)
      .set({ active: false })
      .where(eq(partnerWebhooks.id, "wh-1"))
      .run();
    let called = false;
    const handler = createPartnerWebhookHandler(db, (async () => {
      called = true;
      return new Response("ok");
    }) as typeof fetch);

    await handler(webhookJob(eventId as string, "wh-1"));

    expect(called).toBe(false);
  });
});

describe("partner rate limit", () => {
  test("is 60 requests per minute per key", () => {
    expect(PARTNER_RATE_LIMIT.limit).toBe(60);
    expect(PARTNER_RATE_LIMIT.algorithm).toEqual({
      type: "sliding-window",
      windowMs: 60_000,
    });
  });

  test("keys separate partners and put unknown tokens on the client ip", () => {
    const previous = process.env.PARTNER_API_KEYS;
    process.env.PARTNER_API_KEYS = "partner-a:key-a,partner-b:key-b";

    try {
      const first = new Request("http://localhost/api/partner/v1/events", {
        headers: {
          authorization: "Bearer key-a",
          "x-forwarded-for": "1.2.3.4",
        },
      });
      const second = new Request("http://localhost/api/partner/v1/events", {
        headers: {
          authorization: "Bearer key-b",
          "x-forwarded-for": "1.2.3.4",
        },
      });
      const anonymous = new Request("http://localhost/api/partner/v1/events", {
        headers: { "x-forwarded-for": "1.2.3.4" },
      });
      const guess = new Request("http://localhost/api/partner/v1/events", {
        headers: {
          authorization: "Bearer wrong-key",
          "x-forwarded-for": "1.2.3.4",
        },
      });
      const otherIp = new Request("http://localhost/api/partner/v1/events", {
        headers: {
          authorization: "Bearer wrong-key",
          "x-forwarded-for": "5.6.7.8",
        },
      });

      expect(partnerRateKey(first)).not.toBe(partnerRateKey(second));
      expect(partnerRateKey(first)).not.toBe(partnerRateKey(anonymous));
      // Rotating unknown tokens must not create fresh buckets.
      expect(partnerRateKey(guess)).toBe(partnerRateKey(anonymous));
      expect(partnerRateKey(otherIp)).not.toBe(partnerRateKey(guess));
    } finally {
      process.env.PARTNER_API_KEYS = previous;
    }
  });
});
