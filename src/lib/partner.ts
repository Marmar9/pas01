import { createHash, timingSafeEqual } from "node:crypto";

export type Partner = {
  id: string;
  name: string;
};

export type PartnerKey = {
  key: string;
  partner: Partner;
};

export type PartnerErrorCode =
  | "VALIDATION_ERROR"
  | "UNAUTHORIZED"
  | "EVENT_NOT_FOUND"
  | "RESERVATION_NOT_FOUND"
  | "RESERVATION_EXPIRED"
  | "SEAT_TAKEN"
  | "IDEMPOTENCY_KEY_REUSED"
  | "WEBHOOK_NOT_FOUND"
  | "PAYMENT_UNAVAILABLE"
  | "RATE_LIMITED"
  | "INTERNAL_ERROR";

/**
 * PARTNER_API_KEYS holds one `label:key` pair per partner, comma-separated:
 * `partner-a:key-a,partner-b:key-b`. The label is the partner id; the key is
 * the bearer token the partner received at registration.
 */
export function parsePartnerKeys(raw: string | undefined): PartnerKey[] {
  if (!raw) {
    return [];
  }

  const entries: PartnerKey[] = [];

  for (const item of raw.split(",")) {
    const separator = item.indexOf(":");

    if (separator < 0) {
      continue;
    }

    const id = item.slice(0, separator).trim();
    const key = item.slice(separator + 1).trim();

    if (!id || !key) {
      continue;
    }

    entries.push({ key, partner: { id, name: id } });
  }

  return entries;
}

let keyCache: { raw: string; entries: PartnerKey[] } | null = null;

function partnerKeys(raw: string | undefined): PartnerKey[] {
  if (!raw) {
    return [];
  }

  if (keyCache?.raw === raw) {
    return keyCache.entries;
  }

  const entries = parsePartnerKeys(raw);
  keyCache = { raw, entries };

  return entries;
}

function sha256(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

/**
 * Compares hashes so the lookup does not leak which part of a key matched.
 */
export function findPartnerByToken(
  token: string,
  raw: string | undefined = process.env.PARTNER_API_KEYS,
): Partner | null {
  if (!token) {
    return null;
  }

  const tokenDigest = sha256(token);
  let found: Partner | null = null;

  // Do not return on the first match: the position of the key in the list
  // should not be observable through timing.
  for (const entry of partnerKeys(raw)) {
    if (timingSafeEqual(tokenDigest, sha256(entry.key))) {
      found = entry.partner;
    }
  }

  return found;
}

export function bearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");

  if (!header) {
    return null;
  }

  const match = /^bearer\s+(\S+)$/i.exec(header.trim());

  return match?.[1] ?? null;
}

export function partnerErrorResponse(
  status: number,
  code: PartnerErrorCode,
  message: string,
  details?: Record<string, string>,
): Response {
  return Response.json(
    {
      error: {
        code,
        message,
        ...(details && Object.keys(details).length > 0 ? { details } : {}),
      },
    },
    { status },
  );
}
