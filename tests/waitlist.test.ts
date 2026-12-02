import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import type { WebhookEventPayload } from "resend";
import type { Db } from "@/db/client";
import { events, type JobRow, jobs, reservations } from "@/db/schema";
import { getEventWithTakenSeats } from "@/lib/events";
import { sweepExpiredHolds } from "@/lib/holds";
import { PermanentJobError } from "@/lib/jobs";
import { processResendEvent } from "@/lib/resend-webhook";
import { createReservation, purchaseReservation } from "@/lib/reservations";
import { getWaitlistState, joinWaitlist, leaveWaitlist } from "@/lib/waitlist";
import {
  createWaitlistOfferEmailHandler,
  WAITLIST_TAG,
} from "@/lib/waitlist-email";
import { createTestDb, duneEvent } from "./helpers";

const tinyEvent = { ...duneEvent, id: "event-tiny", rows: 1, seatsPerRow: 2 };

let db: Db;

function hold(seatId: string) {
  const result = createReservation(db, {
    eventId: tinyEvent.id,
    seatId,
    customerName: "Holder",
    email: `${seatId.toLowerCase()}@example.com`,
    idempotencyKey: `key-${seatId}-holder`,
  });

  if (!result.ok) {
    throw new Error(`Could not hold ${seatId}: ${result.reason}`);
  }

  return result.reservationId;
}

function lapse(reservationId: string) {
  db.update(reservations)
    .set({ expiresAt: new Date(Date.now() - 1000) })
    .where(eq(reservations.id, reservationId))
    .run();
  sweepExpiredHolds(db);
}

function join(email: string) {
  const result = joinWaitlist(db, tinyEvent.id, {
    email,
    customerName: email,
  });

  if (!result.ok) {
    throw new Error(`Could not join: ${result.reason}`);
  }

  return result;
}

function state(waitlistId: string) {
  return getWaitlistState(db, waitlistId);
}

function soldOutQueue() {
  const heldA1 = hold("A1");
  hold("A2");

  return {
    heldA1,
    first: join("one@x.pl"),
    second: join("two@x.pl"),
  };
}

describe("waiting list", () => {
  beforeEach(() => {
    db = createTestDb();
    db.insert(events).values(tinyEvent).run();
  });

  test("refuses to join while seats are free and reports soldOut", () => {
    hold("A1");

    expect(
      joinWaitlist(db, tinyEvent.id, { email: "a@x.pl", customerName: "A" }),
    ).toEqual({ ok: false, reason: "not_sold_out" });
    expect(
      joinWaitlist(db, "missing", { email: "a@x.pl", customerName: "A" }),
    ).toEqual({ ok: false, reason: "event_not_found" });
    expect(getEventWithTakenSeats(db, tinyEvent.id)?.soldOut).toBe(false);

    hold("A2");

    expect(getEventWithTakenSeats(db, tinyEvent.id)?.soldOut).toBe(true);
  });

  test("queues customers in order and joining twice is idempotent", () => {
    const { first, second } = soldOutQueue();
    const again = join("one@x.pl");

    expect(again).toMatchObject({
      waitlistId: first.waitlistId,
      created: false,
    });
    expect([first.position, second.position]).toEqual([1, 2]);
    expect(state(second.waitlistId)).toEqual({
      status: "waiting",
      position: 2,
    });
  });

  test("offers a freed seat to the first customer only, with a mail job", () => {
    const { heldA1, first, second } = soldOutQueue();

    lapse(heldA1);

    const offer = state(first.waitlistId);
    expect(offer?.status).toBe("offered");
    expect(offer?.reservationId).not.toBe(heldA1);
    expect(state(second.waitlistId)).toEqual({
      status: "waiting",
      position: 1,
    });
    expect(
      db
        .select()
        .from(jobs)
        .where(eq(jobs.task, "send-waitlist-offer"))
        .all()
        .map((job) => job.id),
    ).toEqual([`email:waitlist:${first.waitlistId}`]);
  });

  test("passes the seat on when the offer is not paid in time", () => {
    const { heldA1, first, second } = soldOutQueue();

    lapse(heldA1);
    lapse(state(first.waitlistId)?.reservationId ?? "");

    expect(state(first.waitlistId)?.status).toBe("missed");
    expect(state(second.waitlistId)?.status).toBe("offered");
  });

  test("a direct reservation cannot take a seat reserved for the queue", () => {
    const { heldA1, first } = soldOutQueue();

    db.update(reservations)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(reservations.id, heldA1))
      .run();

    const stolen = createReservation(db, {
      eventId: tinyEvent.id,
      seatId: "A1",
      customerName: "Sneaky",
      email: "sneaky@x.pl",
      idempotencyKey: "key-sneaky-1",
    });

    expect(stolen).toEqual({ ok: false, reason: "seat_taken" });
    expect(state(first.waitlistId)?.status).toBe("offered");
  });

  test("leaving an offered seat releases it to the next customer", () => {
    const { heldA1, first, second } = soldOutQueue();

    lapse(heldA1);

    expect(leaveWaitlist(db, first.waitlistId)).toEqual({
      ok: true,
      status: "left",
    });
    expect(state(second.waitlistId)?.status).toBe("offered");
    expect(leaveWaitlist(db, first.waitlistId)).toEqual({
      ok: true,
      status: "left",
    });
    expect(leaveWaitlist(db, "unknown")).toEqual({
      ok: false,
      reason: "not_found",
    });
  });

  test("paying the offered seat finishes the entry", () => {
    const { heldA1, first } = soldOutQueue();

    lapse(heldA1);

    expect(
      purchaseReservation(db, state(first.waitlistId)?.reservationId ?? "").ok,
    ).toBe(true);
    expect(state(first.waitlistId)?.status).toBe("done");
    expect(leaveWaitlist(db, first.waitlistId)).toEqual({
      ok: false,
      reason: "already_done",
    });
  });

  test("a bounced offer email passes the seat on, once", () => {
    const { heldA1, first, second } = soldOutQueue();

    lapse(heldA1);

    const bounce = {
      type: "email.bounced",
      created_at: new Date().toISOString(),
      data: { tags: { [WAITLIST_TAG]: first.waitlistId } },
    } as unknown as WebhookEventPayload;

    expect(processResendEvent(db, "msg_1", bounce)).toEqual({
      duplicate: false,
      ignored: false,
    });
    expect(processResendEvent(db, "msg_1", bounce)).toEqual({
      duplicate: true,
      ignored: false,
    });
    expect(state(first.waitlistId)?.status).toBe("missed");
    expect(state(second.waitlistId)?.status).toBe("offered");
  });

  test("a permanently refused offer email passes the seat on", async () => {
    const { heldA1, first, second } = soldOutQueue();

    lapse(heldA1);

    const handler = createWaitlistOfferEmailHandler(db, () => ({
      send: async () => {
        throw new PermanentJobError("recipient refused");
      },
    }));

    await expect(
      handler({ input: { waitlistId: first.waitlistId } } as unknown as JobRow),
    ).rejects.toBeInstanceOf(PermanentJobError);
    expect(state(first.waitlistId)?.status).toBe("missed");
    expect(state(second.waitlistId)?.status).toBe("offered");
  });
});
