import { getDb } from "@/db/client";
import { partnerErrorResponse } from "@/lib/partner";
import { partnerRoute } from "@/lib/partner-api";
import { purchaseReservation } from "@/lib/reservations";

async function handler(
  _request: Request,
  context: { params: Promise<{ id: string }> },
  partner: { id: string },
) {
  const { id } = await context.params;

  try {
    const result = purchaseReservation(getDb(), id, { partnerId: partner.id });

    if (!result.ok) {
      switch (result.reason) {
        case "reservation_not_found":
          return partnerErrorResponse(
            404,
            "RESERVATION_NOT_FOUND",
            "Reservation not found.",
          );
        case "reservation_expired":
          return partnerErrorResponse(
            410,
            "RESERVATION_EXPIRED",
            "Reservation has expired.",
          );
      }
    }

    return Response.json({ code: result.code });
  } catch (error) {
    console.error("Failed to confirm a partner reservation:", error);
    return partnerErrorResponse(
      500,
      "INTERNAL_ERROR",
      "Unexpected server error.",
    );
  }
}

export const POST = partnerRoute(handler);
