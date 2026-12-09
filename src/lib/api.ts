export type ApiErrorCode =
  | "VALIDATION_ERROR"
  | "EVENT_NOT_FOUND"
  | "RESERVATION_NOT_FOUND"
  | "RESERVATION_EXPIRED"
  | "RESERVATION_ALREADY_PAID"
  | "SEAT_TAKEN"
  | "IDEMPOTENCY_KEY_REUSED"
  | "PAYMENT_UNAVAILABLE"
  | "POINTS_LIMIT_EXCEEDED"
  | "POINTS_NOT_ALLOWED"
  | "INSUFFICIENT_POINTS"
  | "CHECKOUT_IN_PROGRESS"
  | "LOYALTY_UNAVAILABLE"
  | "EVENT_NOT_SOLD_OUT"
  | "WAITLIST_NOT_FOUND"
  | "WAITLIST_ALREADY_DONE"
  | "EMAIL_UNAVAILABLE"
  | "INVALID_SIGNATURE"
  | "RATE_LIMITED"
  | "INTERNAL_ERROR";

export function errorResponse(
  status: number,
  code: ApiErrorCode,
  message: string,
  details?: Record<string, string>,
): Response {
  return Response.json(
    {
      error: message,
      code,
      ...(details && Object.keys(details).length > 0 ? { details } : {}),
    },
    { status },
  );
}
