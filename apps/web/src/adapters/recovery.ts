import {
  type AccountAddress,
  type CompanyLabel,
  readAccountAddress,
  readCompanyLabel
} from 'midnight-identity/profile/company-label';
import type { TransitionStop } from 'vaults-core/midnight/record-tree.js';
import { PROPOSAL_ACTED } from 'vaults-web-shared/proposal-in-the-wallet.js';
import { isRecoveryParts, type RecoveryParts } from 'vaults-web-shared/recovery-file.js';
import {
  approveRecoveryInTheWallet,
  carryOutRecoveryInTheWallet,
  FILE_OPENED,
  FILE_REFUSED,
  type FileRefusal,
  HELD_ON_CHAIN,
  type HeldOnChain,
  raiseRecoveryInTheWallet,
  RECOVERY_ACT,
  RECOVERY_FILE_ACCEPT,
  RECOVERY_STATE,
  RECOVERY_WHY,
  RECOVERY_WITHIN,
  type RecoveryAct,
  recoveryFileName,
  recoveryFileTextOf,
  recoveryLatestAt,
  recoveryOutcomeOf,
  recoveryPartsInFile,
  recoveryPartsToldBy,
  type RecoveryState,
  recoveryTimePassed,
  recoveryUntil,
  type RecoveryWhy,
  recoveryWhyOf,
  type RecoveryWithin,
  STANDING_READ
} from 'vaults-web-shared/recovery-in-the-wallet.js';
import { saveFile } from 'vaults-web-shared/save-file.js';
import type { StartedFrom } from 'vaults-web-shared/tree-kept-here.js';
import type { RecordsHeldHere } from 'vaults-web-shared/vault-page-doors.js';
import type { ActOutcome } from 'vaults-web-shared/wallet-act.js';

import type { PageView } from './filing-judge.js';
import {
  companyKeysQuietlyFor,
  directoryWithItsRecordsFor,
  openedQuietly,
  sealedIn,
  walletIndexerIn
} from './filing-judge.js';
import { namedIn } from './filing-judge.js';
import { keyringFor, keysOnTheWayIn } from './keyring-person.js';
import { namedBefore } from './named-before.js';
import { READ, type Read } from './reads.js';
import { ACT_REFUSAL, type ActRefusal, refusalOf } from './refusals.js';
import { ACCOUNT_ORIGIN } from './session.js';
import { theVaultBuilder } from './vault-builder.js';

/* The recovery page's acts and reads: each act runs in the person's wallet, on the chain alone, and what a recovery file
   says is read from the chain every time, never from the file. */
export {
  FILE_OPENED,
  FILE_REFUSED,
  type FileRefusal,
  HELD_ON_CHAIN,
  PROPOSAL_ACTED as RECOVERED,
  RECOVERY_ACT,
  RECOVERY_FILE_ACCEPT,
  RECOVERY_STATE,
  RECOVERY_WHY,
  RECOVERY_WITHIN,
  type RecoveryAct,
  type RecoveryState,
  type RecoveryWhy,
  type RecoveryWithin,
  STANDING_READ
};
/** The range a recovery window may be set in, and the waits a recovery may be asked for within the window in force. */
export { daysUpTo, RECOVERY_WINDOW_RANGE } from 'vaults-core/midnight/recovery-window-record.js';
export { recoveryWithinUpTo } from 'vaults-web-shared/recovery-in-the-wallet.js';

/** A recovery this page holds: its parts, the last moment it may be carried out, and the name its file is saved under. */
export interface RecoveryHere {
  readonly parts: RecoveryParts;
  /** The last moment it may be carried out, as an ISO time. */
  readonly until: string;
  readonly fileName: string;
}

/** A recovery made from its parts; null where the parts are not a recovery's. */
const heldFrom = (parts: RecoveryParts): RecoveryHere | null =>
  isRecoveryParts(parts) ? { parts, until: recoveryUntil(parts), fileName: recoveryFileName(parts) } : null;

/** How a press on a recovery ended; `held` is the recovery the page holds after it, with its file. */
export type RecoveryActed =
  | {
      readonly of: typeof PROPOSAL_ACTED.done;
      readonly act: RecoveryAct;
      readonly state: RecoveryState | null;
      readonly approvals: number | null;
      readonly needed: number | null;
      readonly held: RecoveryHere | null;
    }
  | {
      readonly of: typeof PROPOSAL_ACTED.stopped;
      readonly act: RecoveryAct;
      readonly why: RecoveryWhy;
      readonly partial: boolean;
      readonly held: RecoveryHere | null;
    }
  | { readonly of: typeof PROPOSAL_ACTED.refused; readonly why: ActRefusal };

