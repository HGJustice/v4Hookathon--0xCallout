import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import EscrowDetail, { EscrowSkeleton } from "@/components/markets/escrow/EscrowDetail";

export const metadata: Metadata = {
  title: "Accept a debate | 0xCallOut",
  description: "Take a side and open a live prediction market.",
};

export default function EscrowPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<EscrowSkeleton />}>
      {params.then(({ id }) => {
        if (!/^[1-9]\d{0,17}$/.test(id)) notFound();
        return <EscrowDetail id={id} />;
      })}
    </Suspense>
  );
}
