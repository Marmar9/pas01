import type { WebhookEventPayload } from "resend";
import { getDb } from "@/db/client";
import { errorResponse } from "@/lib/api";
import { RATE_LIMITS, rateLimited } from "@/lib/rate-limit";
import {
  isResendWebhookConfigured,
  processResendEvent,
  verifyResendWebhook,
} from "@/lib/resend-webhook";

async function handler(request: Request) {
  if (!isResendWebhookConfigured()) {
    return errorResponse(
      503,
      "EMAIL_UNAVAILABLE",
      "Resend webhooks are not configured.",
    );
  }

  const eventId = request.headers.get("svix-id");

  if (!eventId) {
    return errorResponse(400, "INVALID_SIGNATURE", "Missing svix-id header.");
  }

  const payload = await request.text();
  let event: WebhookEventPayload;

  try {
    event = verifyResendWebhook(payload, request.headers);
  } catch (error) {
    console.error("Rejected Resend webhook with an invalid signature:", error);
    return errorResponse(
      400,
      "INVALID_SIGNATURE",
      "Resend webhook signature is invalid.",
    );
  }

  try {
    const result = processResendEvent(getDb(), eventId, event);

    return Response.json({
      received: true,
      ...(result.duplicate ? { duplicate: true } : {}),
      ...(result.ignored ? { ignored: true } : {}),
    });
  } catch (error) {
    console.error("Failed to process Resend webhook:", error);
    return errorResponse(500, "INTERNAL_ERROR", "Unexpected server error.");
  }
}

export const POST = rateLimited(handler, RATE_LIMITS.webhook);
