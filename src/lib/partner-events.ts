import { createHmac } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import {
  type PartnerEventPayload,
  type PartnerEventType,
  partnerEvents,
  partnerWebhooks,
} from "@/db/schema";
import { enqueueJob, type JobHandler, PermanentJobError } from "./jobs";

export type PartnerEventReservation = {
  id: string;
  partnerId: string | null;
  eventId: string;
  seatId: string;
  amount: number;
  expiresAt: Date;
  code: string | null;
};

export const PARTNER_WEBHOOK_TIMEOUT_MS = 10_000;

export function partnerWebhookJobId(
  eventId: string,
  webhookId: string,
): string {
  return `partner-webhook:${eventId}:${webhookId}`;
}

export function signPartnerWebhook(
  secret: string,
  timestamp: string,
  body: string,
): string {
  return createHmac("sha256", secret)
    .update(`${timestamp}.${body}`)
    .digest("hex");
}

/**
 * Records an event for every active endpoint of the reservation's partner and
 * enqueues one delivery job per endpoint. Must run in the same transaction as
 * the paid/expired transition so a crash cannot lose the notification.
 */
export function enqueuePartnerEvent(
  tx: Db,
  reservation: PartnerEventReservation,
  type: PartnerEventType,
  now = new Date(),
): string | null {
  if (!reservation.partnerId) {
    return null;
  }

  const endpoints = tx
    .select({ id: partnerWebhooks.id })
    .from(partnerWebhooks)
    .where(
      and(
        eq(partnerWebhooks.partnerId, reservation.partnerId),
        eq(partnerWebhooks.active, true),
      ),
    )
    .all();

  if (endpoints.length === 0) {
    return null;
  }

  const eventId = crypto.randomUUID();
  const payload: PartnerEventPayload = {
    id: eventId,
    type,
    createdAt: now.toISOString(),
    data: {
      reservationId: reservation.id,
      eventId: reservation.eventId,
      seatId: reservation.seatId,
      status: type === "ticket.purchased" ? "paid" : "expired",
      amount: reservation.amount,
      expiresAt: reservation.expiresAt.toISOString(),
      ...(type === "ticket.purchased" && reservation.code
        ? { code: reservation.code }
        : {}),
    },
  };

  tx.insert(partnerEvents)
    .values({
      id: eventId,
      partnerId: reservation.partnerId,
      reservationId: reservation.id,
      type,
      payload,
      createdAt: now,
    })
    .run();

  for (const endpoint of endpoints) {
    enqueueJob(
      tx,
      {
        id: partnerWebhookJobId(eventId, endpoint.id),
        task: "partner-webhook",
        input: { eventId, webhookId: endpoint.id },
      },
      now,
    );
  }

  return eventId;
}

function isTransientStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

export function createPartnerWebhookHandler(
  db: Db,
  fetchImpl: typeof fetch = fetch,
): JobHandler {
  return async (job) => {
    const eventId = job.input.eventId;
    const webhookId = job.input.webhookId;

    if (!eventId || !webhookId) {
      throw new PermanentJobError(
        "Partner webhook job is missing its event or endpoint id.",
      );
    }

    const event = db
      .select()
      .from(partnerEvents)
      .where(eq(partnerEvents.id, eventId))
      .get();

    if (!event) {
      throw new PermanentJobError(`Partner event ${eventId} no longer exists.`);
    }

    const webhook = db
      .select()
      .from(partnerWebhooks)
      .where(eq(partnerWebhooks.id, webhookId))
      .get();

    // The partner disabled this endpoint after the event was queued.
    if (!webhook || !webhook.active) {
      return;
    }

    const body = JSON.stringify(event.payload);
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signature = signPartnerWebhook(webhook.secret, timestamp, body);

    let response: Response;

    try {
      response = await fetchImpl(webhook.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": "technikino-partner-webhooks/1.0",
          "x-timestamp": timestamp,
          "x-signature": signature,
        },
        body,
        // A redirect could point at an internal address and bypass the
        // registration-time URL checks; treat any 3xx as a refusal.
        redirect: "manual",
        signal: AbortSignal.timeout(PARTNER_WEBHOOK_TIMEOUT_MS),
      });
    } catch (error) {
      throw new Error(
        `Partner webhook ${webhookId} could not be delivered: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    const status = response.status;

    // Release the socket: the body is never needed.
    await response.body?.cancel();

    if (response.ok) {
      return;
    }

    if (status >= 300 && status < 400) {
      throw new PermanentJobError(
        `Partner webhook ${webhookId} answered with a redirect (${status}); refusing to follow it.`,
      );
    }

    if (isTransientStatus(status)) {
      throw new Error(
        `Partner webhook ${webhookId} answered ${status}; retrying.`,
      );
    }

    throw new PermanentJobError(
      `Partner webhook ${webhookId} refused the event with ${status}.`,
    );
  };
}
