import { createMcpHandler, withMcpAuth } from "mcp-handler";
import { z } from "zod";
import type { Db } from "@/db/client";
import { type EventDto, getEventWithTakenSeats, listEvents } from "./events";
import { findPartnerByToken, type Partner } from "./partner";
import { createPartnerReservation } from "./partner-api";
import { partnerRateLimited } from "./rate-limit";
import {
  getReservationState,
  type ReservationState,
  startCheckout,
} from "./reservations";
import { type CheckoutGateway, getStripeCheckoutGateway } from "./stripe";
import type { ReservationInput } from "./validation";

export type PartnerSeatMap = {
  event: EventDto;
  takenSeats: string[];
  soldOut: boolean;
  freeSeats: string[];
};

export function searchPartnerEvents(
  db: Db,
  query?: string,
  limit = 20,
): EventDto[] {
  const needle = query?.trim().toLowerCase();
  const events = listEvents(db);
  const matches = needle
    ? events.filter((event) =>
        `${event.title} ${event.venue} ${event.description}`
          .toLowerCase()
          .includes(needle),
      )
    : events;

  return matches.slice(0, Math.max(1, Math.min(limit, 50)));
}

export function getPartnerSeats(
  db: Db,
  eventId: string,
): PartnerSeatMap | null {
  const result = getEventWithTakenSeats(db, eventId);

  if (!result) {
    return null;
  }

  const taken = new Set(result.takenSeats);
  const freeSeats: string[] = [];

  for (let row = 0; row < result.event.rows; row += 1) {
    const letter = String.fromCharCode("A".charCodeAt(0) + row);

    for (let number = 1; number <= result.event.seatsPerRow; number += 1) {
      const seatId = `${letter}${number}`;

      if (!taken.has(seatId)) {
        freeSeats.push(seatId);
      }
    }
  }

  return { ...result, freeSeats };
}

export type ReservePartnerSeatResult =
  | {
      ok: true;
      reservationId: string;
      expiresAt: string;
      paymentUrl: string | null;
    }
  | {
      ok: false;
      reason:
        | "event_not_found"
        | "invalid_seat"
        | "seat_taken"
        | "idempotency_key_reused";
    };

/**
 * Reserves a seat for a partner customer and starts a card-only checkout, so
 * the caller gets a link it can hand to the customer. A missing Stripe
 * configuration is not fatal: the hold exists and the caller can still confirm
 * the sale through the partner API.
 */
export async function reservePartnerSeat(
  db: Db,
  partnerId: string,
  input: ReservationInput,
  options: {
    idempotencyKey?: string;
    gateway?: CheckoutGateway | null;
  } = {},
): Promise<ReservePartnerSeatResult> {
  const created = createPartnerReservation(
    db,
    partnerId,
    input,
    options.idempotencyKey,
  );

  if (!created.ok) {
    return created;
  }

  const gateway =
    options.gateway === undefined
      ? getStripeCheckoutGateway()
      : options.gateway;
  const checkout = await startCheckout(db, created.reservationId, gateway, {
    points: 0,
  });

  return {
    ok: true,
    reservationId: created.reservationId,
    expiresAt: created.expiresAt,
    paymentUrl: checkout.ok ? checkout.url : null,
  };
}

export function getPartnerReservation(
  db: Db,
  partnerId: string,
  reservationId: string,
): ReservationState | null {
  return getReservationState(db, reservationId, partnerId);
}

function toolResult(value: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value) }],
  };
}

function toolError(code: string, message: string) {
  return {
    isError: true,
    content: [
      { type: "text" as const, text: JSON.stringify({ code, message }) },
    ],
  };
}

function partnerFromContext(context: {
  http?: { authInfo?: { extra?: Record<string, unknown> } };
}): Partner | null {
  const partnerId = context.http?.authInfo?.extra?.partnerId;

  if (typeof partnerId !== "string" || partnerId.length === 0) {
    return null;
  }

  return { id: partnerId, name: partnerId };
}

const searchEventsInput = z.object({
  query: z.string().trim().max(120).optional(),
  limit: z.number().int().min(1).max(50).optional(),
});

const seatsInput = z.object({
  eventId: z.string().trim().min(1).max(64),
});

