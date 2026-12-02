import { getDb } from "@/db/client";
import { errorResponse } from "@/lib/api";
import { RATE_LIMITS, rateLimited } from "@/lib/rate-limit";
import { toFieldErrors, waitlistInputSchema } from "@/lib/validation";
import { joinWaitlist } from "@/lib/waitlist";

async function handler(
  request: Request,
  context: RouteContext<"/api/events/[id]/waitlist">,
) {
  const { id } = await context.params;
  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return errorResponse(
      400,
      "VALIDATION_ERROR",
      "Request body must be valid JSON.",
    );
  }

  const parsed = waitlistInputSchema.safeParse(body);

  if (!parsed.success) {
    return errorResponse(
      400,
      "VALIDATION_ERROR",
      "Invalid waiting list data.",
      toFieldErrors(parsed.error),
    );
  }

  try {
    const result = joinWaitlist(getDb(), id, parsed.data);

    if (!result.ok) {
      return result.reason === "event_not_found"
        ? errorResponse(404, "EVENT_NOT_FOUND", "Event not found.")
        : errorResponse(
            409,
            "EVENT_NOT_SOLD_OUT",
            "The event still has free seats; reserve one instead.",
          );
    }

    return Response.json(
      { waitlistId: result.waitlistId, position: result.position },
      { status: result.created ? 201 : 200 },
    );
  } catch (error) {
    console.error("Failed to join the waiting list:", error);
    return errorResponse(500, "INTERNAL_ERROR", "Unexpected server error.");
  }
}

export const POST = rateLimited(handler, RATE_LIMITS.waitlistJoin);
