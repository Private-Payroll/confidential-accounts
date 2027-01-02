import type { AccountHolders } from 'midnight-identity/profile/records-key';
import { NO_ASSET } from 'vaults-core/core/assets.js';
import { type Hex, type Sealed, signingPublicKeyOf } from 'vaults-core/core/crypto.js';
import {
  ADOPT_VAULT,
  proposalFilingRefusal,
  raiseByOf,
  type RaiseKind,
  sealGovernanceProposal
} from 'vaults-core/core/proposal-filing.js';
import type { SealedProposal } from 'vaults-core/core/types.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { proposalEntry } from 'vaults-core/midnight/record-manifest.js';
import { READER_REFUSAL } from 'vaults-core/midnight/secret-readers.js';
import type { FirstSecretRunParts } from 'vaults-core/midnight/vault-start.js';

import type { GovernedCallOrder, OpenedRound } from './governed-call-builder.js';
import { raiseTold } from './governed-call-on-device.js';
import {
  handedOver,
  ONLY_BY_ITS_IDENTIFIERS,
  RECORDED_ALREADY,
  refusedBeforeSending,
  type ShownAlready,
  THE_CHAIN_IS_THE_RECORD
} from './hand-over.js';
import { mayNotFileSaid, seatMayFileIn } from './may-file-here.js';
import { ReadRanOutOfTime, SERVICE_READ_BOUND_MS, SERVICE_READ_BOUND_SECONDS } from './read-bound.js';
import { believedFilerHere } from './round-opened-here.js';
import type { CreateVaultDoors, Pacing, VaultStartProposals } from './vault-doors.js';
import { type DirectoryRead, kindAsked, listedHere } from './vault-page-doors.js';
import type { RunSecret } from './vault-pool-opened.js';
import { type chainAtOneBlockHere, oneBlockOrNotYet, theVaultAsItsSignersHoldIt } from './vault-read-here.js';
import { raiseMayStillLand, sent, withdrawnForGood, writtenDownAfresh } from './vault-start-record.js';
import {
  NOT_BUILT,
  type NotBuiltCode,
  START_READ_STOP,
  VaultNotTheCompanys,
  VaultStartOwed
} from './vault-start-stops.js';
import type { StartStandingOnTheWire, VaultBuilderClient } from './vault-worker-client.js';

export { raiseMayStillLand, sent };

export const ZERO_HEX = '00'.repeat(32);
export const randomHex = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('');

/** One block's view of the vault and the company's account, read on this device at the indexer the person's own wallet names. */
type ChainAtTheStart = Awaited<ReturnType<typeof chainAtOneBlockHere>>;

/** What a read on this device answers when it ran out of time: not shown yet, and asked again. */
export const RAN_OUT: unique symbol = Symbol('the read ran out of time');

/** What a wait says when every read in it ran out of time: the chain was never read, so nothing is said of what it holds. */
export const NOT_READ_IN_TIME = `this device could not read the chain in time: no read answered within ${SERVICE_READ_BOUND_SECONDS} seconds.`;

/**
 * Where a vault's start stands, read from both contracts at one block. Null while the chain does not hold them yet, and
 * `RAN_OUT` when the read did not answer in time; any other failure ends the start at once.
 */
