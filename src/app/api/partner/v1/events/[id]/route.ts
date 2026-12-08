import { connection } from "next/server";
import { getDb } from "@/db/client";
import { getEventWithTakenSeats } from "@/lib/events";
import { partnerErrorResponse } from "@/lib/partner";
import { partnerRoute } from "@/lib/partner-api";

async function handler(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  await connection();

  const { id } = await context.params;

  try {
    const result = getEventWithTakenSeats(getDb(), id);

    if (!result) {
      return partnerErrorResponse(404, "EVENT_NOT_FOUND", "Event not found.");
    }

    return Response.json(result);
  } catch (error) {
    console.error("Failed to load an event for a partner:", error);
    return partnerErrorResponse(
      500,
      "INTERNAL_ERROR",
      "Unexpected server error.",
    );
  }
}

export const GET = partnerRoute(handler);
