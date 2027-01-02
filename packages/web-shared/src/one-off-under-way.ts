/** A one-off payment this seat already wrote down or raised, found again so that a second try carries on with it. */
import { sha256 } from '@noble/hashes/sha2.js';
import type { RecordsOfOne } from 'midnight-identity/store';
import { keyOf, type KeysHeld } from 'vaults-core/core/company-key.js';
import {
  canonical,
  type Hex,
  parseCanonical,
  type Sealed,
  signingPublicKeyOf,
  toHex,
  unseal,
  utf8
} from 'vaults-core/core/crypto.js';
import {
  ONE_OFF_WINDOW_CAP_SECONDS,
  proposalFilingRefusal,
  RAISE_WINDOW_SECONDS,
  raiseByOf,
  raiseMayStillLandAt,
  TRANSFER
} from 'vaults-core/core/proposal-filing.js';
import { openRecord } from 'vaults-core/core/sealed-records.js';
import type { SealedProposal } from 'vaults-core/core/types.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import type { OneOffOpened } from 'vaults-core/midnight/one-off-record.js';

import type { RoundOnChain } from './governed-call-builder.js';
import { refusedBeforeSending } from './hand-over.js';
import { type InFlightOpener, type KeptOnThisDevice, sealedOnThisDevice } from './in-flight-on-this-device.js';
import { LegNotRaisedHere } from './leg-raise-doors.js';
import { type OneOffBelieved, oneOffRaisedByHere, type OneOffsHere } from './one-off-here.js';
import { closedAsPaid } from './proposal-standing-here.js';
import { type CompanyRecordsHere, proposalsListedHere } from './run-rebuilt-here.js';
import { timeShown } from './vault-step-reads.js';

/** The one-off found under way: the chain holds its proposal, or its raise may still reach the chain. */
export interface OneOffUnderWay {
  readonly on: 'held' | 'not-yet';
  readonly proposal: SealedProposal;
  readonly oneOff: OneOffOpened;
}

/** What finding one needs of this device: its records, the seat's own signing secret, and the chain's time in milliseconds. */
interface OneOffUnderWayDoors {
  readonly accountId: string;
  readonly records: CompanyRecordsHere & { readonly oneOffs: OneOffsHere };
  readonly material: { readonly signingSecret: string };
  readonly chainTime: () => Promise<number>;
  /** Where this browser keeps which proposal it raised each payment as, so no service can hide that it did. */
  readonly raised: OneOffsRaised;
}

/** Which proposal this browser raised a one-off payment as, kept from before anything of it is filed. */
export interface OneOffRaisedHere {
  readonly id: string;
  readonly chainId: string;
  readonly createdAt: string;
  /** When its window ends, whole seconds as digits: past it the chain neither charges nor pays it. */
  readonly closesAt: string;
  /**
   * Set when the raise has not left this device. It is written before anything is filed, and removed before a payer or
   * the chain is asked. When absent, the raise may have left.
   */
  readonly notLeft?: true;
}

/** One proposal per payment on this device, by what it pays (`slotOfAPayment`). */
export type OneOffsRaised = KeptOnThisDevice<OneOffRaisedHere>;

/** Where this device keeps which proposal this person raised each payment as, until its window has ended. */
export const oneOffsRaised = (records: RecordsOfOne, me: InFlightOpener): OneOffsRaised =>
  sealedOnThisDevice<OneOffRaisedHere>(records, me, 'one-off', (raised) => Number(raised.closesAt) * 1000);

/** Where the proposal a payment was raised as is kept: one place for the same money, address and reason. */
export const slotOfAPayment = (o: OneOffOpened): Hex =>
  toHex(
    sha256(utf8(canonical([o.vault, o.asset, o.amount.toString(), o.payee.address, o.payee.network, o.reason])))
  ) as Hex;

const cannotTell = (why: string): LegNotRaisedHere =>
  new LegNotRaisedHere(
    `this wallet cannot tell whether you already raised this payment: ${why.replace(/\.$/u, '')}. ` +
      'Nothing was filed or sent. Press Pay again in a minute'
  );

/** The payment was made already and its window has not ended, so another like it is raised only for another reason. */
export class OneOffPaidAlready extends LegNotRaisedHere {
  constructor(
    readonly proposal: string,
    until: bigint
  ) {
    super(
      `You already made this payment, as ${proposal}: the network shows it was paid. To make a second payment like it ` +
        `before ${timeShown(Number(until) * 1000)}, give it another reason`
    );
    this.name = 'OneOffPaidAlready';
  }
}

