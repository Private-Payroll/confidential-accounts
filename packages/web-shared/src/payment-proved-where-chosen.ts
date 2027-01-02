/** Where each payment of one act is proved, and how one that a proof server does not prove comes back to this device. */
import { RefusedBecause } from 'vaults-core/core/refused-because.js';
import {
  type CompanyProver,
  HOSTED_PROVERS,
  type HostedProver,
  provingServiceNamed
} from 'vaults-core/midnight/company-prover-record.js';

import {
  PROOF_NOT_TAKEN,
  proofWasRefused,
  refusedBeforeSending,
  refusedForItsProof,
  saysNothingWasSent
} from './hand-over.js';
import { PersonPaidAlready } from './line-paid-here.js';
import {
  ProofServerFailed,
  type ProofServerFailure,
  proofServerFailureOf,
  serverNotAsked,
  wasSentNothing
} from './proof-server-failed.js';
import { PaymentLandedUnrecorded } from './vault-payment-in-flight.js';
import type { ProverNamed } from './vault-payout-asks.js';

/** On this device, or at a service by the name people know it by; `at` is null for one no longer offered on this network. */
type WhereProved =
  { readonly on: 'device' } | { readonly on: 'service'; readonly name: string; readonly at: string | null };

/** Which choice counts for a payment: this device when the person says so, else the company's choice, else this device. */
export const whereProved = (
  onThisDevice: boolean,
  chosen: CompanyProver | null,
  network: string,
  hosted: readonly HostedProver[] = HOSTED_PROVERS
): WhereProved => {
  if (onThisDevice || chosen === null || chosen.prover === 'device') return { on: 'device' };
  return { on: 'service', ...provingServiceNamed(chosen, network, hosted) };
};

/** Why a service did not prove a payment, as the person is asked about it. */
export interface NotProvedThere {
  readonly service: string;
  readonly why: ProofServerFailure;
}

const WHAT_IT_DID: Readonly<Record<ProofServerFailure, string>> = {
  'not-answering': 'did not answer and was sent nothing',
  'not-sent': 'was sent nothing, as this device was not ready in time',
  'answered-otherwise': 'was sent the payment and answered without a proof',
  'no-proof': 'was asked to prove the payment and gave no proof'
};

/** A payment its service did not prove and the person did not have proved on this device, which sent nothing of it. */
export class NotProvedHere extends RefusedBecause {
  constructor(
    readonly failed: NotProvedThere,
    options?: ErrorOptions
  ) {
    const { service, why } = failed;
    super(
      `${service} ${WHAT_IT_DID[why]}, and you chose not to prove the payment on this device.`,
      'This device sent nothing.',
      options
    );
    this.name = 'NotProvedHere';
  }
}

/** The payment is made again from the beginning, on this device. `madeAgainHere` is what makes it. */
class AgainOnThisDevice extends Error {
  constructor() {
    super('this payment is to be proved on this device, and was not made again. Nothing was sent. Pay again.');
    this.name = 'AgainOnThisDevice';
  }
}

/**
 * Makes the payment of the line `leaf` with `pay`, and again from the start when it must be proved here after all. A
 * service counts as holding it until `isPaid` says paid, from what `pay` returned, or a coin alone.
 */
export const madeAgainHere = async <T>(
  proving: Pick<PaymentsProving, 'holds' | 'landed'> | undefined,
  leaf: string | undefined,
  pay: () => Promise<T>,
  isPaid: (paid?: T) => Promise<boolean> = async () => true
): Promise<T> => {
  const overOncePaid = async (paid?: T): Promise<void> => {
    if (leaf !== undefined && proving?.holds(leaf) === true && (await isPaid(paid))) proving.landed(leaf);
  };
  for (;;) {
    try {
      const paid = await pay();
      await overOncePaid(paid);
      return paid;
    } catch (e) {
      if (e instanceof PersonPaidAlready) proving?.landed(e.leaf);
      if (e instanceof PaymentLandedUnrecorded) await overOncePaid();
      if (!(e instanceof AgainOnThisDevice)) throw e;
    }
  }
};

/**
 * Sends the payment of the line `leaf` with `send`. Once this wallet has sent it itself, a payment that a service also
 * holds is no longer counted as one only the service could send.
 */
export const sentHere = async (
  proving: Pick<PaymentsProving, 'sending'> | undefined,
  leaf: string | undefined,
  send: () => Promise<void>
): Promise<void> => {
  const notSent = leaf === undefined ? undefined : proving?.sending(leaf);
  try {
    await send();
  } catch (e) {
    if (saysNothingWasSent(e)) notSent?.();
    throw e;
  }
};

/** What stopped a payment's send: where a server had proved it, at `provedAt`, a refused proof points at the page's own box. */
export const badProofPointedOn = (e: unknown, provedAt: string | undefined): unknown =>
  provedAt === undefined || !proofWasRefused(e)
    ? e
    : refusedForItsProof(
        refusedBeforeSending(
          new Error(`${PROOF_NOT_TAKEN}. Tick "Prove on this device this time" and pay again.`, { cause: e })
        )
      );

/** What an act decides where its payments are proved with. */
export interface ProvingDoors {
  /** Whether the person said this act's payments are proved on this device. */
  readonly onThisDevice: boolean;
  /** The company's choice read now, or null when none is in force. */
  readonly chosen: () => Promise<CompanyProver | null>;
  readonly network: string;
  /** Why nothing at an address answers as a proof server, or null when it does; absent, every payment is proved here. */
  readonly answers?: (at: string, signal: AbortSignal) => Promise<string | null>;
  /** Asks the person whether to prove on this device instead. */
  readonly ask: (failed: NotProvedThere) => Promise<boolean>;
  /** Names the service that is proving, and null when it is over. */
  readonly working?: (service: string | null) => void;
  /** Says how many payments a service could still send that this wallet has not sent itself; null when it holds none. */
  readonly heldByAService?: (notSentHere: number | null) => void;
  /** Aborted when the person stops the act: a service at work is asked nothing more. */
  readonly signal: AbortSignal;
}

