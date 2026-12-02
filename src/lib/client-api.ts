export type ApiErrorCode =
  | "VALIDATION_ERROR"
  | "EVENT_NOT_FOUND"
  | "RESERVATION_NOT_FOUND"
  | "RESERVATION_EXPIRED"
  | "RESERVATION_ALREADY_PAID"
  | "SEAT_TAKEN"
  | "IDEMPOTENCY_KEY_REUSED"
  | "PAYMENT_UNAVAILABLE"
  | "LOYALTY_UNAVAILABLE"
  | "POINTS_LIMIT_EXCEEDED"
  | "INSUFFICIENT_POINTS"
  | "CHECKOUT_IN_PROGRESS"
  | "EVENT_NOT_SOLD_OUT"
  | "WAITLIST_NOT_FOUND"
  | "WAITLIST_ALREADY_DONE"
  | "INVALID_SIGNATURE"
  | "RATE_LIMITED"
  | "INTERNAL_ERROR"
  | "NETWORK_ERROR"
  | "INVALID_RESPONSE";

export type EventDto = {
  id: string;
  title: string;
  description: string;
  venue: string;
  startsAt: string;
  rows: number;
  seatsPerRow: number;
  price: number;
};

export type EventWithTakenSeats = {
  event: EventDto;
  takenSeats: string[];
  soldOut: boolean;
};

export type WaitlistStatus = "waiting" | "offered" | "done" | "missed" | "left";

export type WaitlistJoinResult = {
  waitlistId: string;
  position: number;
};

export type WaitlistState = {
  status: WaitlistStatus;
  position: number | null;
  reservationId?: string;
  offerExpiresAt?: string;
};

export type ReservationInput = {
  eventId: string;
  seatId: string;
  customerName: string;
  email: string;
};

export type ReservationResult = {
  reservationId: string;
  amount: number;
  expiresAt: string;
};

export type ReservationStatus = "held" | "paid" | "expired";

export type ReservationState = {
  status: ReservationStatus;
  amount: number;
  expiresAt: string;
  code?: string;
  pointsUsed: number;
  pointsEarned?: number;
};

export type LoyaltyBalance = {
  email: string;
  points: number;
};

export type CheckoutResult = {
  url: string;
};

export type PurchaseResult = {
  code: string;
};

export class ApiError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly details?: Record<string, string>;
  readonly retryAfter?: number;

  constructor(
    status: number,
    code: ApiErrorCode,
    message: string,
    options: { details?: Record<string, string>; retryAfter?: number } = {},
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = options.details;
    this.retryAfter = options.retryAfter;
  }
}

const REQUEST_TIMEOUT_MS = 5000;
const RETRY_DELAYS_MS = [300, 600, 1200];

type ErrorPayload = {
  error?: unknown;
  code?: unknown;
  details?: unknown;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function toDetails(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const details: Record<string, string> = {};
  for (const [key, message] of Object.entries(value)) {
    if (typeof message === "string") {
      details[key] = message;
    }
  }

  return Object.keys(details).length > 0 ? details : undefined;
}

function toErrorCode(value: unknown): ApiErrorCode {
  const codes: ApiErrorCode[] = [
    "VALIDATION_ERROR",
    "EVENT_NOT_FOUND",
    "RESERVATION_NOT_FOUND",
    "RESERVATION_EXPIRED",
    "RESERVATION_ALREADY_PAID",
    "SEAT_TAKEN",
    "IDEMPOTENCY_KEY_REUSED",
    "PAYMENT_UNAVAILABLE",
    "LOYALTY_UNAVAILABLE",
    "POINTS_LIMIT_EXCEEDED",
    "INSUFFICIENT_POINTS",
    "CHECKOUT_IN_PROGRESS",
    "EVENT_NOT_SOLD_OUT",
    "WAITLIST_NOT_FOUND",
    "WAITLIST_ALREADY_DONE",
    "INVALID_SIGNATURE",
    "RATE_LIMITED",
    "INTERNAL_ERROR",
  ];

  return codes.find((code) => code === value) ?? "INTERNAL_ERROR";
}

function readRetryAfter(response: Response): number | undefined {
  const header = response.headers.get("Retry-After");

  if (header === null) {
    return undefined;
  }

  const seconds = Number.parseInt(header, 10);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw new ApiError(
      response.status,
      "INVALID_RESPONSE",
      "Serwer zwrócił nieczytelną odpowiedź. Spróbuj ponownie.",
    );
  }
}

