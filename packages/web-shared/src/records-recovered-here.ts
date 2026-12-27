/**
 * Raises, approves and carries out a recovery of the company's record anchor on the signers' own devices, reading
 * nothing through the company's service; the service only makes each step faster.
 */
import { type Hex, HEX64 } from 'vaults-core/core/crypto.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { EMPTY_HEAD } from 'vaults-core/midnight/record-manifest.js';
import {
  type CheckedHead,
  headStepOf,
  nextTreeHeader,
  type ResumesFrom,
  type TransitionStop,
  treeBatchOf,
  type TreeHeader
} from 'vaults-core/midnight/record-tree.js';
import { sameHeld } from 'vaults-core/midnight/record-tree-leaves.js';
import {
  durationSaid,
  RECOVERY_WINDOW_RANGE,
  windowWhenNoneInForce
} from 'vaults-core/midnight/recovery-window-record.js';

import {
  approveFromAFile,
  callStateHere,
  fileCheckedAgainstTheChain,
  type FromTheChainDoors,
  type ProposalFile,
  raiseFromTheChain,
  type SentBy,
  sentFromHere,
  standingNow
} from './governance-from-the-chain.js';
import type { AnchorsOnChain } from './governed-call-builder.js';
import { refusedBeforeSending } from './hand-over.js';
import type { TreeService } from './record-entered-here.js';
import { recoveryOf, recoverySummary } from './recovery-file.js';
import { type CheckedHeadsStore, type HeadersKeptStore, type KeptRecoveryWindow, keptWith } from './tree-kept-here.js';
import type { VaultBuilderClient } from './vault-worker-client.js';

/** What a recovery asks of this device, beside what any proposal read from the chain and a file does. */
export interface RecoveryDoors extends FromTheChainDoors {
  readonly builder: FromTheChainDoors['builder'] &
    Pick<VaultBuilderClient, 'recoverAnchor' | 'anchorTag' | 'anchorHeads' | 'lastRecovery'>;
  /**
   * This device's own read of the company's records: the last head it checked, and where and why it stopped. Absent
   * on a device that asks the company's service nothing: its standing is then read from `checked` and the chain.
   */
  readonly read?: () => Promise<{ readonly reached: CheckedHead; readonly stop: TransitionStop | null }>;
  /** The heads this device checked, kept on it: where its read stands when the service cannot be reached, or is not asked. */
  readonly checked?: CheckedHeadsStore;
  /** The account's history and who holds the account now, at the indexer the person's own wallet names. */
  readonly onChain: () => Promise<AnchorsOnChain>;
  /** Where this device keeps the headers it signed, to file again; absent, none is kept. */
  readonly headers?: HeadersKeptStore;
  /** Where the service keeps the company's headers; absent or refusing, the recovery's header is kept on this device only. */
  readonly tree?: Pick<TreeService, 'fileHeader' | 'refileHeader'>;
  readonly now?: () => Date;
  /** The recovery window this wallet kept as of the last records it checked (`KeptRecoveryWindow`); null when it kept none. */
  readonly window: () => Promise<KeptRecoveryWindow | null>;
}

/** Where this device's own read of the company's records stands, and whether the service could be reached for it. */
export interface OwnStanding {
  readonly reached: CheckedHead;
  readonly stop: TransitionStop | null;
  /** The service was not read from, or could not be: the read stands at the last head this device kept, stopped at the batch after it. */
  readonly serviceUnreached: boolean;
}

/**
 * This device's own read: the page's, or where the service cannot be reached or is asked nothing, the last head this
 * device checked and kept, stopped at the batch after it whenever the chain holds another head.
 */
async function ownStandingHere(
  doors: Pick<RecoveryDoors, 'accountId' | 'read' | 'checked' | 'onChain'>
): Promise<OwnStanding> {
  let unread: string;
  if (doors.read === undefined) {
    unread = "this device asks the company's service nothing for a recovery";
  } else {
    try {
      return { ...(await doors.read()), serviceUnreached: false };
    } catch (e) {
      unread = `this device could not read the company's records (${messageOf(e)})`;
    }
  }
  const kept = await doors.checked?.read(doors.accountId);
  if (kept === undefined || kept === null) {
    throw new Error(
      `${unread} and keeps no head of them it checked, ` +
        'so it cannot say where they stopped. Open the company on a device that has read its records before'
    );
  }
  const { landed } = await doors.onChain();
  const head = landed.length === 0 ? EMPTY_HEAD : landed[landed.length - 1]!.head.toLowerCase();
  const reached = kept.latest;
  const what =
    doors.read === undefined ? "the company's service was not asked" : "the company's service could not be reached";
  return {
    reached,
    serviceUnreached: true,
    stop: head === reached.head ? null : { stop: 'not-given', seq: reached.seq + 1, what }
  };
}