/** One payment to be proved: what is written down of it, and how it is built and proved. */
interface ToProve<T> {
  /** The person's line in the approved round, which no other payment has. */
  readonly leaf: string;
  /** The commitment of the vault's secret the payment is made with, as the chain names it; absent for a public payment. */
  readonly secret?: string | undefined;
  /** Writes the payment down: before a service is asked, since it could send it itself, and once built on this device. */
  readonly writtenDown?: () => Promise<void>;
  readonly build: (prover?: ProverNamed, stop?: AbortSignal) => Promise<T>;
  /** Refuses what was built when it is not the payment asked for. */
  readonly checked?: (built: T) => void;
}

/** Where the payments of one act are proved. */
export interface PaymentsProving {
  /** Whether the person said this device: before the act, or when a service failed in it. */
  readonly onThisDevice: () => boolean;
  /** Whether a service was given the payment of a line and it is not seen paid. */
  readonly holds: (leaf: string) => boolean;
  /** Says that a line's payment, proved by a service in an earlier act, is taken up again: that service still holds it. */
  readonly takenUp: (leaf: string) => void;
  /** Says that a line is paid, so no service can send its payment any more. */
  readonly landed: (leaf: string) => void;
  /** Says that this wallet hands a line's payment over itself; what it answers takes that back when nothing was sent. */
  readonly sending: (leaf: string) => () => void;
  /** Builds and proves a payment where it is chosen; `provedAt` names the service that proved it. */
  readonly proved: <T>(payment: ToProve<T>) => Promise<{ readonly built: T; readonly provedAt?: string }>;
}

const provedHere = async <T>({ build, checked, writtenDown }: ToProve<T>): Promise<{ readonly built: T }> => {
  const built = await build();
  checked?.(built);
  await writtenDown?.();
  return { built };
};

/** Every payment proved on this device, for an act that reads no choice. */
export const PROVED_HERE: PaymentsProving = Object.freeze({
  onThisDevice: () => false,
  holds: () => false,
  takenUp: () => undefined,
  landed: () => undefined,
  sending: () => () => undefined,
  proved: provedHere
});

/**
 * Where one act's payments are proved. The company's choice is read with its first payment, and again when a vault's secret
 * is another than it was read with, so a new secret never goes to a service turned off since.
 */
export const paymentsProving = (doors: ProvingDoors): PaymentsProving => {
  const { answers } = doors;
  let here = doors.onThisDevice || answers === undefined;
  /* The lines a service was given and could still send, by leaf, and whether this wallet sent each one's payment itself. */
  const held = new Map<string, { readonly sentHere: boolean }>();
  const nowHeld = (leaf: string, now: { readonly sentHere: boolean } | undefined): void => {
    if (now === undefined) held.delete(leaf.toLowerCase());
    else held.set(leaf.toLowerCase(), now);
    doors.heldByAService?.(held.size === 0 ? null : [...held.values()].filter((line) => !line.sentHere).length);
  };
  const heldAs = (leaf: string) => held.get(leaf.toLowerCase());
  let read: { readonly secret: string | undefined; readonly where: WhereProved } | null = null;
  let answered: string | null = null;
  const whereFor = async (secret: string | undefined): Promise<WhereProved> => {
    if (here) return { on: 'device' };
    if (read === null || read.secret !== secret)
      read = { secret, where: whereProved(false, await doors.chosen(), doors.network) };
    return read.where;
  };
  /* Asked at the first payment a service is to prove, before anything of it is written down or sent. */
  const askedFirst = async (at: string | null): Promise<string> => {
    if (at !== null && at === answered) return at;
    const silent = at === null ? 'it is not offered on this network' : ((await answers?.(at, doors.signal)) ?? null);
    if (at === null || silent !== null)
      throw new ProofServerFailed('not-answering', { cause: new Error(silent ?? undefined) });
    answered = at;
    return at;
  };
  const provedThere = async <T>(at: string, service: string, { leaf, build, checked, writtenDown }: ToProve<T>) => {
    await writtenDown?.();
    doors.working?.(service);
    const before = heldAs(leaf);
    nowHeld(leaf, before ?? { sentHere: false });
    try {
      const built = await build({ at }, doors.signal);
      checked?.(built);
      return { built, provedAt: at };
    } catch (e) {
      if (wasSentNothing(proofServerFailureOf(e)) || serverNotAsked(e)) nowHeld(leaf, before);
      throw e;
    } finally {
      doors.working?.(null);
    }
  };
  return {
    onThisDevice: () => here,
    holds: (leaf) => heldAs(leaf) !== undefined,
    takenUp: (leaf) => nowHeld(leaf, heldAs(leaf) ?? { sentHere: false }),
    landed: (leaf) => nowHeld(leaf, undefined),
    sending: (leaf) => {
      const before = heldAs(leaf);
      if (before === undefined) return () => undefined;
      nowHeld(leaf, { sentHere: true });
      return () => nowHeld(leaf, before);
    },
    proved: async (payment) => {
      const where = await whereFor(payment.secret);
      if (where.on === 'device') return provedHere(payment);
      try {
        return await provedThere(await askedFirst(where.at), where.name, payment);
      } catch (e) {
        const why = proofServerFailureOf(e);
        if (why === null) throw e;
        const failed = { service: where.name, why };
        if (!(await doors.ask(failed))) throw new NotProvedHere(failed, { cause: e });
        here = true;
        throw new AgainOnThisDevice();
      }
    }
  };
};
