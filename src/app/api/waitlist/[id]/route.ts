import { connection } from "next/server";
import { getDb } from "@/db/client";
import { errorResponse } from "@/lib/api";
import { RATE_LIMITS, rateLimited } from "@/lib/rate-limit";
import { getWaitlistState, leaveWaitlist } from "@/lib/waitlist";

async function getHandler(
  _request: Request,
  context: RouteContext<"/api/waitlist/[id]">,
) {
  await connection();

  const { id } = await context.params;

  try {
    const state = getWaitlistState(getDb(), id);

    if (!state) {
      return errorResponse(
        404,
        "WAITLIST_NOT_FOUND",
        "Waiting list entry not found.",
      );
    }

    return Response.json(state);
  } catch (error) {
    console.error("Failed to load the waiting list entry:", error);
    return errorResponse(500, "INTERNAL_ERROR", "Unexpected server error.");
  }
}

async function deleteHandler(
  _request: Request,
  context: RouteContext<"/api/waitlist/[id]">,
) {
  const { id } = await context.params;

  try {
    const result = leaveWaitlist(getDb(), id);

    if (!result.ok) {
      return result.reason === "not_found"
        ? errorResponse(
            404,
            "WAITLIST_NOT_FOUND",
            "Waiting list entry not found.",
          )
        : errorResponse(
            409,
            "WAITLIST_ALREADY_DONE",
            "The ticket was already bought; the entry cannot be left.",
          );
    }

    return Response.json({ status: result.status });
  } catch (error) {
    console.error("Failed to leave the waiting list:", error);
    return errorResponse(500, "INTERNAL_ERROR", "Unexpected server error.");
  }
}

export const GET = rateLimited(getHandler, RATE_LIMITS.waitlist);
export const DELETE = rateLimited(deleteHandler, RATE_LIMITS.waitlist);
