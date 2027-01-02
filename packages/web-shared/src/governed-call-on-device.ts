/* What this device and the company's service say to each other about a proposal, and where a sent one stands: the
 * service writes it down and sends it, the device proves it, and an answer about another proposal is refused. */
import type { KeysHeld } from 'vaults-core/core/company-key.js';
import { type Hex, signingPublicKeyOf } from 'vaults-core/core/crypto.js';
import type { SignedProposalFiling } from 'vaults-core/core/proposal-filing.js';
import type { SignedRunFiling } from 'vaults-core/core/run-filing.js';
import type { SealedAccount, SealedProposal } from 'vaults-core/core/types.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import type { ManifestEntry } from 'vaults-core/midnight/record-manifest.js';

import type { GovernedCallOrder, OpenedRound, SignerMaterial } from './governed-call-builder.js';
import { handedOver, type HandOver, saysNothingWasSent, serviceNotReached, type ShownAlready } from './hand-over.js';
import { NotOpenedOnThisDevice, openTheRoundHere } from './round-opened-here.js';
import { type CompanyRecordsHere, standingOnChainHere } from './run-rebuilt-here.js';
import type { SeatingReads } from './seat-request-here.js';
import type { LeavingReads } from './seats-leaving-here.js';
import type { AccountCallChainOnTheWire, VaultBuilderClient } from './vault-worker-client.js';

/* Where a proposal is opened on this device, said once in its own file, and named here for whoever raises or approves. */
export { NotOpenedOnThisDevice, openTheRoundHere };

/** The parts of a proposal this module reads: what the service keeps of it outside its envelope. */
export interface RoundOnThePage {
  readonly id: string;
  readonly chainId: string;
  readonly status: string;
  readonly txRef?: string;
  readonly raisedAt?: string;
  /** How many approvals the chain counts for it, as the service last read. Never whose. */
  readonly approvalCount?: number;
  /** Read from the chain for this device's seat: the chain holds this seat's approval of it (`RoundOnChain.approvedHere`). */
  readonly approvedHere?: boolean;
  /** Read from the chain: open, with a signer removed or replaced since it was raised, so it is never carried out (`RoundOnChain.outrun`). */
  readonly outrun?: true;
  /** What the person is shown for it, when the page shows it. */
  readonly summary?: string;
  /** Where a raise from here left the company's records: `true` when what it filed was entered and anchored from here,
   * otherwise why not; an entered filing is anchored by the next anchor from any seat. */
  readonly recordsAnchored?: true | string;
  /** A one-off this seat had already written down, carried on with in place of a second one. */
  readonly carriedOn?: true;
}

/** What the service keeps and answers of a company's proposals. It is told what the chain holds, and sends no approval,
 * withdrawal, charge or carrying out. */
export interface GovernedCallService {
  callState(accountId: string): Promise<AccountCallChainOnTheWire & { readonly account: string }>;
  /** Where a proposal stands on the chain now. Sends nothing. */
  standing(proposalId: string): Promise<RoundOnThePage>;
  /** A proposal the chain never held, marked withdrawn in the company's records. */
  cancel?(proposalId: string, body: { filer: string }): Promise<RoundOnThePage>;
  /** A proposal this device sealed and signed, written down. Its raise goes from the person's own wallet. */
  file?(
    accountId: string,
    body: {
      proposal: SignedProposalFiling;
      /**
       * The proposal's salt. With it the service checks that the proposal's identity on the chain names this vault, or
       * none. It does not reveal what a run pays: that commitment is also keyed with the company's asset blinding.
       */
      salt: string;
      /** A new vault's first secret run, whose one leaf pays a zero amount of no asset: the vault its identity on the chain is made for. */
      vault?: string;
      /** A payroll run's leg: the run re-filed as raised. What the raise pays is never sent: it is sealed in the two records. */
      run?: SignedRunFiling;
      /** The signed entries of the run, when there is one, then of the proposal: written with them, or nothing is. */
      entries: readonly ManifestEntry[];
    }
  ): Promise<RoundOnThePage>;
  /** A proposal the chain closed, closed in the service's record as its own read of the account's history
   * shows; `how` is what this device believes, which the service only compares. No call is sent. */
  closed?(proposalId: string, body: { filer: string; how?: 'carried' | 'withdrawn' }): Promise<RoundOnThePage>;
  /** The company's own records, sealed as they are stored, for this device to open itself. */
  sealedProposals?(accountId: string): Promise<SealedProposal[]>;
  sealedAccount?(accountId: string): Promise<SealedAccount>;
}