function toApiError(response: Response, payload: unknown): ApiError {
  const body: ErrorPayload = isRecord(payload) ? payload : {};
  const message =
    typeof body.error === "string"
      ? body.error
      : "Coś poszło nie tak. Spróbuj ponownie.";

  return new ApiError(response.status, toErrorCode(body.code), message, {
    details: toDetails(body.details),
    retryAfter: readRetryAfter(response),
  });
}

async function attemptRequest<T>(path: string, init: RequestInit): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(path, {
      ...init,
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        ...(init.headers as Record<string, string> | undefined),
      },
    });

    const payload = await readJson(response);

    if (!response.ok) {
      throw toApiError(response, payload);
    }

    return payload as T;
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }

    throw new ApiError(
      0,
      "NETWORK_ERROR",
      "Nie udało się połączyć z serwerem. Sprawdź połączenie i spróbuj ponownie.",
    );
  } finally {
    clearTimeout(timer);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function requestJson<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  let lastError: ApiError | undefined;

  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      return await attemptRequest<T>(path, init);
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== "NETWORK_ERROR") {
        throw error;
      }

      lastError = error;
      const delay = RETRY_DELAYS_MS[attempt];

      if (delay === undefined) {
        break;
      }

      await sleep(delay);
    }
  }

  throw (
    lastError ??
    new ApiError(0, "NETWORK_ERROR", "Nie udało się połączyć z serwerem.")
  );
}

export async function getEvents(): Promise<EventDto[]> {
  const payload = await requestJson<{ events?: unknown }>("/api/events");

  if (!isRecord(payload) || !Array.isArray(payload.events)) {
    throw new ApiError(
      200,
      "INVALID_RESPONSE",
      "Serwer zwrócił nieoczekiwaną listę seansów.",
    );
  }

  return payload.events as EventDto[];
}

export async function getEvent(eventId: string): Promise<EventWithTakenSeats> {
  const payload = await requestJson<{ event?: unknown; takenSeats?: unknown }>(
    `/api/events/${encodeURIComponent(eventId)}`,
  );

  if (
    !isRecord(payload) ||
    !isRecord(payload.event) ||
    !Array.isArray(payload.takenSeats)
  ) {
    throw new ApiError(
      200,
      "INVALID_RESPONSE",
      "Serwer zwrócił nieoczekiwane dane seansu.",
    );
  }

  return {
    event: payload.event as EventDto,
    takenSeats: payload.takenSeats.filter(
      (seat): seat is string => typeof seat === "string",
    ),
    soldOut: (payload as { soldOut?: unknown }).soldOut === true,
  };
}

export async function createReservation(
  input: ReservationInput,
  idempotencyKey: string,
): Promise<ReservationResult> {
  const payload = await requestJson<{
    reservationId?: unknown;
    amount?: unknown;
    expiresAt?: unknown;
  }>("/api/reservations", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify(input),
  });

  if (
    !isRecord(payload) ||
    typeof payload.reservationId !== "string" ||
    typeof payload.amount !== "number" ||
    typeof payload.expiresAt !== "string"
  ) {
    throw new ApiError(
      200,
      "INVALID_RESPONSE",
      "Serwer nie zwrócił danych rezerwacji.",
    );
  }

  return {
    reservationId: payload.reservationId,
    amount: payload.amount,
    expiresAt: payload.expiresAt,
  };
}

export async function getReservation(
  reservationId: string,
): Promise<ReservationState> {
  const payload = await requestJson<{
    status?: unknown;
    amount?: unknown;
    expiresAt?: unknown;
    code?: unknown;
    pointsUsed?: unknown;
    pointsEarned?: unknown;
  }>(`/api/reservations/${encodeURIComponent(reservationId)}`);

  if (
    !isRecord(payload) ||
    (payload.status !== "held" &&
      payload.status !== "paid" &&
      payload.status !== "expired") ||
    typeof payload.amount !== "number" ||
    typeof payload.expiresAt !== "string" ||
    typeof payload.pointsUsed !== "number" ||
    (payload.code !== undefined && typeof payload.code !== "string") ||
    (payload.pointsEarned !== undefined &&
      typeof payload.pointsEarned !== "number")
  ) {
    throw new ApiError(
      200,
      "INVALID_RESPONSE",
      "Serwer nie zwrócił stanu rezerwacji.",
    );
  }

  return {
    status: payload.status,
    amount: payload.amount,
    expiresAt: payload.expiresAt,
    ...(typeof payload.code === "string" ? { code: payload.code } : {}),
    pointsUsed: payload.pointsUsed,
    ...(typeof payload.pointsEarned === "number"
      ? { pointsEarned: payload.pointsEarned }
      : {}),
  };
}

