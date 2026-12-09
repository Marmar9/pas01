import { randomBytes } from "node:crypto";
import { and, count, eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import { partnerWebhooks } from "@/db/schema";
import {
  bearerToken,
  findPartnerByToken,
  type Partner,
  partnerErrorResponse,
} from "./partner";
import { partnerRateLimited } from "./rate-limit";
import {
  type CreateReservationResult,
  createReservation,
} from "./reservations";
import type { ReservationInput } from "./validation";

export type PartnerRouteHandler<TContext> = (
  request: Request,
  context: TContext,
  partner: Partner,
) => Response | Promise<Response>;

export function authenticatePartner(request: Request): Partner | null {
  const token = bearerToken(request);

  return token ? findPartnerByToken(token) : null;
}

/**
 * Rate limits by API key first (so one partner cannot exhaust another's
 * bucket), then resolves the key to a partner.
 */
export function partnerRoute<TContext>(
  handler: PartnerRouteHandler<TContext>,
): (request: Request, context?: TContext) => Promise<Response> {
  return partnerRateLimited<TContext>(async (request, context) => {
    const partner = authenticatePartner(request);

    if (!partner) {
      return partnerErrorResponse(
        401,
        "UNAUTHORIZED",
        "Missing or invalid partner API key.",
      );
    }

    return handler(request, context as TContext, partner);
  });
}

export function createPartnerReservation(
  db: Db,
  partnerId: string,
  input: ReservationInput,
  clientIdempotencyKey?: string,
): CreateReservationResult {
  // The public API shares the idempotency table, so partner keys are
  // namespaced and two partners cannot collide.
  const idempotencyKey = `partner:${partnerId}:${
    clientIdempotencyKey ?? crypto.randomUUID()
  }`;

  return createReservation(db, {
    ...input,
    partnerId,
    idempotencyKey,
  });
}

export type RegisteredPartnerWebhook = {
  webhookId: string;
  secret: string;
};

// Each endpoint fans out one delivery job per event inside the payment
// transaction, so keep the fan-out bounded.
export const MAX_PARTNER_WEBHOOKS = 10;

export function registerPartnerWebhook(
  db: Db,
  partnerId: string,
  url: string,
): RegisteredPartnerWebhook | null {
  const active = db
    .select({ value: count() })
    .from(partnerWebhooks)
    .where(
      and(
        eq(partnerWebhooks.partnerId, partnerId),
        eq(partnerWebhooks.active, true),
      ),
    )
    .get();

  if ((active?.value ?? 0) >= MAX_PARTNER_WEBHOOKS) {
    return null;
  }

  const now = new Date();
  const webhookId = crypto.randomUUID();
  const secret = `whsec_${randomBytes(24).toString("hex")}`;

  db.insert(partnerWebhooks)
    .values({
      id: webhookId,
      partnerId,
      url,
      secret,
      active: true,
      createdAt: now,
      updatedAt: now,
    })
    .run();

  return { webhookId, secret };
}

export function disablePartnerWebhook(
  db: Db,
  partnerId: string,
  webhookId: string,
): boolean {
  const updated = db
    .update(partnerWebhooks)
    .set({ active: false, updatedAt: new Date() })
    .where(
      and(
        eq(partnerWebhooks.id, webhookId),
        eq(partnerWebhooks.partnerId, partnerId),
        eq(partnerWebhooks.active, true),
      ),
    )
    .returning({ id: partnerWebhooks.id })
    .get();

  if (updated) {
    return true;
  }

  // Already disabled is still a successful, idempotent delete.
  return Boolean(
    db
      .select({ id: partnerWebhooks.id })
      .from(partnerWebhooks)
      .where(
        and(
          eq(partnerWebhooks.id, webhookId),
          eq(partnerWebhooks.partnerId, partnerId),
        ),
      )
      .get(),
  );
}

function isBlockedHost(hostname: string): boolean {
  // A trailing dot is the DNS root form of the same name: "intranet." and
  // "intranet" resolve identically, so normalize before every check.
  const host = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");

  if (
    host === "" ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local")
  ) {
    return true;
  }

  // All IPv6 literals are refused: the check for global vs. private ranges is
  // easy to get wrong, and public webhook receivers use a hostname.
  if (host.includes(":")) {
    return true;
  }

  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    const [first, second] = host.split(".").map(Number);

    if (first === 0 || first === 10 || first === 127) {
      return true;
    }

    if (first === 192 && second === 168) {
      return true;
    }

    if (first === 172 && second >= 16 && second <= 31) {
      return true;
    }

    if (first === 169 && second === 254) {
      return true;
    }

    if (first === 100 && second >= 64 && second <= 127) {
      return true;
    }

    // IETF protocol assignments (192.0.0.0/24) and benchmarking (198.18.0.0/15).
    if (
      (first === 192 && second === 0 && host.split(".")[2] === "0") ||
      (first === 198 && (second === 18 || second === 19))
    ) {
      return true;
    }

    // Multicast, reserved and broadcast (224.0.0.0 and above).
    if (first >= 224) {
      return true;
    }

    return false;
  }

  // A single-label name can resolve to an internal service.
  return !host.includes(".");
}

/**
 * Returns the normalized URL or null when the address is not a public HTTP(S)
 * endpoint. The delivery worker repeats no DNS-level check, so a hostname that
 * rebinds after registration is still a residual risk.
 */
export function validatePartnerWebhookUrl(raw: string): string | null {
  let url: URL;

  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return null;
  }

  if (url.username || url.password) {
    return null;
  }

  if (url.href.length > 2048) {
    return null;
  }

  if (isBlockedHost(url.hostname)) {
    return null;
  }

  return url.toString();
}