const refused = (why: ActRefusal): RecoveryActed => ({ of: PROPOSAL_ACTED.refused, why });

async function actedOf(
  act: RecoveryAct,
  ended: ActOutcome,
  named: Named,
  held: RecoveryHere | null
): Promise<RecoveryActed> {
  const parts = act === RECOVERY_ACT.raise ? recoveryPartsToldBy(named.record, named.account, ended.outcome) : null;
  const here = act === RECOVERY_ACT.raise ? (parts === null ? null : heldFrom(parts)) : held;
  if (ended.of === PROPOSAL_ACTED.done) {
    return { of: PROPOSAL_ACTED.done, act, ...recoveryOutcomeOf(ended), held: here };
  }
  const why = recoveryWhyOf(ended.refused);
  return {
    of: PROPOSAL_ACTED.stopped,
    act,
    why,
    partial: why === RECOVERY_WHY.mayBeSent || ended.unconfirmed > 0,
    held: here
  };
}

interface Named {
  readonly record: string;
  readonly company: CompanyLabel;
  readonly account: AccountAddress;
}

const onStepOf = (onStep?: (step: number, steps: number) => void) =>
  onStep === undefined ? {} : { onStep: (at: { step: number; steps: number }) => onStep(at.step, at.steps) };

const isThisCompanys = (held: RecoveryHere, named: Named): boolean =>
  held.parts.company === named.record && held.parts.account.toLowerCase() === named.account.toLowerCase();

/** Asks the person's wallet to raise a recovery of the company's records, to be carried out before `within` from now;
 * the file comes back on a stop as on a finish, wherever the wallet raised it. */
export async function raiseRecovery(
  personId: string,
  view: PageView,
  within: RecoveryWithin,
  onStep?: (step: number, steps: number) => void,
  now: () => number = Date.now
): Promise<RecoveryActed> {
  try {
    const seconds = RECOVERY_WITHIN.find((w) => w.id === within)?.seconds;
    if (seconds === undefined) return refused(ACT_REFUSAL.didNotFinish);
    const named = await namedBefore(personId, view);
    if (typeof named === 'string') return refused(named);
    const ended = await raiseRecoveryInTheWallet(
      { ...named, latest: recoveryLatestAt(now(), seconds) },
      ACCOUNT_ORIGIN,
      onStepOf(onStep)
    );
    return await actedOf(RECOVERY_ACT.raise, ended, named, null);
  } catch (e) {
    return refused(refusalOf(e));
  }
}

/** Ask the person's wallet to approve this recovery, and to carry it out in the same window if the approval is the last the account needs. */
export async function approveRecovery(
  personId: string,
  view: PageView,
  held: RecoveryHere,
  onStep?: (step: number, steps: number) => void
): Promise<RecoveryActed> {
  try {
    const named = await namedBefore(personId, view);
    if (typeof named === 'string') return refused(named);
    if (!isThisCompanys(held, named)) return refused(ACT_REFUSAL.didNotFinish);
    const ended = await approveRecoveryInTheWallet({ ...named, parts: held.parts }, ACCOUNT_ORIGIN, onStepOf(onStep));
    return await actedOf(RECOVERY_ACT.approve, ended, named, held);
  } catch (e) {
    return refused(refusalOf(e));
  }
}

/** Ask the person's wallet to carry this recovery out, if the chain counts the approvals the account needs; short of them it sends nothing. */
export async function carryOutRecovery(
  personId: string,
  view: PageView,
  held: RecoveryHere,
  onStep?: (step: number, steps: number) => void
): Promise<RecoveryActed> {
  try {
    const named = await namedBefore(personId, view);
    if (typeof named === 'string') return refused(named);
    if (!isThisCompanys(held, named)) return refused(ACT_REFUSAL.didNotFinish);
    const ended = await carryOutRecoveryInTheWallet({ ...named, parts: held.parts }, ACCOUNT_ORIGIN, onStepOf(onStep));
    return await actedOf(RECOVERY_ACT.carry, ended, named, held);
  } catch (e) {
    return refused(refusalOf(e));
  }
}

type RecoveryOpened =
  | { readonly of: typeof FILE_OPENED.opened; readonly held: RecoveryHere }
  | { readonly of: typeof FILE_OPENED.refused; readonly why: FileRefusal };

const notOpened = (why: FileRefusal): RecoveryOpened => ({ of: FILE_OPENED.refused, why });