export async function getLoyalty(email: string): Promise<LoyaltyBalance> {
  const payload = await requestJson<{ email?: unknown; points?: unknown }>(
    `/api/loyalty?email=${encodeURIComponent(email)}`,
  );

  if (
    !isRecord(payload) ||
    typeof payload.email !== "string" ||
    typeof payload.points !== "number" ||
    !Number.isFinite(payload.points)
  ) {
    throw new ApiError(
      200,
      "INVALID_RESPONSE",
      "Serwer nie zwrócił salda punktów.",
    );
  }

  return { email: payload.email, points: payload.points };
}

export async function startCheckout(
  reservationId: string,
  points?: number,
): Promise<CheckoutResult> {
  const payload = await requestJson<{ url?: unknown }>(
    `/api/reservations/${encodeURIComponent(reservationId)}/checkout`,
    points === undefined
      ? { method: "POST" }
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ points }),
        },
  );

  if (!isRecord(payload) || typeof payload.url !== "string") {
    throw new ApiError(
      200,
      "INVALID_RESPONSE",
      "Serwer nie zwrócił adresu płatności.",
    );
  }

  return { url: payload.url };
}

export async function joinWaitlist(
  eventId: string,
  input: { email: string; customerName: string },
): Promise<WaitlistJoinResult> {
  const payload = await requestJson<{
    waitlistId?: unknown;
    position?: unknown;
  }>(`/api/events/${encodeURIComponent(eventId)}/waitlist`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });

  if (
    !isRecord(payload) ||
    typeof payload.waitlistId !== "string" ||
    typeof payload.position !== "number"
  ) {
    throw new ApiError(
      200,
      "INVALID_RESPONSE",
      "Serwer nie zwrócił miejsca w kolejce.",
    );
  }

  return { waitlistId: payload.waitlistId, position: payload.position };
}

const WAITLIST_STATUSES: readonly string[] = [
  "waiting",
  "offered",
  "done",
  "missed",
  "left",
];

function toWaitlistState(payload: unknown): WaitlistState {
  if (
    !isRecord(payload) ||
    typeof payload.status !== "string" ||
    !WAITLIST_STATUSES.includes(payload.status) ||
    (payload.position !== null && typeof payload.position !== "number")
  ) {
    throw new ApiError(
      200,
      "INVALID_RESPONSE",
      "Serwer nie zwrócił stanu listy oczekujących.",
    );
  }

  return {
    status: payload.status as WaitlistStatus,
    position: payload.position as number | null,
    ...(typeof payload.reservationId === "string"
      ? { reservationId: payload.reservationId }
      : {}),
    ...(typeof payload.offerExpiresAt === "string"
      ? { offerExpiresAt: payload.offerExpiresAt }
      : {}),
  };
}

export async function getWaitlist(waitlistId: string): Promise<WaitlistState> {
  return toWaitlistState(
    await requestJson<unknown>(
      `/api/waitlist/${encodeURIComponent(waitlistId)}`,
    ),
  );
}

export async function leaveWaitlist(
  waitlistId: string,
): Promise<WaitlistStatus> {
  const payload = await requestJson<{ status?: unknown }>(
    `/api/waitlist/${encodeURIComponent(waitlistId)}`,
    { method: "DELETE" },
  );

  return toWaitlistState({ ...payload, position: null }).status;
}

export async function purchaseReservation(
  reservationId: string,
): Promise<PurchaseResult> {
  const payload = await requestJson<{ code?: unknown }>(
    `/api/reservations/${encodeURIComponent(reservationId)}/purchase`,
    { method: "POST" },
  );

  if (!isRecord(payload) || typeof payload.code !== "string") {
    throw new ApiError(
      200,
      "INVALID_RESPONSE",
      "Serwer nie zwrócił kodu rezerwacji.",
    );
  }

  return { code: payload.code };
}
