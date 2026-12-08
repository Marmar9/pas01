import { getDb } from "@/db/client";
import { partnerErrorResponse } from "@/lib/partner";
import { disablePartnerWebhook, partnerRoute } from "@/lib/partner-api";

async function handler(
  _request: Request,
  context: { params: Promise<{ id: string }> },
  partner: { id: string },
) {
  const { id } = await context.params;

  try {
    const found = disablePartnerWebhook(getDb(), partner.id, id);

    if (!found) {
      return partnerErrorResponse(
        404,
        "WEBHOOK_NOT_FOUND",
        "Webhook not found.",
      );
    }

    return Response.json({ status: "disabled" });
  } catch (error) {
    console.error("Failed to disable a partner webhook:", error);
    return partnerErrorResponse(
      500,
      "INTERNAL_ERROR",
      "Unexpected server error.",
    );
  }
}

export const DELETE = partnerRoute(handler);
