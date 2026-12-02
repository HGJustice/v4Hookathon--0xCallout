"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useState, type ReactNode } from "react";
import { formatEther } from "viem";
import { useAccount, useBalance } from "wagmi";
import { appChain } from "@/lib/chain";
import { formatAmount, formatDateTime, formatEth, formatRelativeTime, parseEthInput } from "@/lib/format";
import { useCreateMarket } from "@/lib/markets/hooks";
import {
  DEADLINE_PRESETS,
  GAS_RESERVE,
  MIN_SEED,
  SEED_PRESETS,
  TITLE_MAX,
  TITLE_MIN,
  parseDeadlineParam,
  toDateTimeLocal,
} from "@/lib/markets/create";
import { getDeadlineProblem } from "@/lib/markets/market";
import { readClock, useNow } from "@/lib/useNow";
import { focusRing, monoLabel } from "../styles";
import ConnectPrompt from "../detail/ConnectPrompt";
import TxStatus from "../detail/TxStatus";

const DAY_MS = 86_400_000;
type Preset = "custom" | (typeof DEADLINE_PRESETS)[number]["id"];

const field =
  "w-full rounded-2xl border border-white/15 bg-transparent px-5 text-white placeholder:text-white/30 focus:border-white/50 focus:outline-none";
const choice = (selected: boolean) =>
  `h-11 rounded-full border px-4 text-sm ${focusRing} ${selected ? "border-white/60 bg-white/10 text-white" : "border-white/15 text-white/70"
  }`;

/**
 * The create-market form: a question, when it closes, and the ETH that opens the pool.
 * `?title=` and `?deadline=` prefill it (the Farcaster bot links here); nothing is ever sent
 * without the user pressing the button.
 */
export default function CreateMarketForm() {
  const params = useSearchParams();
  // Keyed on the link, so opening another prefilled link starts the form over.
  return <Form key={params.toString()} titleParam={params.get("title")} deadlineParam={params.get("deadline")} />;
}

