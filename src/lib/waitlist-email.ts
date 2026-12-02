import { and, eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import { events, reservations, waitlistEntries } from "@/db/schema";
import { formatEventDate } from "./format";
import { type JobHandler, PermanentJobError } from "./jobs";
import { getAppUrl } from "./stripe";
import { type EmailGateway, escapeHtml } from "./ticket-email";
import { releaseWaitlistOffer } from "./waitlist";

export const WAITLIST_TAG = "waitlist_id";

export type WaitlistOfferEmailData = {
  waitlistId: string;
  customerName: string;
  eventTitle: string;
  venue: string;
  startsAt: Date;
  seatId: string;
  offerExpiresAt: Date;
};

export function waitlistOfferIdempotencyKey(waitlistId: string): string {
  return `waitlist-offer/${waitlistId}`;
}

function formatClock(date: Date): string {
  return new Intl.DateTimeFormat("pl-PL", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Warsaw",
  }).format(date);
}

export function buildWaitlistOfferEmail(data: WaitlistOfferEmailData): {
  subject: string;
  html: string;
  text: string;
} {
  const payUrl = `${getAppUrl()}/waitlist/${encodeURIComponent(
    data.waitlistId,
  )}`;
  const until = formatClock(data.offerExpiresAt);
  const rows: Array<[string, string]> = [
    ["Seans", data.eventTitle],
    ["Sala", data.venue],
    ["Termin", formatEventDate(data.startsAt.toISOString())],
    ["Miejsce", data.seatId],
    ["Miejsce czeka do", until],
  ];

  const html = `<!doctype html>
<html lang="pl">
<body style="font-family: sans-serif; color: #111;">
<h1>Zwolniło się miejsce</h1>
<p>Dzień dobry ${escapeHtml(data.customerName)}, miejsce na liście oczekujących jest Twoje.</p>
<table cellpadding="6" style="border-collapse: collapse;">
${rows
  .map(
    ([label, value]) =>
      `<tr><th align="left">${escapeHtml(label)}</th><td>${escapeHtml(
        value,
      )}</td></tr>`,
  )
  .join("\n")}
</table>
<p><a href="${escapeHtml(payUrl)}">Zapłać za miejsce</a></p>
<p>Jeśli nie zapłacisz do godziny ${escapeHtml(until)}, miejsce trafi do kolejnej osoby.</p>
</body>
</html>`;

  const text = [
    `Dzień dobry ${data.customerName}, miejsce na liście oczekujących jest Twoje.`,
    "",
    ...rows.map(([label, value]) => `${label}: ${value}`),
    "",
    `Zapłać za miejsce: ${payUrl}`,
    `Jeśli nie zapłacisz do godziny ${until}, miejsce trafi do kolejnej osoby.`,
  ].join("\n");

  return {
    subject: `Zwolniło się miejsce: ${data.eventTitle} (${data.seatId})`,
    html,
    text,
  };
}

export function createWaitlistOfferEmailHandler(
  db: Db,
  getGateway: () => EmailGateway | null,
): JobHandler {
  return async (job) => {
    const waitlistId = job.input.waitlistId;
    const now = new Date();
    const row = db
      .select({
        entry: waitlistEntries,
        reservation: reservations,
        event: events,
      })
      .from(waitlistEntries)
      .innerJoin(
        reservations,
        eq(reservations.id, waitlistEntries.reservationId),
      )
      .innerJoin(events, eq(events.id, waitlistEntries.eventId))
      .where(
        and(
          eq(waitlistEntries.id, waitlistId),
          eq(waitlistEntries.status, "offered"),
        ),
      )
      .get();

    if (!row || row.reservation.expiresAt.getTime() <= now.getTime()) {
      return;
    }

    const gateway = getGateway();

    if (!gateway) {
      throw new Error("Resend is not configured.");
    }

    const message = buildWaitlistOfferEmail({
      waitlistId,
      customerName: row.entry.customerName,
      eventTitle: row.event.title,
      venue: row.event.venue,
      startsAt: row.event.startsAt,
      seatId: row.reservation.seatId,
      offerExpiresAt: row.reservation.expiresAt,
    });

    try {
      await gateway.send({
        ...message,
        to: row.entry.email,
        idempotencyKey: waitlistOfferIdempotencyKey(waitlistId),
        tags: [{ name: WAITLIST_TAG, value: waitlistId }],
      });
    } catch (error) {
      if (error instanceof PermanentJobError) {
        db.transaction((tx) => releaseWaitlistOffer(tx, waitlistId), {
          behavior: "immediate",
        });
      }

      throw error;
    }
  };
}
