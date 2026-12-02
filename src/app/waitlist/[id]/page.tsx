import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { StateCard } from "@/components/state-card";
import { WaitlistStatus } from "@/components/waitlist-status";

export const metadata: Metadata = {
  title: "Lista oczekujących — Technikino",
};

async function WaitlistFromParams({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  return (
    <div className="mx-auto mt-8 max-w-2xl">
      <div className="surface-card p-6 sm:p-8">
        <WaitlistStatus waitlistId={id} />
      </div>
    </div>
  );
}

export default function WaitlistPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return (
    <div className="min-h-dvh bg-ink pb-24 pt-28 sm:pt-32">
      <div className="container-page">
        <Link
          href="/"
          className="inline-flex items-center gap-2 text-sm font-semibold text-zinc-400 transition-colors hover:text-white"
        >
          Repertuar
        </Link>
        <Suspense
          fallback={
            <StateCard
              icon="spinner"
              title="Sprawdzamy Twoje miejsce"
              description="Za chwilę pokażemy stan listy oczekujących."
            />
          }
        >
          <WaitlistFromParams params={params} />
        </Suspense>
      </div>
    </div>
  );
}