export async function standingIfRead(
  doors: CreateVaultDoors,
  vault: Hex,
  secret?: RunSecret,
  window?: { opensAt: bigint; closesAt: bigint }
) {
  const indexer = await doors.indexer();
  if (indexer === null) {
    throw new VaultStartOwed(
      vault,
      'your wallet did not say which indexer it reads the chain through, so this device cannot ' +
        'read where its start stands.'
    );
  }
  let chain: ChainAtTheStart | null;
  try {
    chain = await oneBlockOrNotYet(doors, vault, indexer);
  } catch (e) {
    if (e instanceof ReadRanOutOfTime) return RAN_OUT;
    throw new VaultStartOwed(
      vault,
      `this device could not read the chain at one block (${messageOf(e)}).`,
      START_READ_STOP.chainUnread
    );
  }
  if (chain === null) return null;
  const now = BigInt(Math.floor((doors.clock?.() ?? Date.now()) / 1000));
  let read: Awaited<ReturnType<VaultBuilderClient['startStanding']>>;
  try {
    read = await doors.builder.startStanding({
      vault,
      account: chain.account,
      accountState: chain.accountState,
      vaultState: chain.vaultState,
      now: now.toString(),
      seat: doors.material.signingSecret,
      ...(secret === undefined ? {} : { secret: secret.secret, readers: secret.readers }),
      ...(secret?.previous === undefined ? {} : { previous: secret.previous }),
      ...(secret?.earlier === undefined ? {} : { earlier: secret.earlier }),
      ...(window === undefined
        ? {}
        : { window: { opensAt: window.opensAt.toString(), closesAt: window.closesAt.toString() } }),
      ...(doors.again === undefined ? {} : { again: doors.again })
    });
  } catch (e) {
    throw new VaultStartOwed(
      vault,
      `where its start stands could not be worked out on this device (${messageOf(e)}).`,
      START_READ_STOP.standingUnread
    );
  }
  return { chain, now, standing: read.standing, run: read.run };
}

export type StartStanding = Exclude<NonNullable<Awaited<ReturnType<typeof standingIfRead>>>, typeof RAN_OUT>;

/**
 * Asks `ask` until it answers. A read that ran out of time counts as the time it waited, so the whole wait ends within
 * `waitMs`. Returns `RAN_OUT` when every read ran out.
 */
export async function untilReadHere<T>(
  pacing: Pacing,
  ask: () => Promise<T | null | typeof RAN_OUT>
): Promise<T | null | typeof RAN_OUT> {
  const every = pacing.everyMs ?? 6_000;
  const tries = Math.max(1, Math.ceil((pacing.waitMs ?? 10 * 60_000) / every));
  const aReadThatRanOut = Math.ceil((SERVICE_READ_BOUND_MS + every) / every);
  let everyReadRanOut = true;
  for (let counted = 0; counted < tries;) {
    const got = await ask();
    if (got !== null && got !== RAN_OUT) return got;
    if (got === null) everyReadRanOut = false;
    counted += got === RAN_OUT ? aReadThatRanOut : 1;
    await pacing.sleep(every);
  }
  return everyReadRanOut ? RAN_OUT : null;
}

/** Where a vault's start stands now, waiting only while the chain does not hold the vault and the account or its read
 * ran out of time; `untilTheChainShows`, after a send, is what waits for what was sent. */
export async function standingNow(
  doors: CreateVaultDoors,
  vault: Hex,
  secret?: RunSecret,
  window?: { opensAt: bigint; closesAt: bigint }
): Promise<StartStanding> {
  const got = await untilReadHere(doors, () => standingIfRead(doors, vault, secret, window));
  if (got === RAN_OUT) throw new VaultStartOwed(vault, NOT_READ_IN_TIME, START_READ_STOP.chainUnread);
  if (got === null)
    throw new VaultStartOwed(vault, "the chain your wallet reads has not shown it and your company's account yet.");
  return got;
}

/** Whether the vault is adopted. */
export const isAdopted = (n: StartStanding): boolean => n.standing.adopted;
/** Whether its adoption is raised, or past needing it. */
export const adoptionRaised = (n: StartStanding): boolean => n.standing.adoption.open || n.standing.adopted;
/** Whether its adoption counts this seat's approval, or is past needing it. */
export const adoptionApproved = (n: StartStanding): boolean =>
  n.standing.adopted || n.standing.adoption.approvedHere === true;

/** One look at whether the chain shows `seen`, by the read `untilTheChainShows` waits on. */
export const shownNow =
  (
    doors: CreateVaultDoors,
    vault: Hex,
    seen: (now: StartStanding) => boolean,
    ...run: readonly [secret?: RunSecret, window?: { opensAt: bigint; closesAt: bigint }]
  ): ShownAlready =>
  async () => {
    const now = await standingIfRead(doors, vault, ...run);
    return now !== null && now !== RAN_OUT && seen(now);
  };

/**
 * Asks the chain until `seen` says yes, reading a secret run under `window` when one is named, so the run read is that
 * one; a wait that runs out is the start not finished, naming what was sent.
 */