const reserveSeatInput = z.object({
  eventId: z.string().trim().min(1).max(64),
  seatId: z.string().trim().min(1).max(3),
  customerName: z.string().trim().min(1).max(100),
  email: z.string().trim().min(3).max(254),
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
});

const reservationInput = z.object({
  reservationId: z.string().trim().min(1).max(64),
});

export function createPartnerMcpHandler(db: Db) {
  const mcp = createMcpHandler(
    (server) => {
      server.registerTool(
        "search_events",
        {
          title: "Search events",
          description:
            "List cinema screenings with their price per seat. Optionally filter by title, venue or description.",
          inputSchema: searchEventsInput,
        },
        async ({ query, limit }, context) => {
          if (!partnerFromContext(context)) {
            return toolError("UNAUTHORIZED", "Missing partner identity.");
          }

          return toolResult({
            events: searchPartnerEvents(db, query, limit ?? 20),
          });
        },
      );

      server.registerTool(
        "get_seats",
        {
          title: "Get seats",
          description:
            "Show the seat map of a screening: taken seats, free seats and whether it is sold out.",
          inputSchema: seatsInput,
        },
        async ({ eventId }, context) => {
          if (!partnerFromContext(context)) {
            return toolError("UNAUTHORIZED", "Missing partner identity.");
          }

          const seats = getPartnerSeats(db, eventId);

          if (!seats) {
            return toolError("EVENT_NOT_FOUND", "Event not found.");
          }

          return toolResult(seats);
        },
      );

      server.registerTool(
        "reserve_seat",
        {
          title: "Reserve a seat",
          description:
            "Hold a seat for a customer and return the reservation id, its expiry and a Stripe payment link. Reuse idempotencyKey to replay the same reservation.",
          inputSchema: reserveSeatInput,
        },
        async (input, context) => {
          const partner = partnerFromContext(context);

          if (!partner) {
            return toolError("UNAUTHORIZED", "Missing partner identity.");
          }

          const result = await reservePartnerSeat(db, partner.id, input, {
            idempotencyKey: input.idempotencyKey,
          });

          if (!result.ok) {
            switch (result.reason) {
              case "event_not_found":
                return toolError("EVENT_NOT_FOUND", "Event not found.");
              case "invalid_seat":
                return toolError(
                  "VALIDATION_ERROR",
                  "Seat does not exist for this event.",
                );
              case "seat_taken":
                return toolError(
                  "SEAT_TAKEN",
                  "Seat is already reserved for this event.",
                );
              case "idempotency_key_reused":
                return toolError(
                  "IDEMPOTENCY_KEY_REUSED",
                  "idempotencyKey was already used with a different payload.",
                );
            }
          }

          return toolResult({
            reservationId: result.reservationId,
            expiresAt: result.expiresAt,
            paymentUrl: result.paymentUrl,
          });
        },
      );

      server.registerTool(
        "get_reservation",
        {
          title: "Get reservation",
          description:
            "Read a reservation created by this partner: status, amount, expiry and the ticket code once paid.",
          inputSchema: reservationInput,
        },
        async ({ reservationId }, context) => {
          const partner = partnerFromContext(context);

          if (!partner) {
            return toolError("UNAUTHORIZED", "Missing partner identity.");
          }

          const state = getPartnerReservation(db, partner.id, reservationId);

          if (!state) {
            return toolError("RESERVATION_NOT_FOUND", "Reservation not found.");
          }

          return toolResult({
            status: state.status,
            amount: state.amount,
            expiresAt: state.expiresAt,
            ...(state.code ? { code: state.code } : {}),
            pointsUsed: state.pointsUsed,
            ...(state.status === "paid"
              ? { pointsEarned: state.pointsEarned ?? 0 }
              : {}),
          });
        },
      );
    },
    {
      serverInfo: { name: "technikino-partner", version: "1.0.0" },
    },
  );

  const authorized = withMcpAuth(
    mcp,
    (_request, token) => {
      const partner = token ? findPartnerByToken(token) : null;

      if (!partner) {
        return undefined;
      }

      return {
        token: token as string,
        clientId: partner.id,
        scopes: ["partner"],
        extra: { partnerId: partner.id },
      };
    },
    { required: true },
  );

  // The same 60/min bucket as the REST API: one key is one customer.
  return partnerRateLimited((request: Request) => authorized(request));
}
