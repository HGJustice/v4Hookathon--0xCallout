"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { formatEther, isAddressEqual, parseEther, zeroAddress } from "viem";
import { useAccount, useBalance } from "wagmi";
import { appChain } from "@/lib/chain";
import ConnectPrompt from "@/components/markets/detail/ConnectPrompt";
import TxStatus from "@/components/markets/detail/TxStatus";
import Card from "@/components/markets/detail/Card";
import Notice from "@/components/markets/Notice";
import { getErrorMessage } from "@/lib/contracts/errors";
import { marketplaceFactory } from "@/lib/contracts/marketplaceFactory";
import { formatAmount, formatDateTime, formatEth, shortAddress } from "@/lib/format";
import { FEES } from "@/lib/protocol";
import { useAcceptEscrowMarket, useEscrowLiveMarketId, useEscrowMarket } from "@/lib/markets/hooks";
import { EscrowStatus, type EscrowMarketData, Outcome, type Side } from "@/lib/markets/market";
import { useNow } from "@/lib/useNow";
import { focusRing, monoLabel } from "@/components/markets/styles";
import SidePicker from "@/components/markets/detail/SidePicker";
import { ArrowRight, Clock, Eth, User } from "@/components/icons";

const SEED_AMOUNT = parseEther(FEES.escrowSeed);
const explorer = appChain.blockExplorers.default;

export default function EscrowDetail({ id }: { id: string }) {
  const escrowQuery = useEscrowMarket(BigInt(id));
  const now = useNow();

  if (escrowQuery.isPending || now === null) return <EscrowSkeleton />;
  if (escrowQuery.isError) {
    return (
      <Notice title="Couldn't load this debate" role="alert">
        <p>{getErrorMessage(escrowQuery.error)}</p>
        {marketplaceFactory && (
          <button type="button" onClick={() => escrowQuery.refetch()} className="mt-6 h-11 rounded-full border border-white/15 px-6 text-white transition-colors hover:border-white/40">
            Try again
          </button>
        )}
      </Notice>
    );
  }
  if (!escrowQuery.data) {
    return <Notice title="No debate here"><p>Escrow #{id} doesn&apos;t exist. <Link className="underline underline-offset-4 hover:text-brand" href="/markets">Browse markets</Link></p></Notice>;
  }
  return <EscrowContent escrow={escrowQuery.data} id={id} now={now} />;
}