export async function untilTheChainShows(
  doors: CreateVaultDoors,
  vault: Hex,
  what: string,
  seen: (now: StartStanding) => boolean,
  secret?: RunSecret,
  window?: { opensAt: bigint; closesAt: bigint }
): Promise<StartStanding> {
  const got = await untilReadHere(doors, async () => {
    const now = await standingIfRead(doors, vault, secret, window);
    return now === null || now === RAN_OUT ? now : seen(now) ? now : null;
  });
  if (got === RAN_OUT)
    throw new VaultStartOwed(vault, `${what} was sent, and ${NOT_READ_IN_TIME}`, START_READ_STOP.chainUnread);
  if (got === null) throw new VaultStartOwed(vault, `${what} was sent and the chain has not shown it yet.`);
  return got;
}

/** The account's call state, from one block's view of both contracts. */
const callChainOf = (chain: ChainAtTheStart) => ({
  blockHash: chain.blockHash,
  accountState: chain.accountState,
  parameters: chain.parameters
});

/** The account's half of a raise that moves no money: no asset, no amount, no payments, a blinding nobody keeps. */
export const nothingMoves = (asset: string, salt: string) => ({
  assetId: asset,
  assetBlinding: randomHex(),
  proposalSalt: salt,
  changeAmount: '0',
  changeBatchDigest: ZERO_HEX
});

/**
 * Builds one of the start's approvals or its adoption on the account here and sends it. An approval is built only for
 * a round whose standing says this seat's approval is not yet counted (`approvedHere`, read from the chain).
 */
export async function accountStep(
  doors: CreateVaultDoors,
  vault: Hex,
  chain: ChainAtTheStart,
  order: GovernedCallOrder & { readonly circuit: 'approve' | 'adopt' },
  opened: OpenedRound,
  what: string,
  shown: ShownAlready
): Promise<void> {
  let tx: string;
  try {
    ({ tx } = await doors.builder.governedCall({
      account: chain.account,
      order,
      material: doors.material,
      chain: callChainOf(chain),
      opened
    }));
  } catch (e) {
    throw refusedBeforeSending(
      new VaultStartOwed(vault, `${what} could not be built on this device (${messageOf(e)}). Nothing was sent.`)
    );
  }
  await sentToTheAccount(doors, vault, order.circuit, tx, what, shown);
}

/** One call to the account built here, handed over to be sent. */
async function sentToTheAccount(
  doors: CreateVaultDoors,
  vault: Hex,
  circuit: 'approve' | 'adopt' | 'closeDeadProposal',
  tx: string,
  what: string,
  shown: ShownAlready
): Promise<void> {
  await sent(vault, what, () =>
    handedOver(doors.handOver, {
      tx,
      call: {
        kind: 'account-call',
        contract: doors.account,
        circuit,
        ...(circuit === 'adopt' ? { adopts: vault } : {})
      },
      before: THE_CHAIN_IS_THE_RECORD,
      shown
    })
  );
}

/** Closes the vault's adoption the chain holds open past its time; anyone may, and it reads no private state. */
export async function closedStep(
  doors: CreateVaultDoors,
  vault: Hex,
  chain: ChainAtTheStart,
  proposal: string,
  what: string,
  shown: ShownAlready
): Promise<void> {
  const close = doors.builder.closeExpired;
  if (close === undefined) {
    throw refusedBeforeSending(
      new VaultStartOwed(
        vault,
        `this page cannot build ${what}. Reload it to get the current version. Nothing was sent.`
      )
    );
  }
  let tx: string;
  try {
    ({ tx } = await close.call(doors.builder, { account: chain.account, proposal, chain: callChainOf(chain) }));
  } catch (e) {
    throw refusedBeforeSending(
      new VaultStartOwed(vault, `${what} could not be built on this device (${messageOf(e)}). Nothing was sent.`)
    );
  }
  await sentToTheAccount(doors, vault, 'closeDeadProposal', tx, what, shown);
}

/**
 * Whether the chain counts this seat's approval of a start's round, read with this device's signing secret. Refused,
 * saying what resolves it, when the standing was read without it: an approval is never built on a guess.
 */