/** The calls that carry out an approved governance proposal. */
export type CarryCircuit =
  | 'removeSignerAndSetThreshold'
  | 'setThreshold'
  | 'setVaultThreshold'
  | 'setPolicy'
  | 'setPolicyBar'
  | 'rotateCompanyKeys';

type GovernedStage =
  'checking-the-vault' | 'writing-down' | 'reading-the-chain' | 'building' | 'sending' | 'waiting-for-the-chain';

export interface GovernedCallDoors {
  readonly service: GovernedCallService;
  readonly builder: Pick<VaultBuilderClient, 'governedCall'> & Partial<Pick<VaultBuilderClient, 'proposalIdentity'>>;
  /** This signer's own three, from the keyring this device opened. */
  readonly material: SignerMaterial;
  readonly accountId: string;
  readonly progress?: (stage: GovernedStage) => void;
  readonly sleep?: (ms: number) => Promise<void>;
  /** The company's records a payroll run is made again from here, so an approval is built only for that run; without
   * them no payroll proposal is approved from this device. */
  readonly records?: CompanyRecordsHere;
  /** How long to wait for the chain to show what was sent, and how often to ask. */
  readonly waitMs?: number;
  readonly everyMs?: number;
  /** The leaf each opening makes, worked out in this device's worker, that a waiting person is held to before their
   * leaf is approved here (`refuseASeatNotForTheInvited`); without it, no seat is approved here. */
  readonly leaves?: SeatingReads['leaves'];
  /** Where each finished call goes: from the person's own wallet, or through the service the company hosts itself. */
  readonly handOver: HandOver;
}

export { HEX64 } from 'vaults-core/core/crypto.js';

/** `order` built and proved on this device against the account as the chain holds it now, the page told each stage. */
export async function builtOnTheChainNow(
  doors: Pick<GovernedCallDoors, 'service' | 'builder' | 'material' | 'accountId' | 'progress'>,
  opened: OpenedRound,
  order: GovernedCallOrder
): Promise<{ readonly account: string; readonly tx: string }> {
  doors.progress?.('reading-the-chain');
  const chain = await doors.service.callState(doors.accountId);
  doors.progress?.('building');
  const { tx } = await doors.builder.governedCall({
    account: chain.account,
    material: doors.material,
    chain,
    opened,
    order
  });
  return { account: chain.account, tx };
}

/** Whether the chain shows the proposal as `circuit` leaves it: raised, approved by this seat, or closed by anyone. */
export const shownOnTheChain =
  (records: Pick<CompanyRecordsHere, 'roundsOnChain'> | undefined, proposal: string, circuit: string): ShownAlready =>
  async () => {
    const chainId = proposal.toLowerCase();
    const now = (await records?.roundsOnChain?.([chainId]))?.[chainId];
    if (now === undefined) return false;
    if (circuit === 'propose') return now.held !== 'never';
    return now.held === 'closed' || (circuit === 'approve' && now.approvedHere === true);
  };

/**
 * Builds `order` on this device against the account as it stands now, then hands it over under its own circuit.
 * `before` is what the step writes down before anyone is asked for the fee.
 */
