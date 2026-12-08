import { connection } from "next/server";
import { getDb } from "@/db/client";
import { partnerErrorResponse } from "@/lib/partner";
import { partnerRoute } from "@/lib/partner-api";
import { getReservationState } from "@/lib/reservations";

async function handler(
  _request: Request,
  context: { params: Promise<{ id: string }> },
  partner: { id: string },
) {
  await connection();

  const { id } = await context.params;

  try {
    const state = getReservationState(getDb(), id, partner.id);

    if (!state) {
      return partnerErrorResponse(
        404,
        "RESERVATION_NOT_FOUND",
        "Reservation not found.",
      );
    }

    return Response.json({
      status: state.status,
      amount: state.amount,
      expiresAt: state.expiresAt,
      ...(state.code ? { code: state.code } : {}),
      pointsUsed: state.pointsUsed,
      ...(state.status === "paid"
        ? { pointsEarned: state.pointsEarned ?? 0 }
        : {}),
    });
  } catch (error) {
    console.error("Failed to load a partner reservation:", error);
    return partnerErrorResponse(
      500,
      "INTERNAL_ERROR",
      "Unexpected server error.",
    );
  }
}

export const GET = partnerRoute(handler);
