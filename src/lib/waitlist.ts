import { and, count, eq, inArray, lte, max } from "drizzle-orm";
import type { Db } from "@/db/client";
import {
  type WaitlistEntryRow,
  type WaitlistStatus,
  waitlistEntries,
} from "@/db/schema";
import { getEvent, isSoldOut, listTakenSeats } from "./events";
import { expireHold, promoteWaitlist } from "./holds";

export type WaitlistState = {
  status: WaitlistStatus;
  position: number | null;
  reservationId?: string;
  offerExpiresAt?: string;
};

export type JoinWaitlistInput = {
  email: string;
  customerName: string;
};

export type JoinWaitlistResult =
  | { ok: true; waitlistId: string; position: number; created: boolean }
  | { ok: false; reason: "event_not_found" | "not_sold_out" };

export type LeaveWaitlistResult =
  | { ok: true; status: WaitlistStatus }
  | { ok: false; reason: "not_found" | "already_done" };

const ACTIVE_STATUSES: WaitlistStatus[] = ["waiting", "offered"];
const STATUSES_WITH_RESERVATION: WaitlistStatus[] = [
  "offered",
  "done",
  "missed",
];

function positionOf(tx: Db, entry: WaitlistEntryRow): number | null {
  if (entry.status !== "waiting") {
    return null;
  }

  const ahead = tx
    .select({ value: count() })
    .from(waitlistEntries)
    .where(
      and(
        eq(waitlistEntries.eventId, entry.eventId),
        eq(waitlistEntries.status, "waiting"),
        lte(waitlistEntries.seq, entry.seq),
      ),
    )
    .get();

  return ahead?.value ?? 1;
}

function toState(tx: Db, entry: WaitlistEntryRow): WaitlistState {
  const exposeReservation =
    entry.reservationId !== null &&
    STATUSES_WITH_RESERVATION.includes(entry.status);

  return {
    status: entry.status,
    position: positionOf(tx, entry),
    ...(exposeReservation && entry.reservationId
      ? { reservationId: entry.reservationId }
      : {}),
    ...(exposeReservation && entry.offerExpiresAt
      ? { offerExpiresAt: entry.offerExpiresAt.toISOString() }
      : {}),
  };
}

function findEntry(tx: Db, waitlistId: string) {
  return tx
    .select()
    .from(waitlistEntries)
    .where(eq(waitlistEntries.id, waitlistId))
    .get();
}

export function joinWaitlist(
  db: Db,
  eventId: string,
  input: JoinWaitlistInput,
): JoinWaitlistResult {
  return db.transaction(
    (tx) => {
      const event = getEvent(tx, eventId);

      if (!event) {
        return { ok: false, reason: "event_not_found" };
      }

      const existing = tx
        .select()
        .from(waitlistEntries)
        .where(
          and(
            eq(waitlistEntries.eventId, eventId),
            eq(waitlistEntries.email, input.email),
            inArray(waitlistEntries.status, ACTIVE_STATUSES),
          ),
        )
        .get();

      if (existing) {
        return {
          ok: true,
          waitlistId: existing.id,
          position: positionOf(tx, existing) ?? 1,
          created: false,
        };
      }

      if (!isSoldOut(event, listTakenSeats(tx, eventId))) {
        return { ok: false, reason: "not_sold_out" };
      }

      const last = tx
        .select({ value: max(waitlistEntries.seq) })
        .from(waitlistEntries)
        .where(eq(waitlistEntries.eventId, eventId))
        .get();
      const entry = tx
        .insert(waitlistEntries)
        .values({
          id: crypto.randomUUID(),
          eventId,
          email: input.email,
          customerName: input.customerName,
          seq: (last?.value ?? 0) + 1,
        })
        .returning()
        .get();

      return {
        ok: true,
        waitlistId: entry.id,
        position: positionOf(tx, entry) ?? 1,
        created: true,
      };
    },
    { behavior: "immediate" },
  );
}

export function getWaitlistState(
  db: Db,
  waitlistId: string,
  now = new Date(),
): WaitlistState | null {
  return db.transaction(
    (tx) => {
      const entry = findEntry(tx, waitlistId);

      if (!entry) {
        return null;
      }

      if (
        entry.status === "offered" &&
        entry.reservationId &&
        entry.offerExpiresAt &&
        entry.offerExpiresAt.getTime() <= now.getTime()
      ) {
        expireHold(tx, entry.reservationId, now);
      } else if (entry.status === "waiting") {
        promoteWaitlist(tx, entry.eventId, now);
      }

      return toState(tx, findEntry(tx, waitlistId) ?? entry);
    },
    { behavior: "immediate" },
  );
}

export function leaveWaitlist(
  db: Db,
  waitlistId: string,
  now = new Date(),
): LeaveWaitlistResult {
  return db.transaction(
    (tx) => {
      const entry = findEntry(tx, waitlistId);

      if (!entry) {
        return { ok: false, reason: "not_found" };
      }

      if (entry.status === "done") {
        return { ok: false, reason: "already_done" };
      }

      if (!ACTIVE_STATUSES.includes(entry.status)) {
        return { ok: true, status: entry.status };
      }

      tx.update(waitlistEntries)
        .set({ status: "left", updatedAt: now })
        .where(eq(waitlistEntries.id, waitlistId))
        .run();

      if (entry.status === "offered" && entry.reservationId) {
        expireHold(tx, entry.reservationId, now);
      }

      return { ok: true, status: "left" };
    },
    { behavior: "immediate" },
  );
}

export function releaseWaitlistOffer(
  tx: Db,
  waitlistId: string,
  now = new Date(),
): boolean {
  const entry = findEntry(tx, waitlistId);

  if (entry?.status !== "offered" || !entry.reservationId) {
    return false;
  }

  tx.update(waitlistEntries)
    .set({ status: "missed", updatedAt: now })
    .where(
      and(
        eq(waitlistEntries.id, waitlistId),
        eq(waitlistEntries.status, "offered"),
      ),
    )
    .run();
  expireHold(tx, entry.reservationId, now);

  return true;
}