export async function builtAndHandedOver(
  doors: Pick<
    GovernedCallDoors,
    'service' | 'builder' | 'material' | 'accountId' | 'progress' | 'handOver' | 'records'
  >,
  call: {
    readonly opened: OpenedRound;
    readonly order: GovernedCallOrder;
    readonly before: Parameters<typeof handedOver>[1]['before'];
    /** What a build that failed is said as, where the step has its own words for it. */
    readonly notBuilt?: (e: unknown) => unknown;
  }
): Promise<void> {
  const { account, tx } = await builtOnTheChainNow(doors, call.opened, call.order).catch((e: unknown) => {
    throw call.notBuilt?.(e) ?? e;
  });
  doors.progress?.('sending');
  await handedOver(doors.handOver, {
    tx,
    call: { kind: 'account-call', contract: account, circuit: call.order.circuit },
    before: call.before,
    shown: shownOnTheChain(doors.records, call.opened.chainId, call.order.circuit)
  });
}

export const hexOfBytes = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/** One proposal, opened on this device from the company's own records (`openTheRoundHere`), and from nowhere else. */
export const opensFor =
  (doors: LeavingReads) =>
  (proposalId: string, viewingKey: KeysHeld, forARaise: boolean, onlyKind?: string): Promise<OpenedRound> =>
    openTheRoundHere(
      doors.service,
      doors.accountId,
      proposalId,
      viewingKey,
      forARaise,
      doors.records,
      doors.leaves,
      false,
      onlyKind
    );

/** Sent, and the chain has not shown it yet. Not a failure, and not to be sent again. */
export class SentAndNotYetSeen extends Error {
  constructor(
    what: string,
    readonly round: RoundOnThePage
  ) {
    super(
      `${what} was sent and the chain has not shown it yet. Do not send it again: open the run later ` +
        'and it will say where the proposal stands.'
    );
    this.name = 'SentAndNotYetSeen';
  }
}

/**
 * Whether a refusal carries the mark that nothing was sent; its words are never read. A call the service never answered
 * is not marked so: a step that handed something over earlier says it may have been sent.
 */
export const nothingWasSentBy = (e: unknown): boolean => !serviceNotReached(e) && saysNothingWasSent(e);

/** The approvals a proposal counts toward carrying it out: the chain's count while it is open, none once closed (a closed
 * proposal's `approvalCount` is kept only for showing). */
export const counted = (r: RoundOnThePage): number =>
  r.status === 'open' && typeof r.approvalCount === 'number' ? r.approvalCount : 0;

/** An answer under another proposal's name or identity than the one asked: nothing is decided from it. Its words never
 * say nothing was sent, since the answer may come after a send. */
class AnswerNotForThisProposal extends Error {
  constructor() {
    super(
      "The company's service answered about another proposal than the one this device asked about, so nothing is " +
        'decided from its answer. Do not send it again: open the proposal later, and it will say where it stands on the chain.'
    );
    this.name = 'AnswerNotForThisProposal';
  }
}

/** The answer when it names `proposalId` and, where this device knows it, the identity `chainId`; refused otherwise. */
export const theRoundAsked = (answer: RoundOnThePage, proposalId: string, chainId?: string): RoundOnThePage => {
  if (
    answer === null ||
    typeof answer !== 'object' ||
    String(answer.id) !== String(proposalId) ||
    (chainId !== undefined && String(answer.chainId).toLowerCase() !== String(chainId).toLowerCase())
  ) {
    throw new AnswerNotForThisProposal();
  }
  return answer;
};

/**
 * Where a proposal stands, as the chain says (`standingOnChainHere`). The service's answer only names it; everything
 * about where it stands comes from the chain, read at the indexer the person's own wallet names.
 */
export const onChainHere = async (doors: GovernedCallDoors, round: RoundOnThePage): Promise<RoundOnThePage> => {
  if (doors.records === undefined) {
    throw new NotOpenedOnThisDevice(
      "This page cannot read the company's records, so it cannot say where this proposal stands on " +
        'the chain. Reload the page to get the current version.'
    );
  }
  return (await standingOnChainHere(doors.records, [round]))[0]!;
};

/** The proposal the service names by `proposalId`, standing where the chain says. */
export const standingHere = async (
  doors: GovernedCallDoors,
  proposalId: string,
  chainId?: string
): Promise<RoundOnThePage> =>
  onChainHere(doors, theRoundAsked(await doors.service.standing(proposalId), proposalId, chainId));