/**
 * Why this device may not raise, approve or carry out a recovery resuming from `resumesFrom`, or null when it may: it
 * resumes from a header this device checked, and the next is one it cannot check, so no device gives up a checkable batch.
 */
export function recoveryRefusal(own: OwnStanding, resumesFrom: ResumesFrom): string | null {
  if (own.stop === null) {
    return (
      "this device reads the company's records up to the head the chain holds, so nothing is stopped and nothing needs recovering. " +
      'Do not approve it; ask the signer who raised it what their device shows'
    );
  }
  if (own.stop.stop === 'unreadable') {
    return (
      `this device has not opened a key of the company it needs to check batch ${own.stop.seq + 1}, which another signer's device may read well, ` +
      'and a recovery would give it up. Open the company with your wallet first, or wait to be admitted, then try again. ' +
      'If every signer sees the same, a recovery raised from a wallet, which asks the service nothing, is the way past it'
    );
  }
  if (own.reached.seq > resumesFrom.seq) {
    return (
      `this device checked batch ${resumesFrom.seq + 1}, the one after the batch this recovery resumes from, and a recovery would give it up. ` +
      'Do not approve it; ask the signer who raised it why their device could not check it'
    );
  }
  if (own.reached.seq < resumesFrom.seq) {
    return (
      `this device has checked the company's records only up to batch ${own.reached.seq}, before batch ${resumesFrom.seq} the recovery resumes from, ` +
      "so it cannot say that batch is the company's. Reload the page so it checks further, then try again"
    );
  }
  if (own.reached.head !== resumesFrom.head.toLowerCase() || own.reached.root !== resumesFrom.root.toLowerCase()) {
    return (
      `this device checked batch ${resumesFrom.seq} as another batch than the one the recovery resumes from. ` +
      'Do not approve it; ask the signer who raised it what their device shows'
    );
  }
  if (own.stop.seq !== resumesFrom.seq + 1) {
    return `this device stops at batch ${own.stop.seq}, not at the batch after the one the recovery resumes from. Reload the page, then try again`;
  }
  return null;
}

/** What the service's absence means for a step taken without it, said to the person, who chooses to go on. */
const WITHOUT_THE_SERVICE =
  "the company's service could not be reached, so this device could not ask it for the batch after the last one it checked; " +
  'going on gives that batch up as one no device here can check. Choose to go on without the service only if it stays unreachable';

/** The same choice for a device that asks the service nothing: it has the batch after the last one it checked from nobody. */
const NOT_ASKING_THE_SERVICE =
  "this device asks the company's service nothing for a recovery, so it has checked no batch after the last one it kept; " +
  "going on gives up every batch the chain anchored after that one, unchecked by this device, whether or not another signer's device could check it. " +
  'Choose to go on without the service only if you mean to';

/** The device's own read, held to the rule (`recoveryRefusal`) and, without the service, to the person's choice to go on. */
async function standingFor(
  doors: RecoveryDoors,
  resumesFrom: ResumesFrom,
  withoutTheService: boolean
): Promise<OwnStanding> {
  const own = await ownStandingHere(doors);
  const why = recoveryRefusal(own, resumesFrom);
  if (why !== null) throw new Error(`${why}. Nothing was built or sent`);
  if (own.serviceUnreached && !withoutTheService) {
    throw new Error(
      `${doors.read === undefined ? NOT_ASKING_THE_SERVICE : WITHOUT_THE_SERVICE}. Nothing was built or sent`
    );
  }
  return own;
}

/**
 * The head the latest recovery carried out wrote (zero bytes before any), read off the account's state at the wallet's
 * indexer and never from the service, with that state for a call to be built on.
 */
async function latestRecoveryHere(
  doors: RecoveryDoors
): Promise<{ readonly head: string; readonly chain: Awaited<ReturnType<typeof callStateHere>> }> {
  const chain = await callStateHere(doors);
  const head = String(await doors.builder.lastRecovery({ accountState: chain.accountState })).toLowerCase();
  if (!HEX64.test(head)) {
    throw new Error(
      "the account's latest recovery could not be read from its state. Nothing was built or sent. Reload the page to use the current build"
    );
  }
  return { head, chain };
}

