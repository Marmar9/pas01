const PRODUCTION_HOLD_TTL_MS = 15 * 60 * 1000;
const DEVELOPMENT_HOLD_TTL_MS = 2 * 60 * 1000;

export function getReservationHoldTtlMs(
  environment: string | undefined = process.env.NODE_ENV,
): number {
  return environment === "production"
    ? PRODUCTION_HOLD_TTL_MS
    : DEVELOPMENT_HOLD_TTL_MS;
}

export function getWaitlistOfferTtlMs(
  override: string | undefined = process.env.WAITLIST_OFFER_TTL_SECONDS,
  environment: string | undefined = process.env.NODE_ENV,
): number {
  const seconds = Number(override?.trim());

  return Number.isInteger(seconds) && seconds > 0
    ? seconds * 1000
    : getReservationHoldTtlMs(environment);
}
