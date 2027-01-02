/** Moves the account's pay key to the one in the company's newest key change. The seats that stay do it. */
import type { Hex } from 'vaults-core/core/crypto.js';
import { accountPayKeyLinks, payKeyCommitmentOf } from 'vaults-core/midnight/pay-key-commitment.js';
import { ownPayKeyIn, ownWrapsIn, type PayKeyWrapsRead } from 'vaults-core/midnight/pay-key-wraps.js';
import {
  type GovernedChangeAskedWithoutKeys,
  type GovernedOutcome,
  governOnDevice
} from 'vaults-web-shared/company-change-on-device.js';
import {
  type CompanyKeyHere,
  companyKeyHere,
  ownSeatIn,
  type RotationDoors
} from 'vaults-web-shared/company-key-here.js';
import { withCompanyKeys } from 'vaults-web-shared/governed-call-on-device.js';
import { shownOnTheChain } from 'vaults-web-shared/governed-call-on-device.js';
import { governedCallServiceThrough } from 'vaults-web-shared/governed-call-through-the-view.js';
import { NotHandedOver } from 'vaults-web-shared/hand-over.js';

import { governanceDoorsFor, governanceRecordsFor } from './company-doors-of-the-step.js';
import { type CompanyReach } from './company-reach.js';
import type { StepContext } from './definition.js';
import { sentFromTheOwnWallet } from './pay-key-sealed-here.js';
import { ActionStopped } from './run.js';

/** What the change of the pay key's proposal says it does. */
export const ROTATION_SUMMARY = "Change the company's pay key to the one its newest key change carries";

/**
 * The new pay key and its commitment, when the chain's newest pay key is not yet the one in the newest key change. Null
 * when nothing is owed; 'not-checked-here' when this seat holds no copy of the new key.
 */
export function rotationOwedIn(
  now: Pick<CompanyKeyHere, 'epoch' | 'newest' | 'payKey'>,
  read: Pick<PayKeyWrapsRead, 'newest'>
): { readonly key: Hex; readonly commitment: Hex } | 'not-checked-here' | null {
  if (now.newest === 0 || read.newest === null) return null;
  const key = now.epoch === now.newest ? now.payKey : null;
  if (key === null) return 'not-checked-here';
  const commitment = payKeyCommitmentOf(key);
  return commitment === read.newest.commitment ? null : { key, commitment };
}

const closedFromTheOwnWallet = (r: CompanyReach) => async (proposal: Hex) => {
  const send = sentFromTheOwnWallet(r);
  const close = r.builder.closeExpired;
  if (close === undefined) throw new NotHandedOver('this wallet cannot build the close of a run. Nothing was sent.');
  const chain = await governedCallServiceThrough(r.stepView).callState(r.accountId);
  const { tx } = await close.call(r.builder, { account: r.account, proposal, chain });
  const call = { kind: 'account-call', contract: r.account, circuit: 'closeDeadProposal' } as const;
  await send(tx, call, undefined, shownOnTheChain(governanceRecordsFor(r), proposal, call.circuit));
};

/** What changing the pay key reads and sends through, each from this seat's own wallet. */
export interface PayKeyRotationDoors {
  /** The company's keys as this seat reaches them through its directory (`companyKeyHere`). */
  readonly companyKey: () => Promise<Pick<CompanyKeyHere, 'epoch' | 'newest' | 'payKey' | 'payKeys'>>;
  readonly onChain: () => Promise<PayKeyWrapsRead>;
  /** This seat's leaf on the account, as its directory entry names it. */
  readonly leaf: () => Promise<string | undefined>;
  readonly payKeyOpened: RotationDoors['payKeyOpened'];
  /** The change taken through the company's records (`governOnDevice`), under the company's keys held. */
  readonly govern: (asked: GovernedChangeAskedWithoutKeys) => Promise<GovernedOutcome>;
  /** Seals the new pay key on the chain to this seat and every seat owed it: true once each published seat holds a copy. */
  readonly sealed: (key: Hex) => Promise<boolean>;
  /** Closes on the chain a run past its window (`closeDeadProposal`), which anyone may send and which reads no secret. */
  readonly closedPastItsTime: (proposal: Hex) => Promise<void>;
}

/**
 * Closes every open run past its window, so a run nobody can pay never holds up the change, then reads the chain again.
 * Also returns why the first close that failed did, or null when every close was sent.
 */
async function runsPastTheirTimeClosed(
  doors: PayKeyRotationDoors,
  read: PayKeyWrapsRead
): Promise<{ readonly read: PayKeyWrapsRead; readonly notClosed: string | null }> {
  if (read.openRuns === 0 || read.runsPastTheirTime.length === 0) return { read, notClosed: null };
  let notClosed: string | null = null;
  for (const proposal of read.runsPastTheirTime) {
    try {
      await doors.closedPastItsTime(proposal);
    } catch (e) {
      if (e instanceof ActionStopped) throw e;
      notClosed ??= e instanceof Error ? e.message : String(e);
    }
  }
  return { read: await doors.onChain(), notClosed };
}

/**
 * The pay key in force on the chain, from the keys this seat holds or its own sealed copy there; null when it has
 * neither.
 */
