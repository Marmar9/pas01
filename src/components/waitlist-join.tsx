"use client";

import { useEffect, useState } from "react";
import { ApiError, joinWaitlist } from "@/lib/client-api";
import {
  clearWaitlistId,
  loadWaitlistId,
  storeWaitlistId,
} from "@/lib/waitlist-storage";
import { WaitlistStatus } from "./waitlist-status";

type WaitlistJoinProps = {
  eventId: string;
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function WaitlistJoin({ eventId }: WaitlistJoinProps) {
  const [waitlistId, setWaitlistId] = useState<string | null>(null);
  const [customerName, setCustomerName] = useState("");
  const [email, setEmail] = useState("");
  const [fieldErrors, setFieldErrors] = useState<{
    customerName?: string;
    email?: string;
  }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    setWaitlistId(loadWaitlistId(eventId));
  }, [eventId]);

  async function handleSubmit(formEvent: React.FormEvent<HTMLFormElement>) {
    formEvent.preventDefault();

    if (pending) {
      return;
    }

    const errors: { customerName?: string; email?: string } = {};

    if (customerName.trim().length < 2) {
      errors.customerName = "Podaj imię i nazwisko (min. 2 znaki).";
    }
    if (!EMAIL_PATTERN.test(email.trim())) {
      errors.email = "Podaj poprawny adres e-mail.";
    }

    setFieldErrors(errors);
    setFormError(null);

    if (Object.keys(errors).length > 0) {
      return;
    }

    setPending(true);

    try {
      const result = await joinWaitlist(eventId, {
        email: email.trim(),
        customerName: customerName.trim(),
      });

      storeWaitlistId(eventId, result.waitlistId);
      setWaitlistId(result.waitlistId);
    } catch (error) {
      setFormError(describeJoinError(error));
    } finally {
      setPending(false);
    }
  }

  const inputClass =
    "mt-2 w-full rounded-xl border border-white/10 bg-ink/60 px-4 py-3 text-sm text-white placeholder:text-zinc-600 transition-colors focus:border-secondary/60 focus:outline-none";

  if (waitlistId) {
    return (
      <div className="surface-card p-6 sm:p-8">
        <WaitlistStatus
          waitlistId={waitlistId}
          onRestart={() => {
            clearWaitlistId(eventId);
            setWaitlistId(null);
          }}
        />
      </div>
    );
  }

  return (
    <form
      onSubmit={handleSubmit}
      noValidate
      className="surface-card space-y-5 p-6 sm:p-8"
    >
      <div>
        <p className="eyebrow text-secondary">Wyprzedane</p>
        <h2 className="mt-3 text-2xl font-black text-white">
          Powiadomimy Cię, gdy zwolni się miejsce
        </h2>
        <p className="mt-3 text-sm leading-relaxed text-zinc-400">
          Wszystkie miejsca są zajęte, ale nieopłacone rezerwacje wygasają.
          Zapisz się na listę oczekujących: pierwsza osoba z kolejki dostanie
          e-mail z linkiem do płatności i kilka minut na zapłatę.
        </p>
      </div>

      <div>
        <label
          htmlFor="waitlist-name"
          className="text-sm font-semibold text-white"
        >
          Imię i nazwisko
        </label>
        <input
          id="waitlist-name"
          type="text"
          autoComplete="name"
          value={customerName}
          disabled={pending}
          onChange={(changeEvent) => setCustomerName(changeEvent.target.value)}
          placeholder="np. Anna Kowalska"
          className={inputClass}
        />
        {fieldErrors.customerName ? (
          <p className="mt-2 text-xs text-red-400">
            {fieldErrors.customerName}
          </p>
        ) : null}
      </div>

      <div>
        <label
          htmlFor="waitlist-email"
          className="text-sm font-semibold text-white"
        >
          Adres e-mail
        </label>
        <input
          id="waitlist-email"
          type="email"
          autoComplete="email"
          value={email}
          disabled={pending}
          onChange={(changeEvent) => setEmail(changeEvent.target.value)}
          placeholder="np. anna@example.com"
          className={inputClass}
        />
        {fieldErrors.email ? (
          <p className="mt-2 text-xs text-red-400">{fieldErrors.email}</p>
        ) : null}
      </div>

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
        {pending ? "Zapisujemy…" : "Powiadom mnie"}
      </button>
    </form>
  );
}

function describeJoinError(error: unknown): string {
  if (!(error instanceof ApiError)) {
    return "Coś poszło nie tak. Spróbuj ponownie za chwilę.";
  }

  switch (error.code) {
    case "EVENT_NOT_SOLD_OUT":
      return "Pojawiły się wolne miejsca. Odśwież stronę i wybierz fotel.";
    case "EVENT_NOT_FOUND":
      return "Ten seans nie jest już dostępny.";
    case "VALIDATION_ERROR":
      return "Sprawdź poprawność danych w formularzu.";
    case "RATE_LIMITED":
      return "Zbyt wiele prób. Spróbuj ponownie za chwilę.";
    case "NETWORK_ERROR":
      return "Brak połączenia z serwerem. Sprawdź internet i spróbuj ponownie.";
    default:
      return "Nie udało się zapisać na listę. Spróbuj ponownie.";
  }
}
