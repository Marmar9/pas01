import { connection } from "next/server";
import { getDb } from "@/db/client";
import { createPartnerMcpHandler } from "@/lib/partner-mcp";

// One handler instance per process; it closes over the database client, which
// is itself a singleton.
let handler: ((request: Request) => Promise<Response>) | null = null;

function mcpHandler(): (request: Request) => Promise<Response> {
  handler ??= createPartnerMcpHandler(getDb());

  return handler;
}

async function handle(request: Request): Promise<Response> {
  // better-sqlite3 is synchronous: opt out of prerendering so the tool calls
  // always see live data.
  await connection();

  return mcpHandler()(request);
}

export { handle as GET, handle as POST, handle as DELETE };