/** What each wait for the chain needs, and what a test gives in its place. */
type ChainWaits = Pick<GovernedCallDoors, 'sleep' | 'waitMs' | 'everyMs' | 'progress'>;

/**
 * Reads the chain again and again until `look` answers something other than null, or the wait is over and it is null.
 * A read that fails decides nothing: the chain is asked again.
 */
export const askedOfTheChain = async <T>(doors: ChainWaits, look: () => Promise<T | null>): Promise<T | null> => {
  const sleep = doors.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const waitMs = doors.waitMs ?? 5 * 60_000;
  const everyMs = doors.everyMs ?? 6_000;
  doors.progress?.('waiting-for-the-chain');
  for (let waited = 0; ; waited += everyMs) {
    const [read] = await Promise.allSettled([Promise.resolve().then(look)]);
    const seen = read.status === 'fulfilled' ? read.value : null;
    if (seen !== null || waited >= waitMs) return seen;
    await sleep(everyMs);
  }
};

/**
 * Where a proposal stands once the chain this device reads shows what it sent (`seen`). The service is not asked: what it
 * answers is never the proof that a call landed.
 *
 * @throws SentAndNotYetSeen when the wait ends first.
 */
export const seenOnTheChainHere = async (
  doors: GovernedCallDoors,
  what: string,
  sent: RoundOnThePage,
  seen: (r: RoundOnThePage) => boolean
): Promise<RoundOnThePage> => {
  const now = await askedOfTheChain(doors, async () => {
    const r = await onChainHere(doors, sent);
    return seen(r) ? r : null;
  });
  if (now === null) throw new SentAndNotYetSeen(what, sent);
  return now;
};

/** Tells the service the chain holds something new of a proposal. A message it does not take changes nothing that was
 * sent: its copy catches up when it next reads the chain. */
export const serviceTold = async (tell: () => Promise<unknown> | undefined): Promise<void> => {
  /* The chain has the last word on what was sent, and it was read before this. */
  await Promise.allSettled([Promise.resolve().then(tell)]);
};

/** Tells the service the chain holds this proposal's raise: every raise from a device ends its wait here, and the service
 * writes down as carried out only a proposal it once read as raised. */
export const raiseTold = (service: Pick<GovernedCallService, 'standing'>, proposalId: string): Promise<void> =>
  serviceTold(() => service.standing(proposalId));

/** A raise once the chain shows it, the service then told to read it. */
export const raiseSeenHere = async (
  doors: GovernedCallDoors,
  what: string,
  sent: RoundOnThePage
): Promise<RoundOnThePage> => {
  const raised = await seenOnTheChainHere(doors, what, sent, (r) => Boolean(r.raisedAt));
  await raiseTold(doors.service, raised.id);
  return raised;
};

/**
 * The filing key of the seat this device files under, made from the signing secret it holds: sent with every relay so
 * the service pays for that seat, among every entry the person filed. It is a public key; no secret leaves the device.
 */
export const filerHere = (doors: Pick<GovernedCallDoors, 'material'>): string =>
  signingPublicKeyOf(doors.material.signingSecret as Hex);

/**
 * A refusal from the service keeps the service's own mark of whether anything was sent. A service that gave no answer
 * at all is passed on as it is, so a hand-over can read the chain and go around it.
 */
const marked = async <T>(call: () => Promise<T>): Promise<T> => {
  try {
    return await call();
  } catch (e) {
    if (serviceNotReached(e)) throw e;
    throw Object.assign(new Error(messageOf(e)), { nothingWasSent: nothingWasSentBy(e) });
  }
};

/** A call's refusal marked with whether anything was sent, as `marked` marks it. */
export { marked as markedNothingSent };

/**
 * Adds the company's keys, which a seat opened and which are never a wallet's own key, to a door's fields under the
 * name the shared code reads. This way no wallet source names that field.
 */
export const withCompanyKeys = <T extends object>(door: T, keys: KeysHeld): T & { readonly viewingKey: KeysHeld } => ({
  ...door,
  viewingKey: keys
});