/** The recovery a saved file holds, when it is a recovery of this company. Nothing in the file is believed: its standing is read from the chain. */
export async function openRecoveryFile(view: PageView, text: string): Promise<RecoveryOpened> {
  try {
    const read = recoveryPartsInFile(text);
    if (read.parts === undefined) return notOpened(read.why);
    const named = await namedIn(view);
    if (named === null) return notOpened(FILE_REFUSED.companyUnread);
    const { parts } = read;
    if (parts.company !== view.company || parts.account.toLowerCase() !== named.account.toLowerCase())
      return notOpened(FILE_REFUSED.notThisCompany);
    const held = heldFrom(parts);
    return held === null ? notOpened(FILE_REFUSED.unreadable) : { of: FILE_OPENED.opened, held };
  } catch {
    return notOpened(FILE_REFUSED.unreadable);
  }
}

/** Where the chain holds a recovery, as the account's own history shows it. */
export type RecoveryStanding =
  | {
      readonly of: typeof STANDING_READ.read;
      readonly held: HeldOnChain;
      readonly approvals: number;
      readonly needed: number | null;
      readonly outrun: boolean;
      readonly passed: boolean;
    }
  | { readonly of: typeof STANDING_READ.unread };

const unread: RecoveryStanding = { of: STANDING_READ.unread };

/** Where the chain holds this recovery now, and whether its last moment has passed; never throws, `unread` where it
 * cannot be read. The account may ask more approvals now than its hold did, which the wallet works out. */
export async function recoveryStanding(
  view: PageView,
  held: RecoveryHere,
  now: () => number = Date.now
): Promise<RecoveryStanding> {
  try {
    const named = await namedIn(view);
    if (named === null) return unread;
    const indexer = await walletIndexerIn(view);
    if (indexer === null) return unread;
    const id = held.parts.chainId.toLowerCase();
    const round = (await (await theVaultBuilder()).roundsOnChain({ account: named.account, indexer, chainIds: [id] }))[
      id
    ];
    if (round === undefined) return unread;
    return {
      of: STANDING_READ.read,
      held: round.held,
      approvals: round.approvals,
      needed: round.needed ?? null,
      outrun: round.outrun === true,
      passed: recoveryTimePassed(held.parts, now())
    };
  } catch {
    return unread;
  }
}

/** Save a recovery's file to the person's disk, under the name it carries, with `summary` in it for whoever reads it. */
export const saveRecoveryFile = (held: RecoveryHere, summary: string): void =>
  saveFile(held.fileName, recoveryFileTextOf(held.parts, summary));

/** Where the company's records stand on this device, as the recovery page tells it: how far they are checked, any stop,
 * a recovery's gap, the directory versions passed over and how many records wait for an anchor. */
export interface RecordsStates {
  readonly reached: number;
  readonly stopped: TransitionStop | null;
  readonly checkedFrom: StartedFrom | null;
  readonly recovered: { readonly resumedFrom: number; readonly gaveUpTo: number } | null;
  readonly notYetAnchored: number;
  readonly passedOver: readonly number[];
}

/** Reads the company's records afresh with the reader that tells a stop as a state; a read that cannot be made at all is
 * `unreadable`, saying nothing of why. Never throws. */
export async function readRecordsStates(personId: string, view: PageView): Promise<Read<RecordsStates>> {
  try {
    if (!(await keyringFor(personId))) return { of: READ.unreadable };
    const sealed = await sealedIn(view);
    const label = readCompanyLabel(sealed.companyLabel);
    const address = readAccountAddress(sealed.contractAddress);
    const keys = await keysOnTheWayIn(view.company);
    if (label === null || address === null || keys === null) return { of: READ.unreadable };
    const account = await openedQuietly(view, sealed);
    if (account === null) return { of: READ.unreadable };
    const viewingKey = await companyKeysQuietlyFor(view, sealed, { signingPublicKey: keys.signingPublicKey });
    const here = await directoryWithItsRecordsFor(view, label, address, viewingKey, async () => account)({});
    const records = here.records as RecordsHeldHere;
    return {
      of: READ.read,
      value: {
        reached: records.reached.seq,
        stopped: records.stopped,
        checkedFrom: records.checkedFrom ?? null,
        recovered:
          records.recovered === undefined
            ? null
            : { resumedFrom: records.recovered.resumedFrom.seq, gaveUpTo: records.recovered.gaveUpTo },
        notYetAnchored: records.notYetAnchored.length,
        passedOver: (here.passedOver ?? []).map((f) => f.version)
      }
    };
  } catch {
    return { of: READ.unreadable };
  }
}