/**
 * Refuses a recovery naming a latest recovery the account no longer holds, before anything is built: the account would
 * refuse it after the fee; both heads are shown, since a device whose indexer is behind reads an older one.
 */
const refusedVoid = (approved: string, latest: string, step: string): void => {
  if (approved !== latest) {
    throw new Error(
      `this recovery names ${approved} as the head the latest recovery carried out wrote, and the account at your wallet's indexer holds ${latest}, ` +
        `so as this device reads it, it is void and the account would refuse it; ${step} could only spend a fee. Nothing was built or sent. ` +
        'If your wallet has not caught up with the chain, wait until it has and try again. Otherwise another recovery carried out has replaced the one it names: ' +
        "raise it again, and have it approved, once this device's read of the account is current; a recovery raised from an indexer behind the chain names the same old head, and is void too"
    );
  }
};

/** A recovery refused because the window the records name was not read for the batch it resumes from. */
export class RecoveryWindowNotRead extends Error {}

/**
 * How far ahead a recovery's last time may be: the recovery window this wallet kept for the batch it resumes from, the
 * range's longest with none kept, `windowWhenNoneInForce` with none in force; a window it cannot open refuses it.
 */
async function recoveryHorizonSeconds(
  doors: Pick<RecoveryDoors, 'window'>,
  at: { readonly seq: number; readonly head: string }
): Promise<number> {
  const kept = await doors.window();
  if (kept === null || kept.head.toLowerCase() !== at.head.toLowerCase()) return RECOVERY_WINDOW_RANGE.longest;
  if (kept.unread !== undefined) {
    throw new RecoveryWindowNotRead(
      `this wallet could not read the company's recovery window as of batch ${at.seq}, the batch the recovery resumes from (${kept.unread.replace(/\.\s*$/u, '')}), ` +
        "so it holds no length for the recovery. Nothing was built or sent. Do an act on this company in your wallet that does the company's upkeep " +
        '(for example setting the recovery window), while its service answers: its last step reads the window again. Then try again'
    );
  }
  return kept.seconds ?? windowWhenNoneInForce();
}

/** The time this device reads now, in whole seconds since 1970, as the chain's block time counts them. */
const secondsNow = (doors: Pick<RecoveryDoors, 'now'>): number =>
  Math.floor((doors.now ?? (() => new Date()))().getTime() / 1000);

/** Refuses a recovery whose last time has passed by this device's clock; the chain judges again by its own. */
const refusedPast = (doors: Pick<RecoveryDoors, 'now'>, latest: number, step: string): void => {
  if (secondsNow(doors) >= latest) {
    throw new Error(
      `the time to carry out this recovery passed at ${new Date(latest * 1000).toISOString()}, so ${step} cannot carry it out. ` +
        'Nothing was built or sent. Ask the signer who raised it to raise it again, with a later time'
    );
  }
};

/**
 * Raises a recovery from this device, resuming from the last header it checked and naming its last time and the latest
 * recovery's head, both of which the approvals bind; answers the file to hand the other signers.
 */
export async function raiseRecoveryHere(
  doors: RecoveryDoors,
  input: { readonly latest: Date; readonly withoutTheService?: boolean }
): Promise<{ readonly file: ProposalFile; readonly sentBy: SentBy }> {
  const latest = Math.floor(input.latest.getTime() / 1000);
  if (!Number.isSafeInteger(latest) || latest <= secondsNow(doors)) {
    throw refusedBeforeSending(
      new Error('the last time to carry out a recovery must be later than now. Nothing was sent. Choose a later time')
    );
  }
  const own = await ownStandingHere(doors);
  if (own.reached.seq < 0) {
    throw refusedBeforeSending(
      new Error(
        "this device has checked no batch of the company's records, so there is nothing a recovery could resume from. Nothing was sent"
      )
    );
  }
  const horizon = await recoveryHorizonSeconds(doors, own.reached);
  if (latest > secondsNow(doors) + horizon) {
    throw refusedBeforeSending(
      new Error(
        `the last time to carry out a recovery may be at most ${durationSaid(horizon)} from now, the company's recovery window. Nothing was sent. Choose a nearer time`
      )
    );
  }
  const resumesFrom: ResumesFrom = { seq: own.reached.seq, head: own.reached.head, root: own.reached.root };
  const standing = await standingFor(doors, resumesFrom, input.withoutTheService === true);
  const { head: lastRecovery } = await latestRecoveryHere(doors);
  const random = doors.random ?? ((n: number) => crypto.getRandomValues(new Uint8Array(n)));
  const salt = Array.from(random(32), (b) => b.toString(16).padStart(2, '0')).join('') as Hex;
  const raisedAt = (doors.now ?? (() => new Date()))().getTime();
  const header = await recoveryHeaderKeptHere(doors, standing.reached, { salt, raisedAt });
  return raiseFromTheChain(doors, {
    change: {
      kind: 'recover-anchor',
      resumesFrom: resumesFrom.head,
      latest: String(latest),
      lastRecovery,
      batch: treeBatchOf(header)
    },
    summary: recoverySummary(resumesFrom.seq, latest),
    resumesFrom,
    salt,
    raisedAt: String(raisedAt)
  });
}

