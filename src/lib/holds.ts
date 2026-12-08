import { and, asc, eq, isNull, lte, ne } from "drizzle-orm";
import type { Db } from "@/db/client";
import {
  events,
  loyaltyOperations,
  payments,
  reservations,
  waitlistEntries,
} from "@/db/schema";
import { enqueueExpireSession } from "./checkout-compensation";
import { getWaitlistOfferTtlMs } from "./hold-ttl";
import { enqueueJob } from "./jobs";
import {
  enqueueRestorePoints,
  releasePaymentPoints,
  sessionIdFromSpendSourceId,
} from "./loyalty";
import { enqueuePartnerEvent } from "./partner-events";
import { buildSeatRows } from "./seats";
import { STRIPE_CURRENCY } from "./stripe";

// A checkout records its payment row a moment after the debit succeeds; give
// it time before treating the debit as orphaned.
export const ORPHAN_SPEND_GRACE_MS = 60_000;
const MAX_SWEEP_BATCH = 100;

export function waitlistOfferJobId(waitlistId: string): string {
  return `email:waitlist:${waitlistId}`;
}

/**
 * Expires a held reservation, gives back the points of its open attempt and
 * closes the waiting-list offer it belonged to. Returns the event id when the
 * hold was expired. It does not offer the freed seat; expireHold does.
 */
export function expireHoldWithoutPromotion(
  tx: Db,
  reservationId: string,
  now = new Date(),
): string | null {
  const expired = tx
    .update(reservations)
    .set({ status: "expired" })
    .where(
      and(eq(reservations.id, reservationId), eq(reservations.status, "held")),
    )
    .returning({
      id: reservations.id,
      eventId: reservations.eventId,
      partnerId: reservations.partnerId,
      seatId: reservations.seatId,
      amount: reservations.amount,
      expiresAt: reservations.expiresAt,
    })
    .get();

  if (!expired) {
    return null;
  }

  enqueuePartnerEvent(
    tx,
    { ...expired, code: null },
    "reservation.expired",
    now,
  );

  // An offer that was not paid in time is missed; the queue moves on.
  tx.update(waitlistEntries)
    .set({ status: "missed", updatedAt: now })
    .where(
      and(
        eq(waitlistEntries.reservationId, reservationId),
        eq(waitlistEntries.status, "offered"),
      ),
    )
    .run();

  // The open Stripe session may still be paid later; that late payment is
  // refunded, so its points are given back now.
  const openAttempt = tx
    .select()
    .from(payments)
    .where(
      and(
        eq(payments.reservationId, reservationId),
        eq(payments.status, "pending"),
      ),
    )
    .get();

  if (openAttempt) {
    releasePaymentPoints(tx, openAttempt, now);
  }

  return expired.eventId;
}

export function expireHold(tx: Db, reservationId: string, now = new Date()) {
  const eventId = expireHoldWithoutPromotion(tx, reservationId, now);

  if (!eventId) {
    return false;
  }

  // The freed seat goes to the queue in the same transaction, so a direct
  // reservation cannot take it first.
  promoteWaitlist(tx, eventId, now);

  return true;
}

// The ticket of a paid offer closes its waiting-list entry.
export function markWaitlistEntryDone(
  tx: Db,
  reservationId: string,
  now = new Date(),
): void {
  tx.update(waitlistEntries)
    .set({ status: "done", updatedAt: now })
    .where(
      and(
        eq(waitlistEntries.reservationId, reservationId),
        eq(waitlistEntries.status, "offered"),
      ),
    )
    .run();
}

/**
 * Gives every free seat of the event to the first waiting entries: each offer
 * is an ordinary hold for the entry's email, plus an outbox job that mails the
 * payment link. Holds that already lapsed are expired first (they free seats).
 * Must run inside a write transaction.
 */