async function keyInForceOnTheChain(
  doors: PayKeyRotationDoors,
  now: Pick<CompanyKeyHere, 'payKeys'>,
  read: PayKeyWrapsRead
): Promise<Hex | null> {
  const newest = read.newest?.commitment;
  const held = newest === undefined ? undefined : now.payKeys.get(newest);
  if (held !== undefined) return held;
  const leaf = await doors.leaf();
  if (leaf === undefined || newest === undefined) return null;
  const open = (sealed: Hex) => doors.payKeyOpened({ seat: leaf, sealed }, true);
  return ownPayKeyIn(ownWrapsIn(read, leaf as Hex), newest, open, accountPayKeyLinks.payKeyCommitmentOf);
}

/**
 * Where the change stands after this seat did what it could. 'not-checked-here': this seat has no copy of the new key,
 * so the seats that do raise and approve it. 'in-force-not-held': this seat cannot reach the key now in force.
 */
export type PayKeyRotated =
  | { readonly state: 'not-owed' }
  | { readonly state: 'not-checked-here' }
  | { readonly state: 'in-force-not-held' }
  | { readonly state: 'carried' }
  | { readonly state: 'carried-not-sealed' }
  | { readonly state: 'waiting-for-approvals' }
  | { readonly state: 'waits-for-runs'; readonly runs: number }
  | { readonly state: 'runs-not-closed'; readonly runs: number; readonly why: string };

/**
 * Raises or approves the change of the pay key, and carries it out once no run is open. A proposal that a removal
 * voided, or that may be past its deadline, is passed over and a new one raised. Does nothing when no change is owed.
 */
export async function payKeyRotatedHere(doors: PayKeyRotationDoors): Promise<PayKeyRotated> {
  const now = await doors.companyKey();
  /* Before any change of the company's key nothing is owed, and the chain is not read for it. */
  if (now.newest === 0) return { state: 'not-owed' };
  const first = await doors.onChain();
  const owed = rotationOwedIn(now, first);
  if (owed === null) return { state: 'not-owed' };
  if (owed === 'not-checked-here') return { state: owed };
  const { read, notClosed } = await runsPastTheirTimeClosed(doors, first);
  const previous = await keyInForceOnTheChain(doors, now, read);
  if (previous === null) return { state: 'in-force-not-held' };
  const outcome = await doors.govern({
    change: { kind: 'pay-key', commitment: owed.commitment },
    summary: ROTATION_SUMMARY,
    body: { commitment: owed.commitment },
    passOverDead: true,
    stopBeforeCarry: read.openRuns > 0,
    carry: (opened) => ({
      circuit: 'rotateCompanyKeys',
      commitment: owed.commitment,
      proposal: opened.chainId,
      proposalSalt: opened.salt,
      previousPayKey: previous,
      payKey: owed.key
    })
  });
  /* Carried, it is done only once every seat that published a sealing key holds the new key on the chain. */
  if (outcome.state === 'done') return { state: (await doors.sealed(owed.key)) ? 'carried' : 'carried-not-sealed' };
  if (notClosed !== null) return { state: 'runs-not-closed', runs: read.openRuns, why: notClosed };
  if (outcome.state === 'ready-to-carry') return { state: 'waits-for-runs', runs: read.openRuns };
  return { state: 'waiting-for-approvals' };
}

/**
 * Runs the pay key change in the upkeep; true once carried out, even with seals still owed. `left` marks work for a
 * later action. A seat that cannot check the change does nothing; one waiting on open runs tells the person.
 */
export async function payKeyTakenUp(
  ctx: Pick<StepContext, 'show'>,
  left: () => void,
  rotated: () => Promise<PayKeyRotated>,
  waits: () => void = () => undefined
): Promise<boolean> {
  let done: PayKeyRotated;
  try {
    done = await rotated();
  } catch (e) {
    if (e instanceof ActionStopped) throw e;
    left();
    return false;
  }
  if (done.state === 'in-force-not-held') left();
  if (done.state === 'waiting-for-approvals') waits();
  if (done.state === 'waits-for-runs')
    ctx.show({ key: 'act.upkeep.left.pay-key-waits-for-runs', values: { runs: done.runs } });
  if (done.state === 'runs-not-closed')
    ctx.show({ key: 'act.upkeep.left.pay-key-runs-not-closed', values: { runs: done.runs, why: done.why } });
  return done.state === 'carried' || done.state === 'carried-not-sealed';
}

/** The change of the pay key in a seat action's upkeep, through this wallet's own doors to the company. */
export function payKeyChangedInTheUpkeep(
  r: CompanyReach,
  ctx: Pick<StepContext, 'show' | 'signal'>,
  upkeep: {
    readonly rotationDoorsIn: (r: CompanyReach) => Promise<RotationDoors>;
    readonly left: () => void;
    /** Told when the change waits for other signers' approvals. */
    readonly waits: () => void;
    readonly pause: (ms: number, signal: AbortSignal) => Promise<void>;
    readonly sealed: (key: Hex) => Promise<boolean>;
  }
): Promise<boolean> {
  return payKeyTakenUp(
    ctx,
    upkeep.left,
    async () => {
      const rotation = await upkeep.rotationDoorsIn(r);
      const governance = governanceDoorsFor(r, (ms) => upkeep.pause(ms, ctx.signal));
      return payKeyRotatedHere({
        companyKey: () => companyKeyHere(rotation),
        onChain: rotation.onChain,
        leaf: async () => ownSeatIn(await rotation.records.directory(), rotation.material)?.seat,
        payKeyOpened: rotation.payKeyOpened,
        govern: (asked) => governOnDevice(governance, withCompanyKeys(asked, r.companyKeys)),
        sealed: upkeep.sealed,
        closedPastItsTime: closedFromTheOwnWallet(r)
      });
    },
    upkeep.waits
  );
}