export const approvedHere = (vault: Hex, round: { readonly approvedHere?: boolean }, what: string): boolean => {
  if (round.approvedHere === undefined) {
    throw new VaultStartOwed(
      vault,
      `whether your approval of ${what} is already counted was not read from the chain. Reload the page and start again.`
    );
  }
  return round.approvedHere;
};

interface SeatRefusal {
  readonly code: NotBuiltCode;
  readonly says: string;
}

export const seatRefusalIn = (
  p: Pick<VaultStartProposals, 'signingSecret'>,
  here: Awaited<ReturnType<DirectoryRead>>
): SeatRefusal | null => {
  const s = seatMayFileIn(here, signingPublicKeyOf(p.signingSecret), 'proposal');
  if (!('refused' in s)) return null;
  const code =
    s.refused === 'no-seat'
      ? NOT_BUILT.seatUnknown
      : s.refused === 'not-believed'
        ? NOT_BUILT.seatNotBelieved
        : NOT_BUILT.seatMayNotRaise;
  return {
    code,
    says: `${mayNotFileSaid(
      s,
      "your seat's role on this company may not raise proposals, and setting up a vault raises two. A signer " +
        'whose role may raise proposals sets it up'
    )}.`
  };
};

const seatMayRaiseIn = (
  p: Pick<VaultStartProposals, 'signingSecret'>,
  here: Awaited<ReturnType<DirectoryRead>>
): string | null => seatRefusalIn(p, here)?.says ?? null;

/** One of the two proposals a vault's start raises: its identity on the chain, and its record as this device seals it. */
export interface StartRound {
  readonly what: string;
  /** The proposal by name, as a sentence says it after "the vault's": "adoption". */
  readonly called: string;
  readonly raised: RaiseKind;
  readonly chainId: string;
  readonly digest: string;
  readonly salt: string;
  /** The vault the identity is made for, given only for a secret run (first or replacing), whose one leaf pays a zero amount of no asset. */
  readonly named?: string;
  readonly seal: (key: Hex) => Sealed;
  /** A secret run's public parts, which the service makes the run again from once its secret is set; absent for the adoption. */
  readonly parts?: FirstSecretRunParts;
}

/**
 * Asks the service to mark as carried out each open record of the vault's adoption or secret run that the chain carried
 * out. @returns null when done or nothing is open, else a sentence saying why not; the start carries on
 */
export async function carriedOutWrittenDown(
  doors: CreateVaultDoors,
  vault: Hex,
  round: StartRound
): Promise<string | null> {
  const p = doors.proposals;
  if (p.carried === undefined) return null;
  const filer = signingPublicKeyOf(p.signingSecret).toLowerCase();
  const chainId = round.chainId.toLowerCase();
  try {
    const open = (await p.service.sealedProposals(p.accountId)).filter(
      (r) =>
        r.accountId === p.accountId &&
        String(r.chainId).toLowerCase() === chainId &&
        (r.status === 'open' || r.status === 'approved')
    );
    const again = round.parts === undefined && doors.again !== undefined ? { again: doors.again } : {};
    for (const r of open)
      await p.carried(r.id, { vault, filer, ...(round.parts === undefined ? {} : { run: round.parts }), ...again });
    return null;
  } catch (e) {
    return (
      `The vault's ${round.called} is carried out on the chain, and the company's proposals still show it open: ` +
      `${messageOf(e).replace(/\.$/u, '')}. Pressing again writes it down.`
    );
  }
}