/** The head the chain holds now, the empty head before any anchor. */
const chainHeadOf = (onChain: AnchorsOnChain): Hex =>
  (onChain.landed.length === 0 ? EMPTY_HEAD : onChain.landed[onChain.landed.length - 1]!.head).toLowerCase() as Hex;

/** What a recovery's header is made from besides the chain and the seat: the file's salt and the time it was raised. */
interface RaisedWith {
  readonly salt: Hex;
  readonly raisedAt: number;
}

/**
 * The recovery's header under this seat's tag and key, the chain's head and holders now, and the file's salt and time:
 * the same on every device of the seat while the chain has not moved, so its batch says which seat raised it.
 */
async function recoveryHeaderOf(
  doors: RecoveryDoors,
  before: CheckedHead,
  raised: RaisedWith,
  onChain: AnchorsOnChain
): Promise<TreeHeader> {
  const made = nextTreeHeader(
    {
      company: doors.accountId,
      before,
      entries: [],
      current: new Map(),
      proof: { siblings: [] },
      priorChain: () => undefined,
      held: onChain.now,
      at: new Date(raised.raisedAt).toISOString(),
      tag: (await doors.builder.anchorTag({ account: doors.account, material: doors.material })) as Hex,
      recovery: { previous: chainHeadOf(onChain), salt: raised.salt }
    },
    doors.material.signingSecret as Hex
  );
  if (made === null) {
    throw refusedBeforeSending(
      new Error("the recovery's header could not be made. Nothing was sent. Reload the page to use the current version")
    );
  }
  return made.header;
}

/** Makes the recovery's header as it is raised and keeps it here, refusing the raise when it cannot be read back. */
async function recoveryHeaderKeptHere(
  doors: RecoveryDoors,
  before: CheckedHead,
  raised: RaisedWith
): Promise<TreeHeader> {
  if (doors.headers === undefined) {
    throw refusedBeforeSending(
      new Error(
        "this device keeps no headers of the company's records, so it could not carry out a recovery it raised. Nothing was sent. " +
          'Raise it from your wallet'
      )
    );
  }
  const header = await recoveryHeaderOf(doors, before, raised, await doors.onChain());
  await doors.headers.signed(
    doors.accountId,
    keptWith(
      header,
      () => undefined,
      () => undefined
    )
  );
  if ((await headerRaisedHere(doors, before, treeBatchOf(header))) === undefined) {
    throw refusedBeforeSending(
      new Error(
        "this device could not keep the recovery's header, which carrying it out needs. Nothing was sent. " +
          "Raise it from your wallet, or from a browser that keeps this site's data"
      )
    );
  }
  return header;
}

/** Approves a recovery from its file, only where this device's read holds to the rule and the latest recovery still matches. */
export async function approveRecoveryHere(
  doors: RecoveryDoors,
  file: ProposalFile,
  input: { readonly withoutTheService?: boolean } = {}
): Promise<{ readonly sentBy: SentBy; readonly approvalsBefore: number }> {
  const { resumesFrom, latest, lastRecovery } = recoveryOf(file);
  refusedPast(doors, latest, 'approving it now');
  const horizon = await recoveryHorizonSeconds(doors, resumesFrom);
  if (latest > secondsNow(doors) + horizon) {
    throw new Error(
      `this recovery may be carried out until ${new Date(latest * 1000).toISOString()}, more than ${durationSaid(horizon)} after now, the company's recovery window, ` +
        "so this device does not approve it: an approval good for that long could be carried out long after the company's records have moved on. " +
        'Nothing was built or sent. Ask the signer who raised it to raise it again with a nearer time'
    );
  }
  return approveFromAFile(doors, file, async () => {
    refusedVoid(lastRecovery, (await latestRecoveryHere(doors)).head, 'approving it');
    await standingFor(doors, resumesFrom, input.withoutTheService === true);
  });
}