function EscrowContent({ escrow, id, now }: { escrow: EscrowMarketData; id: string; now: number }) {
  const { address } = useAccount();
  const balance = useBalance({ address, chainId: appChain.id });
  const accept = useAcceptEscrowMarket();
  const liveMarket = useEscrowLiveMarketId(escrow);
  const isFirst = isAddressEqual(escrow.user1, zeroAddress);
  const closed = escrow.status === EscrowStatus.Closed;
  const firstSide: Side | null = isFirst ? null : escrow.user1Decision ? Outcome.Yes : Outcome.No;
  const requiredValue = escrow.betAmount + (isFirst ? SEED_AMOUNT : 0n);
  const expired = BigInt(Math.floor(now / 1000)) >= escrow.escrowExpiry;
  const liveMarketId = accept.data?.marketId ?? liveMarket.data;
  const [side, setSide] = useState<Side | null>(null);

  useEffect(() => {
    document.title = `${escrow.title} | 0xCallOut`;
  }, [escrow.title]);

  const chosenSide = isFirst ? side : firstSide === Outcome.Yes ? Outcome.No : Outcome.Yes;
  const shortBalance = balance.data?.value;
  const insufficientBalance = shortBalance !== undefined && shortBalance < requiredValue;
  const busy = accept.isPending;
  const canAccept = !!address && chosenSide !== null && !expired && !closed && !busy && !insufficientBalance;

  function submit() {
    if (!canAccept || chosenSide === null) return;
    accept.mutate({ escrowId: escrow.eMarketplaceID, decision: chosenSide === Outcome.Yes, value: requiredValue });
  }

  if (closed) {
    return (
      <div className="mx-auto w-full max-w-[720px]">
        <EscrowHeader escrow={escrow} id={id} />
        <Card className="mt-8">
          <div className="flex size-12 items-center justify-center rounded-2xl border border-yes/30 bg-yes/10 text-yes"><ArrowRight className="size-5 -rotate-45" /></div>
          <h2 className="mt-5 font-display text-2xl font-semibold tracking-tight">The debate is live</h2>
          <p className="mt-2 text-sm leading-6 text-white/60">Both sides are in. The public market is open for anyone to trade.</p>
          {liveMarketId !== null && liveMarketId !== undefined ? (
            <Link href={`/markets/${liveMarketId.toString()}`} className={`mt-6 inline-flex h-12 w-full items-center justify-center gap-2 rounded-full bg-white font-medium text-black transition hover:bg-white/85 ${focusRing}`}>
              Go to live market <ArrowRight className="size-4" />
            </Link>
          ) : (
            liveMarket.isPending ? (
              <p role="status" className="mt-6 text-sm text-white/55">Finding the live market…</p>
            ) : (
              <p role="status" className="mt-6 text-sm text-white/55">
                The escrow is filled, but its market ID could not be matched uniquely. <Link href="/markets" className="underline underline-offset-4 hover:text-white">Browse live markets</Link>.
              </p>
            )
          )}
          <TxStatus isPending={accept.isPending} isSuccess={accept.isSuccess} error={accept.error} hash={accept.hash} success="Market opened." />
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-[720px]">
      <EscrowHeader escrow={escrow} id={id} />
      <Card className="mt-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className={monoLabel}>{isFirst ? "OPEN CHALLENGE" : "ONE SIDE TAKEN"}</p>
            <h2 className="mt-2 font-display text-2xl font-semibold tracking-tight">{isFirst ? "Choose your side" : "Take the other side"}</h2>
          </div>
          <span className={`inline-flex h-8 items-center rounded-full border px-3 text-xs font-medium ${isFirst ? "border-yes/40 text-yes" : "border-white/20 text-white/75"}`}>
            {isFirst ? "Awaiting first acceptor" : `${firstSide === Outcome.Yes ? "YES" : "NO"} taken`}
          </span>
        </div>

        {!isFirst && (
          <div className="mt-5 flex items-center justify-between rounded-2xl border border-white/10 bg-white/[0.025] px-4 py-3 text-sm">
            <span className="text-white/55">First acceptor</span>
            <a href={`${explorer.url}/address/${escrow.user1}`} target="_blank" rel="noreferrer" className={`rounded font-mono text-white/80 hover:text-white ${focusRing}`}>
              {shortAddress(escrow.user1)}
            </a>
          </div>
        )}

        <div className="mt-6">
          {isFirst ? (
            <SidePicker value={side} onChange={(next) => { if (!accept.isIdle) accept.reset(); setSide(next); }} label="Choose YES or NO" disabled={busy || expired} />
          ) : (
            <div className="grid grid-cols-2 gap-2" aria-label="Your side">
              <div className={`flex h-11 items-center justify-center rounded-full border font-medium ${chosenSide === Outcome.Yes ? "border-yes bg-yes/15 text-yes" : "border-white/10 text-white/30"}`}>YES</div>
              <div className={`flex h-11 items-center justify-center rounded-full border font-medium ${chosenSide === Outcome.No ? "border-no bg-no/15 text-no" : "border-white/10 text-white/30"}`}>NO</div>
            </div>
          )}
        </div>

        <dl className="mt-6 divide-y divide-white/10 border-t border-white/10 text-sm">
          <Row label="Your stake" value={formatEth(escrow.betAmount)} />
          {isFirst && <Row label="Market seed" value={`${formatEth(SEED_AMOUNT)} · added once`} />}
          <Row label="You pay" value={formatEth(requiredValue)} strong />
          <Row label="Market deadline" value={formatDateTime(Number(escrow.deadline) * 1000)} />
          <Row label="Accept by" value={formatDateTime(Number(escrow.escrowExpiry) * 1000)} />
          {shortBalance !== undefined && <Row label="Wallet balance" value={formatAmount(formatEther(shortBalance), "ETH")} />}
        </dl>

        <div className="mt-6">
          {address ? (
            <button type="button" disabled={!canAccept} onClick={submit} className={`h-12 w-full rounded-full font-medium text-black transition active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-40 ${chosenSide === Outcome.No ? "bg-no hover:brightness-110" : "bg-yes hover:brightness-110"} ${focusRing}`}>
              {busy ? (accept.hash ? "Opening market…" : "Confirm in wallet…") : expired ? "Acceptance window ended" : chosenSide ? `Accept ${chosenSide === Outcome.Yes ? "YES" : "NO"}` : "Choose a side to continue"}
            </button>
          ) : <ConnectPrompt>Connect a wallet to accept this debate.</ConnectPrompt>}
          {insufficientBalance && <p role="alert" className="mt-3 text-sm text-red-300">Your wallet balance is below the required stake.</p>}
          {expired && !closed && <p role="status" className="mt-3 text-sm text-white/55">The one day acceptance window has ended.</p>}
          <div className="mt-3 min-h-5">
            <TxStatus isPending={accept.isPending} isSuccess={accept.isSuccess} error={accept.error} hash={accept.hash} success="Accepted. The market is opening…" />
          </div>
        </div>
      </Card>
      <p className="mt-5 text-center text-xs leading-5 text-white/40">Accepting locks your stake on-chain. When both sides join, the public market opens and anyone can trade.</p>
    </div>
  );
}

function EscrowHeader({ escrow, id }: { escrow: EscrowMarketData; id: string }) {
  const firstSide = escrow.user1Decision ? "YES" : "NO";
  return (
    <header>
      <div className="flex items-center justify-between gap-4">
        <Link href="/markets" className={`inline-flex items-center gap-2 rounded text-sm text-white/60 transition-colors hover:text-white ${focusRing}`}><ArrowRight className="size-4 rotate-180" /> All markets</Link>
        <span className="font-mono text-xs text-white/40">ESCROW #{id}</span>
      </div>
      <h1 className="mt-6 text-balance font-display text-3xl leading-tight font-semibold tracking-tight text-white sm:text-4xl">{escrow.title}</h1>
      <dl className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-white/65">
        <div className="flex items-center gap-1.5"><dt className="sr-only">Status</dt><dd className={`inline-flex h-7 items-center rounded-full border px-3 font-medium ${escrow.status === EscrowStatus.Closed ? "border-yes/50 text-yes" : "border-white/20 text-white/80"}`}>{escrow.status === EscrowStatus.Closed ? "Live" : "Open"}</dd></div>
        {!isAddressEqual(escrow.user1, zeroAddress) && <div className="flex items-center gap-1.5"><User /><dt className="sr-only">First acceptor</dt><dd className="font-mono">{shortAddress(escrow.user1)} · {firstSide}</dd></div>}
        <div className="flex items-center gap-1.5"><Eth /><dt className="sr-only">Stake per side</dt><dd className="font-mono tabular-nums">{formatEth(escrow.betAmount)} each</dd></div>
        <div className="flex items-center gap-1.5"><Clock /><dt className="sr-only">Market deadline</dt><dd>{formatDateTime(Number(escrow.deadline) * 1000)}</dd></div>
      </dl>
    </header>
  );
}

function Row({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return <div className="flex items-center justify-between gap-5 py-3.5"><dt className="text-white/55">{label}</dt><dd className={`text-right font-mono tabular-nums ${strong ? "font-semibold text-white" : "text-white/80"}`}>{value}</dd></div>;
}

export function EscrowSkeleton() {
  return <div aria-busy="true" aria-label="Loading debate" className="mx-auto w-full max-w-[720px]"><div className="h-8 w-28 animate-pulse rounded-full bg-white/[0.06]" /><div className="mt-7 h-20 animate-pulse rounded-2xl bg-white/[0.06]" /><div className="mt-8 h-[420px] animate-pulse rounded-3xl border border-white/10 bg-white/[0.03]" /></div>;
}
