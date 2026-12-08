import { getDb } from "@/db/client";
import { partnerErrorResponse } from "@/lib/partner";
import {
  MAX_PARTNER_WEBHOOKS,
  partnerRoute,
  registerPartnerWebhook,
  validatePartnerWebhookUrl,
} from "@/lib/partner-api";

async function handler(
  request: Request,
  _context: unknown,
  partner: { id: string },
) {
  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return partnerErrorResponse(
      400,
      "VALIDATION_ERROR",
      "Request body must be valid JSON.",
    );
  }

  const rawUrl =
    typeof body === "object" && body !== null && "url" in body
      ? (body as { url?: unknown }).url
      : undefined;

  if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
    return partnerErrorResponse(
      400,
      "VALIDATION_ERROR",
      "A webhook url is required.",
      { url: "Provide an absolute http(s) URL." },
    );
  }

  const url = validatePartnerWebhookUrl(rawUrl);

  if (!url) {
    return partnerErrorResponse(
      400,
      "VALIDATION_ERROR",
      "Webhook URL must be a public http(s) endpoint.",
      { url: "Local, private and non-http addresses are not accepted." },
    );
  }

  try {
    const registered = registerPartnerWebhook(getDb(), partner.id, url);

    if (!registered) {
      return partnerErrorResponse(
        400,
        "VALIDATION_ERROR",
        `A partner may have at most ${MAX_PARTNER_WEBHOOKS} active webhook endpoints.`,
      );
    }

    return Response.json(registered, { status: 201 });
  } catch (error) {
    console.error("Failed to register a partner webhook:", error);
    return partnerErrorResponse(
      500,
      "INTERNAL_ERROR",
      "Unexpected server error.",
    );
  }
}

export const POST = partnerRoute(handler);