/** This browser raised the payment while the person held another seat, so this one has not approved it and never carries it on. */
export class OneOffRaisedAtAnotherSeat extends LegNotRaisedHere {
  constructor(readonly proposal: string) {
    super(
      `You raised this payment before your role changed, as ${proposal}. Open ${proposal} to approve or pay it. For a ` +
        'second payment, give another reason'
    );
    this.name = 'OneOffRaisedAtAnotherSeat';
  }
}

/** Whether two one-offs pay the same: the same money from the same vault to the same address, for the same reason. */
const paysTheSame = (a: OneOffOpened, b: OneOffOpened): boolean =>
  a.vault === b.vault &&
  a.asset === b.asset &&
  a.amount === b.amount &&
  a.payee.address === b.payee.address &&
  a.payee.network === b.payee.network &&
  a.reason === b.reason;

/** How long after it is written down a one-off may still be paid: its raise, then its whole window, by the chain's time. */
const ONE_OFF_IS_OVER_AFTER_S = RAISE_WINDOW_SECONDS + ONE_OFF_WINDOW_CAP_SECONDS;

/** Where a proposal is: held open, not there yet, paid, or closed in a way that does not say whether it was paid. */
type Stands = 'held' | 'not-yet' | 'paid' | 'closed-unsaid';

/**
 * Where a proposal stands at `at`; null when it is over and paid nothing: withdrawn, cleared, or never on the chain and
 * past its raise deadline. The status the service gives is never used.
 */
const standsAt = (round: RoundOnChain, createdAt: string, at: number): Stands | null => {
  if (round.held === 'open' || round.held === 'cleared') return 'held';
  if (round.held === 'closed') return closedAsPaid(round.closedBy ?? []);
  return raiseMayStillLandAt(raiseByOf(createdAt, 'run'), at) ? 'not-yet' : null;
};

/** One the chain closed for good without saying how it ended: no press changes that, so what does is said. */
const closedUnsaid = (id: string, closesAt: bigint): LegNotRaisedHere =>
  new LegNotRaisedHere(
    `this wallet cannot tell whether this payment was made: the network closed your proposal ${id}, and how it did so ` +
      'does not say whether it was paid. Nothing was filed or sent. Look first at whether the money arrived. To pay it ' +
      `again before ${timeShown(Number(closesAt) * 1000)}, give it another reason`
  );

type Doors = OneOffUnderWayDoors & {
  readonly records: Required<Pick<CompanyRecordsHere, 'proposals' | 'roundsOnChain'>>;
  /** The public key this seat files under. */
  readonly filesAs: string;
};

const readable = (doors: OneOffUnderWayDoors): Doors => {
  const { proposals, roundsOnChain } = doors.records;
  if (proposals === undefined || roundsOnChain === undefined)
    throw cannotTell("this page cannot read the company's proposals. Reload it to get the current version");
  return {
    ...doors,
    records: { ...doors.records, proposals, roundsOnChain },
    filesAs: signingPublicKeyOf(doors.material.signingSecret as Hex).toLowerCase()
  };
};

/** Where the chain holds each of these proposals, every one of them answered for. */
async function heldNow(
  doors: Doors,
  of: readonly { readonly id: string; readonly chainId: string }[]
): Promise<readonly RoundOnChain[]> {
  if (of.length === 0) return [];
  const rounds = await doors.records.roundsOnChain(of.map((p) => p.chainId.toLowerCase()));
  return of.map((p) => {
    const round = rounds[p.chainId.toLowerCase()];
    if (round === undefined) throw cannotTell(`the network did not say where your proposal ${p.id} stands`);
    return round;
  });
}

/** This seat's own proposals that stand or were paid; one too old to be paid any more is passed over unopened. */
async function ownNotOver(
  doors: Doors,
  every: readonly SealedProposal[],
  at: number
): Promise<readonly { readonly proposal: SealedProposal; readonly on: Stands }[]> {
  const { accountId } = doors;
  const mine = every.filter(
    (p) =>
      p.accountId === accountId &&
      p.filedBy?.publicKey.toLowerCase() === doors.filesAs &&
      proposalFilingRefusal(accountId, p) === null &&
      Date.parse(p.createdAt) + ONE_OFF_IS_OVER_AFTER_S * 1000 > at
  );
  const rounds = await heldNow(doors, mine);
  return mine.flatMap((proposal, i) => {
    const on = standsAt(rounds[i]!, proposal.createdAt, at);
    return on === null ? [] : [{ proposal, on }];
  });
}

