"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ApiError,
  getWaitlist,
  leaveWaitlist,
  type WaitlistState,
} from "@/lib/client-api";
import { OfferPayment } from "./offer-payment";

type WaitlistStatusProps = {
  waitlistId: string;
  onRestart?: () => void;
};

type ViewState =
  | { status: "loading" }
  | { status: "missing" }
  | { status: "error"; message: string }
  | { status: "ready"; entry: WaitlistState };

const POLL_INTERVAL_MS = 5000;
const TERMINAL = new Set(["done", "missed", "left"]);

export function WaitlistStatus({ waitlistId, onRestart }: WaitlistStatusProps) {
  const [view, setView] = useState<ViewState>({ status: "loading" });
  const [leaving, setLeaving] = useState(false);
  const [leaveError, setLeaveError] = useState<string | null>(null);
  const stopped = useRef(false);

  const refresh = useCallback(async () => {
    try {
      const entry = await getWaitlist(waitlistId);

      if (!stopped.current) {
        setView({ status: "ready", entry });
      }

      return entry;
    } catch (error) {
      if (stopped.current) {
        return null;
      }

      if (error instanceof ApiError && error.code === "WAITLIST_NOT_FOUND") {
        setView({ status: "missing" });
        return null;
      }

      setView((current) =>
        current.status === "ready"
          ? current
          : {
              status: "error",
              message: "Nie udało się sprawdzić Twojego miejsca w kolejce.",
            },
      );
      return null;
    }
  }, [waitlistId]);

  useEffect(() => {
    stopped.current = false;
    let timer: number | undefined;

    const poll = async () => {
      const entry = await refresh();

      if (stopped.current || (entry && TERMINAL.has(entry.status))) {
        return;
      }

      timer = window.setTimeout(poll, POLL_INTERVAL_MS);
    };

    void poll();

    return () => {
      stopped.current = true;
      window.clearTimeout(timer);
    };
  }, [refresh]);

  async function handleLeave() {
    if (leaving) {
      return;
    }

    setLeaving(true);
    setLeaveError(null);

    try {
      await leaveWaitlist(waitlistId);
      await refresh();
    } catch (error) {
      setLeaveError(
        error instanceof ApiError && error.code === "WAITLIST_ALREADY_DONE"
          ? "Bilet został już kupiony, więc nie można się wypisać."
          : "Nie udało się wypisać z listy. Spróbuj ponownie.",
      );
    } finally {
      setLeaving(false);
    }
  }

  const leaveButton = (
    <button
      type="button"
      onClick={() => void handleLeave()}
      disabled={leaving}
      className="btn-ghost justify-center disabled:cursor-not-allowed disabled:opacity-50"
    >
      {leaving ? "Wypisujemy…" : "Wypisz mnie"}
    </button>
  );

  if (view.status === "loading") {
    return (
      <p className="text-sm text-zinc-400">
        Sprawdzamy Twoje miejsce w kolejce…
      </p>
    );
  }

  if (view.status === "missing") {
    return (
      <p role="alert" className="text-sm text-red-200">
        Nie znaleźliśmy tego zapisu na listę oczekujących.
      </p>
    );
  }

  if (view.status === "error") {
    return (
      <div className="space-y-3">
        <p role="alert" className="text-sm text-red-200">
          {view.message}
        </p>
        <button
          type="button"
          onClick={() => void refresh()}
          className="btn-primary"
        >
          Spróbuj ponownie
        </button>
      </div>
    );
  }

  const { entry } = view;

  return (
    <div className="space-y-5">
      {entry.status === "waiting" ? (
        <>
          <div>
            <p className="eyebrow text-secondary">Lista oczekujących</p>
            <h2 className="mt-3 text-2xl font-black text-white">
              Twoje miejsce w kolejce: {entry.position}
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-zinc-400">
              Gdy zwolni się fotel, wyślemy Ci e-mail z linkiem do płatności.
              Miejsce będzie na Ciebie czekać, a jeśli go nie opłacisz,
              przejdzie do następnej osoby. Ta strona odświeża się sama.
            </p>
          </div>
          {leaveButton}
        </>
      ) : null}

      {entry.status === "offered" && entry.reservationId ? (
        <>
          <div>
            <p className="eyebrow text-secondary">Zwolniło się miejsce</p>
            <h2 className="mt-3 text-2xl font-black text-white">
              Miejsce czeka na Ciebie
            </h2>
          </div>
          <OfferPayment
            reservationId={entry.reservationId}
            onLapsed={() => void refresh()}
          />
          {leaveButton}
        </>
      ) : null}

      {entry.status === "done" ? (
        <div>
          <p className="eyebrow text-secondary">Gotowe</p>
          <h2 className="mt-3 text-2xl font-black text-white">
            Bilet został opłacony
          </h2>
          {entry.reservationId ? (
            <Link
              href={`/reservations/${encodeURIComponent(entry.reservationId)}/payment/success`}
              className="btn-primary mt-5 inline-flex"
            >
              Zobacz bilet
            </Link>
          ) : null}
        </div>
      ) : null}

      {entry.status === "missed" ? (
        <div>
          <p className="eyebrow text-secondary">Miejsce przepadło</p>
          <h2 className="mt-3 text-2xl font-black text-white">
            Nie zdążyliśmy dla Ciebie zarezerwować miejsca
          </h2>
          <p className="mt-3 text-sm leading-relaxed text-zinc-400">
            Czas na płatność minął albo wiadomość do Ciebie nie dotarła, więc
            miejsce trafiło do kolejnej osoby.
          </p>
          {onRestart ? (
            <button
              type="button"
              onClick={onRestart}
              className="btn-primary mt-5"
            >
              Zapisz się ponownie
            </button>
          ) : null}
        </div>
      ) : null}

      {entry.status === "left" ? (
        <div>
          <p className="eyebrow text-secondary">Wypisano</p>
          <h2 className="mt-3 text-2xl font-black text-white">
            Nie jesteś już na liście oczekujących
          </h2>
          {onRestart ? (
            <button
              type="button"
              onClick={onRestart}
              className="btn-primary mt-5"
            >
              Zapisz się ponownie
            </button>
          ) : null}
        </div>
      ) : null}

      {leaveError ? (
        <p role="alert" className="text-sm text-red-200">
          {leaveError}
        </p>
      ) : null}
    </div>
  );
}
