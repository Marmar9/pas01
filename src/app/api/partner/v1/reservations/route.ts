import { getDb } from "@/db/client";
import { partnerErrorResponse } from "@/lib/partner";
import { createPartnerReservation, partnerRoute } from "@/lib/partner-api";
import {
  idempotencyKeySchema,
  reservationInputSchema,
  toFieldErrors,
} from "@/lib/validation";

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

  const parsed = reservationInputSchema.safeParse(body);

  if (!parsed.success) {
    return partnerErrorResponse(
      400,
      "VALIDATION_ERROR",
      "Invalid reservation data.",
      toFieldErrors(parsed.error),
    );
  }

  // The key is optional for partners: without one every call is a new
  // reservation. With one, a retry replays the original answer.
  const rawIdempotencyKey = request.headers.get("idempotency-key");
  let idempotencyKey: string | undefined;

  if (rawIdempotencyKey) {
    const parsedKey = idempotencyKeySchema.safeParse(rawIdempotencyKey);

    if (!parsedKey.success) {
      return partnerErrorResponse(
        400,
        "VALIDATION_ERROR",
        "Invalid Idempotency-Key header.",
        {
          "Idempotency-Key":
            parsedKey.error.issues[0]?.message ?? "Idempotency key is invalid.",
        },
      );
    }

    idempotencyKey = parsedKey.data;
  }

  try {
    const result = createPartnerReservation(
      getDb(),
      partner.id,
      parsed.data,
      idempotencyKey,
    );

    if (!result.ok) {
      switch (result.reason) {
        case "event_not_found":
          return partnerErrorResponse(
            404,
            "EVENT_NOT_FOUND",
            "Event not found.",
          );
        case "invalid_seat":
          return partnerErrorResponse(
            400,
            "VALIDATION_ERROR",
            "Seat does not exist for this event.",
            { seatId: "Seat is outside this event's seating layout." },
          );
        case "seat_taken":
          return partnerErrorResponse(
            409,
            "SEAT_TAKEN",
            "Seat is already reserved for this event.",
          );
        case "idempotency_key_reused":
          return partnerErrorResponse(
            409,
            "IDEMPOTENCY_KEY_REUSED",
            "Idempotency-Key was already used with a different payload.",
          );
      }
    }

    return Response.json(
      {
        reservationId: result.reservationId,
        amount: result.amount,
        expiresAt: result.expiresAt,
      },
      {
        status: 201,
        headers: result.replayed
          ? { "Idempotency-Replayed": "true" }
          : undefined,
      },
    );
  } catch (error) {
    console.error("Failed to create a partner reservation:", error);
    return partnerErrorResponse(
      500,
      "INTERNAL_ERROR",
      "Unexpected server error.",
    );
  }
}

export const POST = partnerRoute(handler);