/** Whether `proposal` moves other money than `asked`: another kind of proposal, vault, currency or amount, by its own sealed body. */
const movesOtherMoney = (key: KeysHeld, proposal: SealedProposal, asked: OneOffOpened): boolean => {
  const opening = keyOf(key, proposal.keyEpoch);
  const envelope: { kind: string; vault: string; sealedPayload: Sealed } = openRecord(
    'proposals',
    proposal.accountId,
    proposal.sealed,
    opening
  );
  if (envelope.kind !== TRANSFER) return true;
  const body: { __change?: { asset?: unknown; amount?: unknown } } = parseCanonical(
    unseal(envelope.sealedPayload, opening)
  );
  return (
    envelope.vault.toLowerCase() !== asked.vault ||
    String(body.__change?.asset).toLowerCase() !== asked.asset ||
    String(body.__change?.amount) !== String(asked.amount)
  );
};

/** The one-off `proposal` raises when it moves the money of `asked`, or null when it moves other money. */
const oneOffOf = async (
  doors: OneOffUnderWayDoors,
  key: KeysHeld,
  proposal: SealedProposal,
  on: Stands,
  asked: OneOffOpened
): Promise<OneOffBelieved | null> => {
  try {
    if (movesOtherMoney(key, proposal, asked)) return null;
    return await oneOffRaisedByHere(doors.records, doors.accountId, key, proposal.id);
  } catch (e) {
    const unread = `could not be read here (${messageOf(e)})`;
    throw cannotTell(
      on === 'held' || on === 'not-yet'
        ? `your proposal ${proposal.id} still stands and ${unread}. If it stays so, withdraw that proposal first`
        : `your proposal ${proposal.id} may have been this payment, made already, and ${unread}`
    );
  }
};

/** What was found of a payment before it is raised: the one under way, or none, with the claim of one kept here that is over. */
export interface OneOffFound {
  readonly under: OneOffUnderWay | null;
  /** Whether this browser already keeps that it raised it. */
  readonly kept: boolean;
  /**
   * The claim of an earlier record of the same payment kept here, to be replaced because it is over or its raise never
   * left; null when there is none.
   */
  readonly over: string | null;
}

/**
 * Looks up whether this browser raised this payment before: that raise while it stands, its claim to replace when it is
 * over, or null. @throws OneOffPaidAlready when it was paid and its window has not ended
 */
async function raisedFromHere(
  doors: Doors,
  slot: Hex,
  at: number
): Promise<{ readonly stands: OneOffRaisedHere } | { readonly over: string } | null> {
  const kept = await doors.raised.get(slot);
  if (kept === null) return null;
  /* A raise that never left can never stand, and taking its mark over stops the window that made it, should it still run. */
  if (kept.notLeft === true) return { over: kept.claim };
  const [round] = await heldNow(doors, [kept]);
  const on = standsAt(round!, kept.createdAt, at);
  const inItsWindow = BigInt(kept.closesAt) * 1000n > BigInt(at);
  if (on === null || (on !== 'not-yet' && !inItsWindow)) return { over: kept.claim };
  /* Said by the chain alone, so it is refused whatever the company's records show or leave out. */
  if (on === 'paid') throw new OneOffPaidAlready(kept.id, BigInt(kept.closesAt));
  if (on === 'closed-unsaid') throw closedUnsaid(kept.id, BigInt(kept.closesAt));
  return { stands: kept };
}

/** @throws OneOffRaisedAtAnotherSeat when the proposal this browser raised was filed by a seat other than this one */
async function refuseOneOfAnotherSeat(
  doors: Doors,
  key: KeysHeld,
  every: readonly SealedProposal[],
  id: string,
  asked: OneOffOpened
): Promise<void> {
  const proposal = every.find((p) => p.id === id);
  if (proposal === undefined || proposal.filedBy?.publicKey.toLowerCase() === doors.filesAs) return;
  const found = await oneOffOf(doors, key, proposal, 'held', asked);
  if (found !== null && paysTheSame(found.oneOff, asked)) throw new OneOffRaisedAtAnotherSeat(id);
}