export function promoteWaitlist(
  tx: Db,
  eventId: string,
  now = new Date(),
): number {
  const nextWaiting = () =>
    tx
      .select()
      .from(waitlistEntries)
      .where(
        and(
          eq(waitlistEntries.eventId, eventId),
          eq(waitlistEntries.status, "waiting"),
        ),
      )
      .orderBy(asc(waitlistEntries.seq))
      .get();

  if (!nextWaiting()) {
    return 0;
  }

  const event = tx.select().from(events).where(eq(events.id, eventId)).get();

  if (!event) {
    return 0;
  }

  const lapsed = tx
    .select({ id: reservations.id })
    .from(reservations)
    .where(
      and(
        eq(reservations.eventId, eventId),
        eq(reservations.status, "held"),
        lte(reservations.expiresAt, now),
      ),
    )
    .all();

  for (const { id } of lapsed) {
    expireHoldWithoutPromotion(tx, id, now);
  }

  const occupied = new Set(
    tx
      .select({ seatId: reservations.seatId })
      .from(reservations)
      .where(
        and(
          eq(reservations.eventId, eventId),
          ne(reservations.status, "expired"),
        ),
      )
      .all()
      .map((reservation) => reservation.seatId),
  );
  const freeSeats = buildSeatRows(event.rows, event.seatsPerRow)
    .flat()
    .filter((seatId) => !occupied.has(seatId));
  const offerExpiresAt = new Date(now.getTime() + getWaitlistOfferTtlMs());
  let offered = 0;

  for (const seatId of freeSeats) {
    const entry = nextWaiting();

    if (!entry) {
      break;
    }

    const reservation = tx
      .insert(reservations)
      .values({
        id: crypto.randomUUID(),
        eventId,
        seatId,
        customerName: entry.customerName,
        email: entry.email,
        code: null,
        amount: event.price,
        status: "held",
        expiresAt: offerExpiresAt,
        purchasedAt: null,
      })
      .returning({ id: reservations.id })
      .get();
    const claimed = tx
      .update(waitlistEntries)
      .set({
        status: "offered",
        reservationId: reservation.id,
        offerExpiresAt,
        updatedAt: now,
      })
      .where(
        and(
          eq(waitlistEntries.id, entry.id),
          eq(waitlistEntries.status, "waiting"),
        ),
      )
      .returning({ id: waitlistEntries.id })
      .get();

    if (!claimed) {
      throw new Error("Waiting list entry was claimed concurrently.");
    }

    enqueueJob(
      tx,
      {
        id: waitlistOfferJobId(entry.id),
        task: "send-waitlist-offer",
        input: { waitlistId: entry.id },
      },
      now,
    );
    offered += 1;
  }

  return offered;
}

/**
 * A crash between the Voucherify debit and the payment insert leaves a spend
 * with no payment row. Record the attempt as failed (so the next checkout gets
 * a new idempotency key), expire its Stripe session and restore its points;
 * its URL was never handed out.
 */
export function reconcileOrphanSpends(
  tx: Db,
  options: { reservationId?: string; now?: Date } = {},
): number {
  const now = options.now ?? new Date();
  const orphans = tx
    .select({ operation: loyaltyOperations, reservation: reservations })
    .from(loyaltyOperations)
    .innerJoin(
      reservations,
      eq(reservations.id, loyaltyOperations.reservationId),
    )
    .leftJoin(payments, eq(payments.id, loyaltyOperations.paymentId))
    .where(
      and(
        eq(loyaltyOperations.type, "spend"),
        ne(loyaltyOperations.status, "failed"),
        isNull(payments.id),
        lte(
          loyaltyOperations.updatedAt,
          new Date(now.getTime() - ORPHAN_SPEND_GRACE_MS),
        ),
        options.reservationId
          ? eq(loyaltyOperations.reservationId, options.reservationId)
          : undefined,
      ),
    )
    .limit(MAX_SWEEP_BATCH)
    .all();

  for (const { operation, reservation } of orphans) {
    if (!operation.paymentId) {
      continue;
    }

    const sessionId = sessionIdFromSpendSourceId(operation.id);

    tx.insert(payments)
      .values({
        id: operation.paymentId,
        reservationId: reservation.id,
        stripeCheckoutSessionId: sessionId,
        stripePaymentIntentId: null,
        checkoutUrl: null,
        amount: reservation.amount - operation.points,
        pointsUsed: operation.points,
        currency: STRIPE_CURRENCY,
        status: "failed",
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .run();
    enqueueExpireSession(tx, sessionId, now);
    enqueueRestorePoints(tx, operation.paymentId, now);
  }

  return orphans.length;
}

// Lazy expiry on read/create is only the fast path; the worker also expires
// holds nobody reads so their points are restored.
export function sweepExpiredHolds(db: Db, now = new Date()): number {
  return db.transaction(
    (tx) => {
      const stale = tx
        .select({ id: reservations.id })
        .from(reservations)
        .where(
          and(
            eq(reservations.status, "held"),
            lte(reservations.expiresAt, now),
          ),
        )
        .limit(MAX_SWEEP_BATCH)
        .all();

      for (const { id } of stale) {
        expireHold(tx, id, now);
      }

      // Seats may be free without a hold to expire (e.g. a queue that formed
      // after the seat was released), so every queue is checked.
      const queued = tx
        .selectDistinct({ eventId: waitlistEntries.eventId })
        .from(waitlistEntries)
        .where(eq(waitlistEntries.status, "waiting"))
        .all();

      for (const { eventId } of queued) {
        promoteWaitlist(tx, eventId, now);
      }

      return stale.length + reconcileOrphanSpends(tx, { now });
    },
    { behavior: "immediate" },
  );
}