async function recordFoundHere(
  doors: CreateVaultDoors,
  vault: Hex,
  round: StartRound,
  raise: Parameters<typeof proposedAndWrittenDown>[3],
  notWrittenDown: (why: string) => string
): Promise<{ readonly found: SealedProposal | undefined } | string> {
  const p = doors.proposals;
  const own = signingPublicKeyOf(p.signingSecret).toLowerCase();
  const chainId = round.chainId.toLowerCase();
  let found: SealedProposal | undefined;
  let may: string | null;
  try {
    const [served, here] = await Promise.all([
      p.service.sealedProposals(p.accountId),
      p.directory(kindAsked('proposal'))
    ]);
    found = listedHere(here, 'proposal', served, 'proposal').find(
      (r) => r.accountId === p.accountId && String(r.chainId).toLowerCase() === chainId && r.status !== 'cancelled'
    );
    may = seatMayRaiseIn(p, here);
  } catch (e) {
    if (raise === undefined) return notWrittenDown(`the company's proposals could not be read (${messageOf(e)})`);
    throw new VaultStartOwed(
      vault,
      `the company's proposals could not be read, so ${round.what} was not sent (${messageOf(e)}).`
    );
  }
  /* A record served under this identity is acted on only when signed by the seat it names, for this company, over
     this proposal's payload, whoever it names as its filer. */
  if (
    found !== undefined &&
    (proposalFilingRefusal(p.accountId, found) !== null ||
      String(found.digest).toLowerCase() !== round.digest.toLowerCase())
  ) {
    throw refusedBeforeSending(
      new VaultStartOwed(
        vault,
        `the company's proposals hold a record, ${found.id}, under the identity of the vault's ${round.called} ` +
          'that is not a record of it this company could have written down, so it is neither entered nor raised under. Nothing was sent.'
      )
    );
  }
  if (raise !== undefined && may !== null)
    throw refusedBeforeSending(new VaultStartOwed(vault, `${may} Nothing was sent.`));
  if (found === undefined && may !== null) return notWrittenDown(may.replace(/\.$/u, ''));
  /* A raise sent under an existing record carries its deadline, so that record must be one a seat of the company
     filed; a record the service alone could have made sets no deadline. */
  if (raise !== undefined && found !== undefined && found.filedBy?.publicKey.toLowerCase() !== own) {
    try {
      await believedFilerHere({ directory: p.directory }, p.accountId, found);
    } catch (e) {
      throw new VaultStartOwed(
        vault,
        `the company's proposals hold a record, ${found.id}, under the identity of the vault's ${round.called} ` +
          `that no seat of the company is believed to have written down (${messageOf(e)}), so ${round.what} was not sent ` +
          'under it. Ask the signer who wrote it down to open the company so their device enters it, then press again.'
      );
    }
  }
  return { found };
}

/** A raise of a start's proposal: its call, and whether the chain holds it now. */
interface StartRaise {
  readonly order: GovernedCallOrder;
  readonly opened: OpenedRound;
  readonly heldNow: () => Promise<boolean>;
  /** One look at the same. */
  readonly shown: ShownAlready;
  /** Told the id of the record the raise was sent under. */
  readonly sentUnder?: (id: string) => void;
}

/**
 * A start's proposal raised and written down, waited for by `shown`, and the service then told the chain holds it, so a
 * company of one approval can have it written down as carried out in the same press.
 */
export async function raisedAndShown(
  doors: CreateVaultDoors,
  vault: Hex,
  round: StartRound,
  raise: Omit<StartRaise, 'sentUnder'>,
  shown: () => Promise<StartStanding>
): Promise<{ readonly at: StartStanding; readonly said: string | null }> {
  let under: string | undefined;
  const said = await proposedAndWrittenDown(doors, vault, round, {
    ...raise,
    sentUnder: (id) => {
      under = id;
    }
  });
  const at = await shown();
  if (under !== undefined) await raiseTold(doors.proposals.service, under);
  return { at, said };
}

/**
 * A start's proposal written down as the company's, and with `raise` raised under that record, or under a fresh one
 * once the old one can no longer land; a record this company could not have written is refused by name.
 * @returns null once written down and believed, else a sentence for the press, since nothing here stops the start
 */