/** A recovery carried out: its header, the account's new head, how the call went, whether the service kept the header. */
interface RecoveryCarriedOut {
  readonly header: TreeHeader;
  readonly head: Hex;
  readonly sentBy: SentBy;
  readonly filed: boolean;
  readonly placement: 'guaranteed' | 'fallible';
}

/**
 * A carrying out the account refused as the chain took it, or that another anchor beat: nothing was written and the
 * recovery is still open; a call seen refused in its fallible section paid its fee.
 */
export class RecoveryNotCarriedOut extends Error {}

/** What the chain shows of a carrying out sent from this device. */
type CarriedOutOnTheChain = 'landed' | 'another' | { readonly beaten: boolean; readonly feePaid: boolean };

/**
 * What the chain shows of this carrying out at the wallet's indexer, or null while it shows nothing: landed, beaten by
 * another anchor, refused with its fee paid, or closed by another device or a withdrawal.
 */
const carriedOutOnTheChain =
  (doors: RecoveryDoors, chainId: string, previous: Hex, head: Hex, failedBefore: number) =>
  async (): Promise<CarriedOutOnTheChain | null> => {
    const paidIn = (s: { readonly failedCalls?: readonly string[] }): boolean =>
      (s.failedCalls ?? []).filter((c) => c === 'recoverAnchor').length > failedBefore;
    const standing = await standingNow(doors, chainId);
    const { landed } = await doors.onChain();
    if (standing.held === 'open') {
      const now = (landed.length === 0 ? EMPTY_HEAD : landed[landed.length - 1]!.head).toLowerCase();
      if (now === previous) return paidIn(standing) ? { beaten: false, feePaid: true } : null;
      // The head moved: the proposal is read again, so this device's own call landing between the two reads is not
      // read as beaten, and the second read says whether its fee was paid.
      const again = await standingNow(doors, chainId);
      if (again.held === 'open') return { beaten: true, feePaid: paidIn(again) };
    }
    if ((await doors.onChain()).landed.some((l) => l.head.toLowerCase() === head)) return 'landed';
    return standing.held === 'never' ? null : 'another';
  };

/** Refuses a carrying out the chain did not take as this device sent it, saying what is still open and until when. */
function refuseACarryingOutNotLanded(went: CarriedOutOnTheChain, latest: number): void {
  const until = new Date(latest * 1000).toISOString();
  if (typeof went === 'object' && went.beaten) {
    throw new RecoveryNotCarriedOut(
      `another anchor of the company's records got there first, so this carrying out wrote nothing${went.feePaid ? ' and its fee was paid' : ''}. ` +
        'The head the recovery was raised on has moved, so it is void: raise it again and have it approved'
    );
  }
  if (typeof went === 'object') {
    throw new RecoveryNotCarriedOut(
      "the company's account refused this carrying out as the chain took it - its time had passed, who holds the account " +
        `changed, or another recovery was carried out, since it was built - so it wrote nothing and its fee was paid. The recovery is still open: reload the page and carry it out again before ${until}, ` +
        'or, if that time has passed, ask the signer who raised it to raise it again'
    );
  }
  if (went === 'another') {
    throw new Error(
      'the chain no longer holds this recovery open, and the head this device sent is not on it: it was withdrawn or closed before this carrying out landed. ' +
        "Reload the page to read the company's records as they stand"
    );
  }
}

/** The header this device made and kept as it raised the recovery whose batch the signers approved, if it did. */
async function headerRaisedHere(
  doors: Pick<RecoveryDoors, 'accountId' | 'headers'>,
  resumesFrom: ResumesFrom,
  batch: string
): Promise<TreeHeader | undefined> {
  const kept = (await doors.headers?.at(doors.accountId, resumesFrom.seq + 1)) ?? [];
  return kept.find((k) => k.header.kind === 'recovery' && treeBatchOf(k.header) === batch)?.header;
}

/** The header this seat makes again for the recovery `file` names, from the file and the chain, as `before` stands. */
async function headerOfThisSeat(
  doors: RecoveryDoors,
  before: CheckedHead,
  file: ProposalFile,
  onChain: AnchorsOnChain
): Promise<TreeHeader> {
  const { salt, raisedAt } = recoveryOf(file);
  return recoveryHeaderOf(doors, before, { salt: salt as Hex, raisedAt }, onChain);
}

