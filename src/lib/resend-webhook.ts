import { eq, lt } from "drizzle-orm";
import { Resend, type WebhookEventPayload } from "resend";
import type { Db } from "@/db/client";
import { resendEvents } from "@/db/schema";
import { releaseWaitlistOffer } from "./waitlist";
import { WAITLIST_TAG } from "./waitlist-email";

const INBOX_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export type ResendEventResult = { duplicate: boolean; ignored: boolean };

function getResendWebhookConfig(): {
  apiKey: string;
  webhookSecret: string;
} | null {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const webhookSecret = process.env.RESEND_WEBHOOK_SECRET?.trim();

  return apiKey && webhookSecret ? { apiKey, webhookSecret } : null;
}

export function isResendWebhookConfigured(): boolean {
  return getResendWebhookConfig() !== null;
}

export function verifyResendWebhook(
  payload: string,
  headers: Headers,
): WebhookEventPayload {
  const config = getResendWebhookConfig();

  if (!config) {
    throw new Error("Resend webhooks are not configured.");
  }

  return new Resend(config.apiKey).webhooks.verify({
    payload,
    headers: {
      id: headers.get("svix-id") ?? "",
      timestamp: headers.get("svix-timestamp") ?? "",
      signature: headers.get("svix-signature") ?? "",
    },
    webhookSecret: config.webhookSecret,
  });
}

export function processResendEvent(
  db: Db,
  eventId: string,
  event: WebhookEventPayload,
  now = new Date(),
): ResendEventResult {
  return db.transaction(
    (tx) => {
      tx.delete(resendEvents)
        .where(
          lt(
            resendEvents.processedAt,
            new Date(now.getTime() - INBOX_RETENTION_MS),
          ),
        )
        .run();

      const seen = tx
        .select({ id: resendEvents.id })
        .from(resendEvents)
        .where(eq(resendEvents.id, eventId))
        .get();

      if (seen) {
        return { duplicate: true, ignored: false };
      }

      const waitlistId =
        event.type === "email.bounced"
          ? event.data.tags?.[WAITLIST_TAG]
          : undefined;
      const released = waitlistId
        ? releaseWaitlistOffer(tx, waitlistId, now)
        : false;

      tx.insert(resendEvents)
        .values({
          id: eventId,
          type: event.type,
          outcome: released ? "processed" : "ignored",
          processedAt: now,
        })
        .run();

      return { duplicate: false, ignored: !released };
    },
    { behavior: "immediate" },
  );
}