function Form({ titleParam, deadlineParam }: { titleParam: string | null; deadlineParam: string | null }) {
  const router = useRouter();
  const { address } = useAccount();
  const balance = useBalance({ address, chainId: appChain.id });
  const create = useCreateMarket();
  const now = useNow();

  const [linkedDeadline] = useState(() => parseDeadlineParam(deadlineParam));
  const [title, setTitle] = useState(() => (titleParam ?? "").replace(/\s+/g, " ").trim().slice(0, TITLE_MAX));
  const [preset, setPreset] = useState<Preset>(linkedDeadline ? "custom" : "week");
  const [custom, setCustom] = useState(linkedDeadline ? toDateTimeLocal(linkedDeadline) : "");
  const [seed, setSeed] = useState("0.01");

  // Editing anything clears the result of the last attempt.
  const edit = <T,>(set: (value: T) => void) => (value: T) => {
    if (!create.isIdle) create.reset();
    set(value);
  };

  // The closing time at a given moment: a preset counts days from it.
  const deadlineFor = (nowMs: number) =>
    preset === "custom"
      ? custom
        ? new Date(custom)
        : null
      : new Date(nowMs + DEADLINE_PRESETS.find(({ id }) => id === preset)!.days * DAY_MS);
  // The shared clock is at most 30s old, plenty for showing it; submit() re-checks with the real time.
  const deadline = now === null ? null : deadlineFor(now);
  const deadlineProblem = deadline && now !== null ? getDeadlineProblem(deadline, new Date(now)) : null;

  const amount = parseEthInput(seed);
  const tooLow = amount !== null && amount < MIN_SEED;
  const tooMuch = amount !== null && balance.data !== undefined && amount + GAS_RESERVE > balance.data.value;
  const question = title.trim();
  const blocker =
    question.length < TITLE_MIN
      ? `The question needs at least ${TITLE_MIN} characters (${question.length} so far).`
      : !deadline
        ? "Choose when the market closes."
        : deadlineProblem
          ? "Fix the closing time above."
          : !amount
            ? "Enter an opening deposit."
            : tooLow
              ? "The deposit is below the minimum."
              : tooMuch
                ? "The deposit is more than your balance after network fees."
                : null;
  const canCreate = blocker === null && !create.isPending;
  // Only explain a disabled button while idle; a pending, failed or finished attempt has its own status.
  const showBlocker = !!address && create.isIdle && blocker !== null;
  function submit() {
    // Nothing guards the deadline on-chain, so check it against the real time, not the shared clock.
    const sentAt = readClock();
    const closes = deadlineFor(sentAt);
    if (!canCreate || !closes || getDeadlineProblem(closes, new Date(sentAt)) || !amount) return;
    create.mutate(
      { question, deadline: closes, amount },
      { onSuccess: ({ marketId }) => router.push(`/markets/${marketId}`) },
    );
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      className="mt-10 space-y-8"
    >
      <textarea
        id="market-question"
        aria-describedby="market-question-note"
        rows={3}
        maxLength={TITLE_MAX}
        value={title}
        disabled={create.isPending}
        placeholder="What's your question?"
        onChange={(event) => edit(setTitle)(event.target.value.replace(/\s*\n\s*/g, " "))}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.preventDefault();
        }}
        className={`${field} resize-none py-4 font-display text-xl leading-snug`}
      />
      <Field
        id="market-closes"
        label="Closes"
        group
        hint={
          deadline && !deadlineProblem && now !== null
            ? `${formatDateTime(deadline.getTime())} (${formatRelativeTime(deadline.getTime(), now)})`
            : undefined
        }
        error={deadlineProblem ?? undefined}
      >
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {[...DEADLINE_PRESETS, { id: "custom", label: "Pick a date" } as const].map(({ id, label }) => (
            <button
              key={id}
              type="button"
              aria-pressed={preset === id}
              disabled={create.isPending}
              onClick={() => edit(setPreset)(id)}
              className={choice(preset === id)}
            >
              {label}
            </button>
          ))}
        </div>
        {preset === "custom" && (
          <input
            type="datetime-local"
            aria-label="Closing date and time"
            value={custom}
            disabled={create.isPending}
            onChange={(event) => edit(setCustom)(event.target.value)}
            className={`${field} mt-3 h-12 [color-scheme:dark]`}
          />
        )}
      </Field>

      <Field
        id="market-deposit"
        label="Opening deposit"
        hint="The market's starting pot. It is paid out to the winning side, and you don't get shares for it."
        error={
          tooLow
            ? `The minimum is ${formatAmount(formatEther(MIN_SEED), "ETH")}.`
            : tooMuch
              ? "That's more than your balance after network fees."
              : undefined
        }
        aside={balance.data ? `Balance ${formatAmount(formatEther(balance.data.value), "ETH")}` : undefined}
      >
        <div className="relative">
          <input
            id="market-deposit"
            aria-describedby="market-deposit-note"
            inputMode="decimal"
            autoComplete="off"
            value={seed}
            disabled={create.isPending}
            onChange={(event) => {
              // Plain decimals only, up to 18 places; anything else is ignored as it's typed.
              if (/^\d*\.?\d{0,18}$/.test(event.target.value)) edit(setSeed)(event.target.value);
            }}
            className={`${field} h-14 pr-16 font-mono text-xl tabular-nums`}
          />
          <span className="pointer-events-none absolute top-1/2 right-5 -translate-y-1/2 text-white/50">ETH</span>
        </div>
        <div className="mt-3 grid grid-cols-4 gap-2">
          {SEED_PRESETS.map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={seed === value}
              disabled={create.isPending}
              onClick={() => edit(setSeed)(value)}
              className={`${choice(seed === value)} font-mono`}
            >
              {value}
            </button>
          ))}
        </div>
      </Field>

      <div>
        {address ? (
          <button
            type="submit"
            disabled={!canCreate}
            aria-describedby={showBlocker ? "create-blocker" : undefined}
            className={`h-12 w-full rounded-full bg-brand font-medium text-black disabled:cursor-not-allowed disabled:opacity-40 ${focusRing}`}
          >
            {create.isPending ? "Creating market…" : "Create market"}
          </button>
        ) : (
          <ConnectPrompt>Sign in to create a market.</ConnectPrompt>
        )}
        <div className="mt-3 min-h-5">
          {showBlocker ? (
            <p id="create-blocker" className="text-sm text-white/50">
              {blocker}
            </p>
          ) : (
            <TxStatus
              isPending={create.isPending}
              isSuccess={create.isSuccess}
              error={create.error}
              hash={create.hash}
              success="Market created."
            />
          )}
        </div>
      </div>
    </form>
  );
}

/** A labelled form field with a hint (or an error) underneath and an optional note on the right. */
function Field({
  id,
  label,
  hint,
  error,
  aside,
  group,
  children,
  className
}: {
  /** The control's id (or, for a group, the group's); its hint and error get `${id}-note`. */
  id: string;
  label: string;
  hint?: string;
  error?: string;
  aside?: string;
  /** The content is several buttons rather than one input, so the label is a group heading (no `aside`). */
  group?: boolean;
  children: ReactNode;
  className?: string
}) {
  const note = `${id}-note`;
  const message = (
    <p id={note} role={error ? "alert" : undefined} className={`mt-2 min-h-5 text-sm ${error ? "text-red-300" : "text-white/50"}`}>
      {error ?? hint}
    </p>
  );
  // A group's heading has to be the fieldset's own <legend>, so it takes no side note.
  if (group) {
    return (
      <fieldset aria-describedby={note}>
        <legend className={`${monoLabel} mb-2`}>{label}</legend>
        {children}
        {message}
      </fieldset>
    );
  }
  return (
    <div>
      <div className={`${className} mb-2 flex items-baseline justify-between gap-4`}>
        <label htmlFor={id} className={monoLabel}>
          {label}
        </label>
        {aside && <span className="text-xs text-white/50">{aside}</span>}
      </div>
      {children}
      {message}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className="text-white/60">{label}</dt>
      <dd className="font-mono tabular-nums">{value}</dd>
    </div>
  );
}
