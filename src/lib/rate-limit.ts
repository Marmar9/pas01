import {
  type NextjsApiHandler,
  type NextjsRateLimitOptions,
  withRateLimit,
} from "@universal-rate-limit/nextjs";
import type { ApiErrorCode } from "./api";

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

export function rateLimited<TContext>(
  handler: NextjsApiHandler<TContext>,
  options: NextjsRateLimitOptions,
): (request: Request, context?: TContext) => Promise<Response> {
  return withRateLimit(handler, {
    ...options,
    message: RATE_LIMIT_MESSAGE,
  });
}
