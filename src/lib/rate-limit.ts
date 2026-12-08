import { createHash } from "node:crypto";
import {
  extractClientIp,
  MemoryStore,
  type NextjsApiHandler,
  type NextjsRateLimitOptions,
  withRateLimit,
} from "@universal-rate-limit/nextjs";
import type { ApiErrorCode } from "./api";
import { bearerToken, findPartnerByToken } from "./partner";

const WINDOW_MS = 60_000;

export const RATE_LIMITS = {
  events: {
    limit: 120,
    algorithm: { type: "sliding-window", windowMs: WINDOW_MS },
  },
  event: {
    limit: 120,
    algorithm: { type: "sliding-window", windowMs: WINDOW_MS },
  },
  reservations: {
    limit: 20,
    algorithm: { type: "sliding-window", windowMs: WINDOW_MS },
  },
  purchase: {
    limit: 20,
    algorithm: { type: "sliding-window", windowMs: WINDOW_MS },
  },
  reservation: {
    limit: 120,
    algorithm: { type: "sliding-window", windowMs: WINDOW_MS },
  },
  loyalty: {
    // Balance lookups by email: keep them low to limit enumeration.
    limit: 30,
    algorithm: { type: "sliding-window", windowMs: WINDOW_MS },
  },
  checkout: {
    limit: 20,
    algorithm: { type: "sliding-window", windowMs: WINDOW_MS },
  },
  waitlistJoin: {
    limit: 20,
    algorithm: { type: "sliding-window", windowMs: WINDOW_MS },
  },
  waitlist: {
    limit: 120,
    algorithm: { type: "sliding-window", windowMs: WINDOW_MS },
  },
  webhook: {
    // Stripe may burst finals events; keep this well above request traffic.
    limit: 600,
    algorithm: { type: "sliding-window", windowMs: WINDOW_MS },
  },
} as const satisfies Record<string, NextjsRateLimitOptions>;

export const RATE_LIMIT_MESSAGE = {
  error: "Too many requests. Try again later.",
  code: "RATE_LIMITED",
} satisfies { error: string; code: ApiErrorCode };

export const PARTNER_RATE_LIMIT = {
  limit: 60,
  algorithm: { type: "sliding-window", windowMs: WINDOW_MS },
} as const satisfies NextjsRateLimitOptions;

export function partnerRateKey(request: Request): string {
  const token = bearerToken(request);
  const partner = token ? findPartnerByToken(token) : null;
  // Unknown tokens share the client-IP bucket: otherwise an attacker could
  // rotate random keys to bypass the limit while guessing.
  const subject = partner
    ? `partner:${partner.id}`
    : `ip:${extractClientIp(request)}`;

  return createHash("sha256").update(subject).digest("hex");
}

const globalForPartnerRateLimit = globalThis as typeof globalThis & {
  cinemaPartnerRateStore?: MemoryStore;
};

function partnerRateStore(): MemoryStore {
  globalForPartnerRateLimit.cinemaPartnerRateStore ??= new MemoryStore();

  return globalForPartnerRateLimit.cinemaPartnerRateStore;
}

/**
 * One 60/min bucket per API key, shared by every partner REST route and the
 * MCP endpoint. Requests without a token fall back to their client IP.
 */
export function partnerRateLimited<TContext>(
  handler: NextjsApiHandler<TContext>,
): (request: Request, context?: TContext) => Promise<Response> {
  return withRateLimit(handler, {
    ...PARTNER_RATE_LIMIT,
    store: partnerRateStore(),
    prefix: "partner",
    keyGenerator: partnerRateKey,
    message: {
      error: {
        code: "RATE_LIMITED",
        message: "Too many requests. Try again later.",
      },
    },
  });
}

export function rateLimited<TContext>(
  handler: NextjsApiHandler<TContext>,
  options: NextjsRateLimitOptions,
): (request: Request, context?: TContext) => Promise<Response> {
  return withRateLimit(handler, {
    ...options,
    message: RATE_LIMIT_MESSAGE,
  });
}
