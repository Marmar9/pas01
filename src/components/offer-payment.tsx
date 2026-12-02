"use client";

import { useEffect, useState } from "react";
import {
  ApiError,
  getLoyalty,
  getReservation,
  startCheckout,
} from "@/lib/client-api";
import { formatCountdown, formatPrice } from "@/lib/format";
import {
  cardAmountFor,
  clampPoints,
  formatPoints,
  maxSpendablePoints,
} from "@/lib/loyalty-points";

type OfferPaymentProps = {
  reservationId: string;
  onLapsed: () => void;
};

type LoyaltyState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "unavailable" }
  | { status: "ready"; balance: number };

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const LOYALTY_DEBOUNCE_MS = 400;

export function OfferPayment({ reservationId, onLapsed }: OfferPaymentProps) {
  const [offer, setOffer] = useState<{
    amount: number;
    expiresAt: number;
  } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [remainingMs, setRemainingMs] = useState(0);
  const [email, setEmail] = useState("");
  const [loyalty, setLoyalty] = useState<LoyaltyState>({ status: "idle" });
  const [pointsInput, setPointsInput] = useState(0);
  const [pending, setPending] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const amount = offer?.amount ?? 0;
  const maxPoints =
    loyalty.status === "ready"
      ? maxSpendablePoints(amount, loyalty.balance)
      : 0;

  useEffect(() => {
    let cancelled = false;

    getReservation(reservationId)
      .then((reservation) => {
        if (cancelled) {
          return;
        }

        if (reservation.status !== "held") {
          onLapsed();
          return;
        }

        setOffer({
          amount: reservation.amount,
          expiresAt: Date.parse(reservation.expiresAt),
        });
      })
      .catch(() => {
        if (!cancelled) {
          setLoadError("Nie udało się wczytać Twojej rezerwacji.");
        }
      });

    return () => {
      cancelled = true;
    };
  }, [reservationId, onLapsed]);

  useEffect(() => {
    if (!offer) {
      return;
    }

    const tick = () => {
      const remaining = Math.max(0, offer.expiresAt - Date.now());
      setRemainingMs(remaining);

      if (remaining === 0) {
        onLapsed();
      }
    };

    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [offer, onLapsed]);

  useEffect(() => {
    const normalized = email.trim();

    if (!EMAIL_PATTERN.test(normalized)) {
      setLoyalty({ status: "idle" });
      setPointsInput(0);
      return;
    }

    let cancelled = false;
    setLoyalty({ status: "loading" });

    const timer = window.setTimeout(() => {
      getLoyalty(normalized)
        .then((balance) => {
          if (!cancelled) {
            setLoyalty({ status: "ready", balance: balance.points });
          }
        })
        .catch(() => {
          if (!cancelled) {
            setLoyalty({ status: "unavailable" });
          }
        });
    }, LOYALTY_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [email]);

  useEffect(() => {
    setPointsInput((current) => clampPoints(current, maxPoints));
  }, [maxPoints]);

  async function handlePay(formEvent: React.FormEvent<HTMLFormElement>) {
    formEvent.preventDefault();

    if (pending || !offer) {
      return;
    }

    setPending(true);
    setFormError(null);

    try {
      const checkout = await startCheckout(reservationId, pointsInput);
      window.location.assign(checkout.url);
    } catch (error) {
      setPending(false);
      setFormError(describeCheckoutError(error, onLapsed));

      if (
        error instanceof ApiError &&
        (error.code === "INSUFFICIENT_POINTS" ||
          error.code === "LOYALTY_UNAVAILABLE")
      ) {
        setPointsInput(0);
      }
    }
  }

  if (loadError) {
    return (
      <p role="alert" className="text-sm text-red-200">
        {loadError}
      </p>
    );
  }

  if (!offer) {
    return <p className="text-sm text-zinc-400">Wczytujemy Twoje miejsce…</p>;
  }

  const inputClass =
    "mt-2 w-full rounded-xl border border-white/10 bg-ink/60 px-4 py-3 text-sm text-white placeholder:text-zinc-600 transition-colors focus:border-secondary/60 focus:outline-none";

  return (
    <form onSubmit={handlePay} noValidate className="space-y-5 text-left">
      <p
        role="timer"
        className="rounded-xl border border-secondary/30 bg-secondary/10 px-4 py-3 text-sm text-white"
      >
        Miejsce czeka na Ciebie jeszcze{" "}
        <span className="font-mono text-base font-bold text-secondary">
          {formatCountdown(remainingMs)}
        </span>
        . Cena biletu: {formatPrice(offer.amount)}.
      </p>

      <div>
        <label
          htmlFor="offer-email"
          className="text-sm font-semibold text-white"
        >
          E-mail z zapisu (aby użyć punktów)
        </label>
        <input
          id="offer-email"
          type="email"
          autoComplete="email"
          value={email}
          disabled={pending}
          onChange={(changeEvent) => setEmail(changeEvent.target.value)}
          placeholder="np. anna@example.com"
          className={inputClass}
        />
        <p className="mt-2 text-xs text-zinc-500">
          Opcjonalnie. Bez tego zapłacisz całość kartą.
        </p>
      </div>

      {loyalty.status === "loading" ? (
        <p className="text-xs text-zinc-500">
          Sprawdzamy punkty lojalnościowe…
        </p>
      ) : null}

      {loyalty.status === "ready" && maxPoints > 0 ? (
        <div className="rounded-xl border border-secondary/20 bg-secondary/5 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label
              htmlFor="offer-points"
              className="text-sm font-semibold text-white"
            >
              Użyj punktów
            </label>
            <span className="text-xs text-zinc-400">
              Masz {formatPoints(loyalty.balance)}
            </span>
          </div>
          <div className="mt-3 flex flex-col gap-2 sm:flex-row">
            <input
              id="offer-points"
              type="number"
              min={0}
              max={maxPoints}
              step={1}
              inputMode="numeric"
              value={pointsInput}
              disabled={pending}
              onChange={(changeEvent) =>
                setPointsInput(
                  clampPoints(Number(changeEvent.target.value), maxPoints),
                )
              }
              className="w-full rounded-xl border border-white/10 bg-ink/60 px-4 py-3 text-sm text-white focus:border-secondary/60 focus:outline-none disabled:opacity-50"
            />
            <button
              type="button"
              onClick={() => setPointsInput(maxPoints)}
              disabled={pending}
              className="btn-ghost justify-center whitespace-nowrap px-4 py-3 text-xs disabled:opacity-50"
            >
              Użyj maks.
            </button>
          </div>
          <p className="mt-2 text-xs text-zinc-500">
            Maksymalnie {formatPoints(maxPoints)} (1 pkt = 1 gr).
          </p>
        </div>
      ) : null}

      {loyalty.status === "unavailable" ? (
        <p className="rounded-xl border border-white/10 bg-white/5 px-4 py-3 text-xs text-zinc-400">
          Program lojalnościowy jest chwilowo niedostępny. Możesz zapłacić
          kartą.
        </p>
      ) : null}

      {formError ? (
        <p
          role="alert"
          className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-200"
        >
          {formError}
        </p>
      ) : null}

      <button
        type="submit"
        disabled={pending}
        className="btn-primary w-full justify-center disabled:cursor-not-allowed disabled:opacity-50"
      >
        {pending
          ? "Przekierowujemy do płatności…"
          : `Zapłać ${formatPrice(cardAmountFor(offer.amount, pointsInput))}`}
      </button>
    </form>
  );
}

function describeCheckoutError(error: unknown, onLapsed: () => void): string {
  if (!(error instanceof ApiError)) {
    return "Coś poszło nie tak. Spróbuj ponownie za chwilę.";
  }

  switch (error.code) {
    case "RESERVATION_EXPIRED":
    case "RESERVATION_ALREADY_PAID":
      onLapsed();
      return "Ta rezerwacja nie jest już aktywna.";
    case "PAYMENT_UNAVAILABLE":
      return "Płatności online są chwilowo niedostępne. Spróbuj ponownie za chwilę.";
    case "INSUFFICIENT_POINTS":
      return "Saldo punktów się zmieniło. Możesz zapłacić kartą lub podać mniej punktów.";
    case "LOYALTY_UNAVAILABLE":
      return "Program lojalnościowy jest chwilowo niedostępny. Możesz zapłacić kartą.";
    case "POINTS_LIMIT_EXCEEDED":
      return "Punktami można pokryć najwyżej połowę biletu.";
    case "CHECKOUT_IN_PROGRESS":
      return "Trwa już płatność z innym podziałem punktów. Dokończ ją albo poczekaj, aż wygaśnie.";
    case "RATE_LIMITED":
      return "Zbyt wiele prób. Spróbuj ponownie za chwilę.";
    case "NETWORK_ERROR":
      return "Brak połączenia z serwerem. Sprawdź internet i spróbuj ponownie.";
    default:
      return "Nie udało się rozpocząć płatności. Spróbuj ponownie.";
  }
}