/** Whether this seat raised the recovery `file` names and the chain has not moved since, so this device can carry it out. */
export const raisedHere = async (doors: RecoveryDoors, file: ProposalFile): Promise<boolean> => {
  const { resumesFrom, batch } = recoveryOf(file);
  if ((await headerRaisedHere(doors, resumesFrom, batch)) !== undefined) return true;
  const own = await ownStandingHere(doors);
  if (own.reached.seq !== resumesFrom.seq) return false;
  return treeBatchOf(await headerOfThisSeat(doors, own.reached, file, await doors.onChain())) === batch;
};

/** Why the header the approvals name cannot be made here, in words that say what to do; `kept` is this device's own. */
function notThisSeatsHeader(kept: TreeHeader | undefined, onChain: AnchorsOnChain): string {
  const refused =
    'so the account would refuse it and carrying it out could only spend a fee. Nothing was built or sent.';
  if (kept !== undefined && chainHeadOf(onChain) !== kept.previous) {
    return `the company's records were anchored again after this recovery was raised, ${refused} Raise the recovery again, and have it approved`;
  }
  if (kept !== undefined && !sameHeld(kept.held, onChain.now)) {
    return (
      `who holds the account changed after this recovery was raised - a signer seated or removed, or the threshold changed - ${refused} ` +
      'Do not carry it out again: raise the recovery again, and have it approved'
    );
  }
  return (
    'this seat did not raise this recovery, or the records were anchored again or who holds the account changed since it was, ' +
    'so this device cannot make the header its approvals name. Nothing was built or sent. ' +
    "Carry it out from the raising seat's wallet; if it cannot, raise the recovery again from a seat's wallet and have it approved"
  );
}

/**
 * Carries out an approved recovery from any device of the seat that raised it, its header made again from the file and
 * the chain; the call is built so the account refuses it before it is sent, and believed once the chain shows it.
 */
export async function carryOutRecoveryHere(
  doors: RecoveryDoors,
  file: ProposalFile,
  input: { readonly withoutTheService?: boolean } = {}
): Promise<RecoveryCarriedOut> {
  const { resumesFrom, latest, lastRecovery, batch } = recoveryOf(file);
  refusedPast(doors, latest, 'carrying it out now');
  const { standing } = await fileCheckedAgainstTheChain(doors, file);
  refusedVoid(lastRecovery, (await latestRecoveryHere(doors)).head, 'carrying it out');
  const own = await standingFor(doors, resumesFrom, input.withoutTheService === true);
  const company = doors.accountId;
  const onChain = await doors.onChain();
  const header = await headerOfThisSeat(doors, own.reached, file, onChain);
  if (treeBatchOf(header) !== batch) {
    throw new Error(notThisSeatsHeader(await headerRaisedHere(doors, resumesFrom, batch), onChain));
  }
  const chainHead = header.previous;
  const head = String(
    (await doors.builder.anchorHeads({ after: [headStepOf(header)] })).after[0]!
  ).toLowerCase() as Hex;
  /* Read again off the state the call is built on: a recovery carried out since the read above voids this one too. */
  const { head: latestNow, chain } = await latestRecoveryHere(doors);
  refusedVoid(lastRecovery, latestNow, 'carrying it out');
  // Built before anything is filed or sent, so where the account refuses it the builder says why in its own words.
  const built = await doors.builder.recoverAnchor({
    account: chain.account,
    material: doors.material,
    chain,
    previous: chainHead,
    batch,
    held: { approvals: header.held.approvals, signerRoot: header.held.signerRoot },
    resumesFrom: resumesFrom.head,
    latest: String(latest),
    lastRecovery,
    proposal: file.chainId,
    proposalSalt: file.salt
  });
  let filed = false;
  try {
    /* A repair as the recovery files it: through the view it never ends the read the carrying out stands on. */
    if (doors.tree?.refileHeader !== undefined) filed = await doors.tree.refileHeader(company, header);
    else if (doors.tree !== undefined) {
      await doors.tree.fileHeader(company, header);
      filed = true;
    }
  } catch {
    /* the service would not keep it: kept here, and filed again when it can be */
  }
  const failedBefore = (standing.failedCalls ?? []).filter((c) => c === 'recoverAnchor').length;
  const { sentBy, went } = await sentFromHere(
    doors,
    built.tx,
    carriedOutOnTheChain(doors, file.chainId, chainHead, head, failedBefore)
  );
  refuseACarryingOutNotLanded(went, latest);
  return { header, head, sentBy, filed, placement: built.placement };
}