export async function proposedAndWrittenDown(
  doors: CreateVaultDoors,
  vault: Hex,
  round: StartRound,
  raise?: StartRaise
): Promise<string | null> {
  const p = doors.proposals;
  const own = signingPublicKeyOf(p.signingSecret).toLowerCase();
  const notWrittenDown = (why: string): string =>
    `The vault's ${round.called} is on the chain and is not written down in the ` +
    `company's records yet: ${why}. Setting the vault up carries on; pressing again writes it down.`;
  const read = await recordFoundHere(doors, vault, round, raise, notWrittenDown);
  if (typeof read === 'string') return read;
  let found = read.found;
  /* A record whose raise can no longer land is withdrawn first, so the one written down below, with its own deadline,
     is the only one standing. */
  if (
    raise !== undefined &&
    found !== undefined &&
    !(await raiseMayStillLand(doors, vault, found, round, raise.heldNow))
  ) {
    await withdrawnForGood(doors, vault, found, round);
    found = undefined;
  }
  let tx: string | undefined;
  /* A raise carries the deadline of the record it is sent under: the one written down already, or the one written down with it. */
  const writtenAt = found?.createdAt ?? new Date().toISOString();
  if (raise !== undefined) {
    tx = (
      await buildOrOwe(vault, round.what, async () => {
        const chain = await p.service.callState(p.accountId);
        return doors.builder.governedCall({
          account: chain.account,
          order: raise.order,
          material: doors.material,
          chain,
          opened: { ...raise.opened, raiseBy: raiseByOf(writtenAt, round.raised) }
        });
      })
    ).tx;
  }
  if (found === undefined) {
    const written = await writtenDownAfresh(doors, vault, round, {
      writtenAt,
      tx,
      notWrittenDown,
      shown: raise?.shown ?? ONLY_BY_ITS_IDENTIFIERS
    });
    if (typeof written === 'string') return written;
    raise?.sentUnder?.(written.id);
    return null;
  }
  if (tx !== undefined) {
    const raised = tx;
    await sent(vault, round.what, () =>
      handedOver(doors.handOver, {
        tx: raised,
        call: { kind: 'account-call', contract: doors.account, circuit: 'propose' },
        before: RECORDED_ALREADY,
        shown: raise?.shown ?? ONLY_BY_ITS_IDENTIFIERS
      })
    );
    raise?.sentUnder?.(found.id);
  }
  if (found.filedBy?.publicKey.toLowerCase() !== own) {
    /* Another seat's record is entered only by that seat's device; until then no device believes it, which is said. */
    try {
      await believedFilerHere({ directory: p.directory }, p.accountId, found);
      return null;
    } catch {
      return notWrittenDown(
        `the record of it was written down by another signer, and is believed once that signer's device enters it`
      );
    }
  }
  try {
    await p.entered.enter([proposalEntry(p.accountId, found)]);
    return null;
  } catch (e) {
    /* Written down: entered on the next press, which finds it here again. */
    return notWrittenDown(`it is written down and was not entered in the company's records (${messageOf(e)})`);
  }
}

/** A new vault's adoption, as its record is sealed: a governance proposal for no vault, naming the vault it adopts. */
export const adoptionRound = (
  doors: CreateVaultDoors,
  vault: Hex,
  a: StartStandingOnTheWire['adoption'],
  summary: string
): StartRound => ({
  what: 'raising its adoption',
  called: 'adoption',
  raised: 'governance',
  chainId: a.proposal,
  digest: a.payload,
  salt: a.salt,
  seal: (key) =>
    sealGovernanceProposal({
      accountId: doors.proposals.accountId,
      viewingKey: key,
      kind: ADOPT_VAULT,
      summary,
      noVault: a.named as Hex,
      body: { vault, ...(doors.again === undefined ? {} : { again: doors.again }) },
      change: { asset: NO_ASSET, amount: 0n, batchDigest: ZERO_HEX as Hex, salt: a.salt as Hex },
      proposedBy: doors.me.signerId
    })
});

/** The start's own form of the check: a vault that fails it is a start not finished, naming why. */
export async function asTheWalletReadIt(doors: CreateVaultDoors, vault: Hex): Promise<AccountHolders> {
  try {
    return await theVaultAsItsSignersHoldIt(doors, vault);
  } catch (e) {
    const stoppedAt = e instanceof VaultNotTheCompanys ? READER_REFUSAL.walletReadNothing : undefined;
    throw new VaultStartOwed(vault, messageOf(e), stoppedAt);
  }
}

/** Builds one of the vault's own start calls here, or says the start is not finished and nothing was sent. */
export async function buildOrOwe(
  vault: Hex,
  what: string,
  build: () => Promise<{ tx: string }>
): Promise<{ tx: string }> {
  try {
    return await build();
  } catch (e) {
    throw refusedBeforeSending(
      new VaultStartOwed(vault, `${what} could not be built on this device (${messageOf(e)}). Nothing was sent.`)
    );
  }
}
