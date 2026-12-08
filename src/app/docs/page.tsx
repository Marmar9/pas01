import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Partner API — Technikino",
  description:
    "Keyed REST API, signed webhooks and an MCP server for partners selling Technikino tickets.",
};

const endpoints: {
  method: string;
  path: string;
  description: string;
}[] = [
  {
    method: "GET",
    path: "/api/partner/v1/events",
    description: "List screenings: { events: Event[] }.",
  },
  {
    method: "GET",
    path: "/api/partner/v1/events/:id",
    description: "One screening: { event, takenSeats, soldOut }.",
  },
  {
    method: "POST",
    path: "/api/partner/v1/reservations",
    description:
      "Hold a seat: { eventId, seatId, customerName, email } → 201 { reservationId, amount, expiresAt }. Optional Idempotency-Key.",
  },
  {
    method: "GET",
    path: "/api/partner/v1/reservations/:id",
    description:
      "Read your reservation: { status, amount, expiresAt, code?, pointsUsed, pointsEarned? }.",
  },
  {
    method: "POST",
    path: "/api/partner/v1/reservations/:id/confirm",
    description:
      "Sell the held seat without Stripe: { code }. The reservation must still be held.",
  },
  {
    method: "POST",
    path: "/api/partner/v1/webhooks",
    description:
      "Register an endpoint: { url } → 201 { webhookId, secret }. The secret is shown once.",
  },
  {
    method: "DELETE",
    path: "/api/partner/v1/webhooks/:id",
    description: 'Disable your endpoint: { status: "disabled" }.',
  },
];

const tools = [
  {
    name: "search_events",
    description: "List screenings, optionally filtered by title or venue.",
  },
  {
    name: "get_seats",
    description: "Seat map of a screening: taken, free and sold out.",
  },
  {
    name: "reserve_seat",
    description:
      "Hold a seat and return the reservation id, expiry and Stripe payment link.",
  },
  {
    name: "get_reservation",
    description: "Status, amount, expiry and ticket code of your reservation.",
  },
];

function CodeBlock({ children }: { children: string }) {
  return (
    <pre className="mt-3 overflow-x-auto rounded-xl border border-white/10 bg-black/40 p-4 text-xs leading-relaxed text-zinc-300">
      <code>{children}</code>
    </pre>
  );
}

function Section({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section id={id} className="scroll-mt-28">
      <h2 className="text-2xl font-black text-white sm:text-3xl">{title}</h2>
      <div className="mt-4 space-y-4 text-sm leading-relaxed text-zinc-400">
        {children}
      </div>
    </section>
  );
}

