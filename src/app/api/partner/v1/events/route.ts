import { connection } from "next/server";
import { getDb } from "@/db/client";
import { listEvents } from "@/lib/events";
import { partnerErrorResponse } from "@/lib/partner";
import { partnerRoute } from "@/lib/partner-api";

async function handler() {
  // better-sqlite3 is synchronous: without this, Cache Components would
  // prerender the response (and its data) at build time.
  await connection();

  try {
    return Response.json({ events: listEvents(getDb()) });
  } catch (error) {
    console.error("Failed to list events for a partner:", error);
    return partnerErrorResponse(
      500,
      "INTERNAL_ERROR",
      "Unexpected server error.",
    );
  }
}

export const GET = partnerRoute(handler);