/**
 * The one-off paying the same as `asked` that this seat wrote down and that is not over by the chain's own time: held by
 * the chain with its window not ended, or never held while its raise may still land.
 * @throws OneOffPaidAlready when one was paid and its window has not ended
 * @throws OneOffRaisedAtAnotherSeat when this browser raised it before the person's role changed
 * @throws LegNotRaisedHere when that cannot be told, or this browser raised one the records served do not show
 */
export async function oneOffUnderWay(
  given: OneOffUnderWayDoors,
  key: KeysHeld,
  asked: OneOffOpened
): Promise<OneOffFound> {
  const doors = readable(given);
  /* The time is read before where anything stands, so a raise whose time has passed cannot land after it was looked for. */
  const [time] = await Promise.allSettled([doors.chainTime()]);
  const at = time.status === 'fulfilled' ? time.value : Number.NaN;
  if (!Number.isSafeInteger(at) || at <= 0) throw cannotTell("the network's time could not be read");
  const same: OneOffUnderWay[] = [];
  let here: Awaited<ReturnType<typeof raisedFromHere>>;
  try {
    here = await raisedFromHere(doors, slotOfAPayment(asked), at);
    /* The company's records are checked against this list, so one the service leaves out of it is refused. */
    const listed = await proposalsListedHere(doors.records);
    const every = [...listed, ...listed.setAside];
    if (here !== null && 'stands' in here) await refuseOneOfAnotherSeat(doors, key, every, here.stands.id, asked);
    for (const { proposal, on } of await ownNotOver(doors, every, at)) {
      const found = await oneOffOf(doors, key, proposal, on, asked);
      if (found === null || !paysTheSame(found.oneOff, asked)) continue;
      const { closesAt } = found.oneOff.run;
      if (on !== 'not-yet' && closesAt * 1000n <= BigInt(at)) continue;
      if (on === 'paid') throw new OneOffPaidAlready(proposal.id, closesAt);
      if (on === 'closed-unsaid') throw closedUnsaid(proposal.id, closesAt);
      same.push({ on, proposal, oneOff: found.oneOff });
    }
  } catch (e) {
    throw e instanceof LegNotRaisedHere ? e : cannotTell(messageOf(e));
  }
  if (here !== null && 'stands' in here) {
    const { id, closesAt } = here.stands;
    const under = same.find((x) => x.proposal.id === id);
    if (under === undefined)
      throw cannotTell(
        `this browser raised it as ${id}, which may still be paid until ${timeShown(Number(closesAt) * 1000)}, and the ` +
          'records it was given do not show it'
      );
    return { under, kept: true, over: null };
  }
  return { under: same.find((x) => x.on === 'held') ?? same[0] ?? null, kept: false, over: here?.over ?? null };
}

/**
 * Keeps which proposal a payment is raised as, before anything of it is filed or sent.
 *
 * @param over The claim of one kept here before that is over, put aside for this one; null when none was kept.
 * @returns The claim it is kept under.
 * @throws LegNotRaisedHere when another window raised the same payment meanwhile.
 */
export async function keptAsRaised(
  doors: Pick<OneOffUnderWayDoors, 'raised'>,
  asked: OneOffOpened,
  raised: OneOffRaisedHere,
  over: string | null
): Promise<string> {
  const slot = slotOfAPayment(asked);
  const claim = over === null ? await doors.raised.claim(slot, raised) : await doors.raised.reclaim(slot, over, raised);
  if (claim === null) throw cannotTell('another window of this browser is raising the same payment');
  return claim;
}

/**
 * Says of a payment kept here that its raise may have left from now on, only while the mark is still this press's own.
 *
 * @returns The claim it is kept under from here.
 * @throws `nothingWasSent` when another window took the payment over, or the mark could not be changed.
 */
export async function mayHaveLeft(
  doors: Pick<OneOffUnderWayDoors, 'raised'>,
  asked: OneOffOpened,
  raised: OneOffRaisedHere,
  claim: string
): Promise<string> {
  const now = await doors.raised.reclaim(slotOfAPayment(asked), claim, raised);
  if (now !== null) return now;
  throw refusedBeforeSending(
    new Error(
      'another window of this browser took this payment over before its proposal left this one, so this window sent ' +
        'nothing. Look at the proposals before you press Pay again.'
    )
  );
}