export default function DocsPage() {
  return (
    <div className="min-h-dvh bg-ink pb-24 pt-28 sm:pt-32">
      <div className="container-page">
        <Link
          href="/"
          className="inline-flex items-center gap-2 text-sm font-semibold text-zinc-400 transition-colors hover:text-white"
        >
          Repertuar
        </Link>

        <header className="mt-8 max-w-3xl">
          <p className="text-xs font-bold uppercase tracking-[0.28em] text-secondary">
            Dla partnerów
          </p>
          <h1 className="mt-4 text-4xl font-black leading-tight text-white sm:text-5xl">
            Partner API, webhooki i <span className="text-primary">MCP</span>
          </h1>
          <p className="mt-4 text-base leading-relaxed text-zinc-400">
            Sprzedawaj bilety Technikino z własnej aplikacji. Rezerwacje
            tworzone tym kluczem są widoczne tylko dla Ciebie, a o sprzedaży i
            wygaśnięciu powiadamiają podpisane webhooki. Te same operacje
            udostępnia serwer MCP.
          </p>
        </header>

        <div className="mt-12 grid gap-12 lg:grid-cols-[220px_1fr]">
          <nav className="hidden lg:block">
            <ul className="sticky top-28 space-y-2 text-sm text-zinc-400">
              <li>
                <a href="#autoryzacja" className="hover:text-white">
                  Autoryzacja
                </a>
              </li>
              <li>
                <a href="#endpointy" className="hover:text-white">
                  Endpointy
                </a>
              </li>
              <li>
                <a href="#bledy" className="hover:text-white">
                  Błędy
                </a>
              </li>
              <li>
                <a href="#webhooki" className="hover:text-white">
                  Webhooki
                </a>
              </li>
              <li>
                <a href="#mcp" className="hover:text-white">
                  MCP
                </a>
              </li>
            </ul>
          </nav>

          <div className="max-w-3xl space-y-14">
            <Section id="autoryzacja" title="Autoryzacja">
              <p>
                Każde żądanie musi zawierać nagłówek{" "}
                <code className="text-zinc-200">
                  Authorization: Bearer &lt;klucz&gt;
                </code>
                . Klucze wydaje administrator kina; klucz jednego partnera nie
                daje dostępu do rezerwacji innego partnera. Limit to{" "}
                <strong className="text-zinc-200">60 żądań na minutę</strong> na
                klucz, wspólny dla REST i MCP. Po przekroczeniu limitu odpowiedź
                to <code className="text-zinc-200">429 RATE_LIMITED</code>.
              </p>
              <CodeBlock>{`curl -H "Authorization: Bearer $PARTNER_API_KEY" \\
  http://localhost:3000/api/partner/v1/events`}</CodeBlock>
            </Section>

            <Section id="endpointy" title="Endpointy">
              <p>
                Wszystkie ceny i kwoty są liczbami całkowitymi w groszach (3200
                = 32 zł). Miejsca mają format{" "}
                <code className="text-zinc-200">A2</code>.
              </p>
              <div className="space-y-4">
                {endpoints.map((endpoint) => (
                  <div
                    key={`${endpoint.method} ${endpoint.path}`}
                    className="rounded-xl border border-white/10 bg-white/[0.03] p-4"
                  >
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="rounded-md bg-primary/15 px-2 py-0.5 text-xs font-bold text-primary">
                        {endpoint.method}
                      </span>
                      <code className="text-xs text-zinc-200">
                        {endpoint.path}
                      </code>
                    </div>
                    <p className="mt-2 text-sm text-zinc-400">
                      {endpoint.description}
                    </p>
                  </div>
                ))}
              </div>
              <p className="mt-6">
                Rezerwacja blokuje miejsce na czas ważności holdingu (15 minut w
                produkcji, 2 minuty lokalnie). Po tym czasie miejsce wraca do
                sprzedaży, a Ty otrzymujesz{" "}
                <code className="text-zinc-200">reservation.expired</code>.
              </p>
              <CodeBlock>{`curl -X POST http://localhost:3000/api/partner/v1/reservations \\
  -H "Authorization: Bearer $PARTNER_API_KEY" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: order-2026-0001" \\
  -d '{"eventId":"event-dune","seatId":"A2","customerName":"Jan Kowalski","email":"jan@example.com"}'`}</CodeBlock>
              <p>
                <code className="text-zinc-200">Idempotency-Key</code> jest
                opcjonalny. Z tym samym kluczem i tym samym ciałem żądanie
                zwraca tę samą rezerwację (nagłówek{" "}
                <code className="text-zinc-200">
                  Idempotency-Replayed: true
                </code>
                ); inny klucz partnera nigdy nie koliduje z Twoim.
              </p>
            </Section>

            <Section id="bledy" title="Błędy">
              <p>
                Błędy partner API mają kształt{" "}
                <code className="text-zinc-200">
                  {"{ error: { code, message } }"}
                </code>{" "}
                (opcjonalnie <code className="text-zinc-200">details</code>).
              </p>
              <CodeBlock>{`{
  "error": {
    "code": "SEAT_TAKEN",
    "message": "Seat is already reserved for this event."
  }
}`}</CodeBlock>
              <ul className="list-inside list-disc space-y-1">
                <li>
                  <code className="text-zinc-200">401 UNAUTHORIZED</code> — brak
                  lub nieprawidłowy klucz.
                </li>
                <li>
                  <code className="text-zinc-200">400 VALIDATION_ERROR</code> —
                  nieprawidłowe dane wejściowe.
                </li>
                <li>
                  <code className="text-zinc-200">404 EVENT_NOT_FOUND</code>,{" "}
                  <code className="text-zinc-200">RESERVATION_NOT_FOUND</code>,{" "}
                  <code className="text-zinc-200">WEBHOOK_NOT_FOUND</code> —
                  brak zasobu lub zasób należy do innego partnera.
                </li>
                <li>
                  <code className="text-zinc-200">409 SEAT_TAKEN</code>,{" "}
                  <code className="text-zinc-200">IDEMPOTENCY_KEY_REUSED</code>{" "}
                  — konflikt.
                </li>
                <li>
                  <code className="text-zinc-200">410 RESERVATION_EXPIRED</code>{" "}
                  — holding wygasł, nie można potwierdzić sprzedaży.
                </li>
                <li>
                  <code className="text-zinc-200">429 RATE_LIMITED</code> —
                  limit żądań; ponów po{" "}
                  <code className="text-zinc-200">Retry-After</code>.
                </li>
                <li>
                  <code className="text-zinc-200">500 INTERNAL_ERROR</code> —
                  nieoczekiwany błąd serwera.
                </li>
              </ul>
            </Section>

            <Section id="webhooki" title="Webhooki">
              <p>
                Zarejestruj publiczny endpoint HTTPS/HTTP przez{" "}
                <code className="text-zinc-200">
                  POST /api/partner/v1/webhooks
                </code>
                . Odpowiedź zawiera{" "}
                <code className="text-zinc-200">secret</code>, który pokazujemy
                tylko raz — zapisz go. Adresy lokalne, prywatne i link-local są
                odrzucane.
              </p>
              <p>Wysyłamy dwa zdarzenia:</p>
              <ul className="list-inside list-disc space-y-1">
                <li>
                  <code className="text-zinc-200">ticket.purchased</code> —
                  bilet opłacony (Stripe albo{" "}
                  <code className="text-zinc-200">confirm</code>), zawiera{" "}
                  <code className="text-zinc-200">code</code>.
                </li>
                <li>
                  <code className="text-zinc-200">reservation.expired</code> —
                  holding wygasł bez płatności.
                </li>
              </ul>
              <CodeBlock>{`POST <twoj-endpoint>
Content-Type: application/json
X-Timestamp: 1700000000
X-Signature: <hex HMAC-SHA256>

{
  "id": "0f5c…",
  "type": "ticket.purchased",
  "createdAt": "2026-12-08T10:00:00.000Z",
  "data": {
    "reservationId": "…",
    "eventId": "event-dune",
    "seatId": "A2",
    "status": "paid",
    "amount": 3200,
    "expiresAt": "2026-12-08T10:15:00.000Z",
    "code": "ABC12345"
  }
}`}</CodeBlock>
              <p>
                Podpis to{" "}
                <code className="text-zinc-200">
                  HMAC-SHA256(secret, "&lt;X-Timestamp&gt;.&lt;rawBody&gt;")
                </code>{" "}
                w zapisie hex. Porównaj go w stałym czasie i odrzuć żądanie, gdy
                się nie zgadza. To samo zdarzenie może dotrzeć więcej niż raz —
                deduplikuj po <code className="text-zinc-200">id</code>.
              </p>
              <CodeBlock>{`import { createHmac, timingSafeEqual } from "node:crypto";

const expected = createHmac("sha256", secret)
  .update(timestamp + "." + rawBody)
  .digest();
const received = Buffer.from(signature, "hex");

const valid =
  received.length === expected.length &&
  timingSafeEqual(received, expected);`}</CodeBlock>
              <p>
                Odpowiedz 2xx, aby potwierdzić odbiór. Błędy 5xx, 408, 425 i 429
                są ponawiane z backoffem; trwałe 4xx trafiają do kolejki
                dead-letter i nie są ponawiane. Przekierowania 3xx nie są
                śledzone (dead-letter), a partner może mieć maksymalnie 10
                aktywnych endpointów.
              </p>
            </Section>

            <Section id="mcp" title="MCP">
              <p>
                Serwer MCP działa pod{" "}
                <code className="text-zinc-200">/api/mcp</code> (Streamable
                HTTP) i używa tego samego klucza oraz limitu co REST.
                Uwierzytelnianie to nagłówek{" "}
                <code className="text-zinc-200">
                  Authorization: Bearer &lt;klucz&gt;
                </code>
                .
              </p>
              <p>Narzędzia:</p>
              <ul className="list-inside list-disc space-y-1">
                {tools.map((tool) => (
                  <li key={tool.name}>
                    <code className="text-zinc-200">{tool.name}</code> —{" "}
                    {tool.description}
                  </li>
                ))}
              </ul>
              <CodeBlock>{`{
  "mcpServers": {
    "technikino": {
      "type": "http",
      "url": "http://localhost:3000/api/mcp",
      "headers": {
        "Authorization": "Bearer <klucz>"
      }
    }
  }
}`}</CodeBlock>
              <p>
                <code className="text-zinc-200">reserve_seat</code> przyjmuje
                opcjonalny <code className="text-zinc-200">idempotencyKey</code>{" "}
                i zwraca{" "}
                <code className="text-zinc-200">
                  {"{ reservationId, expiresAt, paymentUrl }"}
                </code>
                . Gdy Stripe nie jest skonfigurowany,{" "}
                <code className="text-zinc-200">paymentUrl</code> jest{" "}
                <code className="text-zinc-200">null</code>, a sprzedaż można
                domknąć przez <code className="text-zinc-200">confirm</code>.
              </p>
            </Section>
          </div>
        </div>
      </div>
    </div>
  );
}
