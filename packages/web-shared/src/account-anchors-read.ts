/**
 * **THE COMPANY'S RECORD ANCHOR, READ OFF THE ACCOUNT'S OWN STATE AND HISTORY**: the signers' root, who holds
 * a batch, the heads after a batch, the last recovery, each anchor that landed and how the account was deployed.
 */
import { authorityIn } from 'midnight-identity/profile/contract-authority';

import type { Ledger } from '../../../contracts/managed/contract/index.js';
import { LATER_STEP_CIRCUITS } from '../../../src/midnight/deferral.js';
import { HEX64 } from '../../../src/midnight/directory-change-shape.js';
import type { BatchHolders } from '../../../src/midnight/record-manifest.js';
import type { CommitteeKey } from '../../../src/midnight/seat-directory.js';
import type { VouchingRun } from './account-calls-read.js';
import type { RemovalOnChain } from './account-rounds-read.js';
import { bytesOf, hexOf } from './governance-payload.js';
import { type GovernedCallDeps, ZERO_32 } from './governed-call-builder.js';

/* ── THE COMPANY'S RECORD ANCHOR, MOVED ON FROM THIS DEVICE ──────────────────── */

/** Thrown, with nothing built or sent, when an anchor call - or a recovery, `recovery` - cannot be made as this device would send it. */
export class AnchorNotBuilt extends Error {
  constructor(why: string, options?: { cause?: unknown; recovery?: boolean }) {
    super(
      `${options?.recovery === true ? "the recovery of the company's records was not carried out" : "the company's records were not anchored"}: ${why}. ` +
        'Nothing was built or sent.',
      options
    );
    this.name = 'AnchorNotBuilt';
  }
}

export const anchorPure = (deps: Pick<GovernedCallDeps, 'accountPure'>) => {
  const {
    anchorKey,
    anchorHeadOf,
    anchorHeldOf,
    anchorRecoveredOf,
    anchorTagOf,
    anchorSeatKey,
    signerPublicKey,
    vacantSlot,
    slotOf
  } = deps.accountPure;
  if (
    typeof anchorKey !== 'function' ||
    typeof anchorHeadOf !== 'function' ||
    typeof anchorHeldOf !== 'function' ||
    typeof anchorRecoveredOf !== 'function' ||
    typeof anchorTagOf !== 'function' ||
    typeof anchorSeatKey !== 'function' ||
    typeof signerPublicKey !== 'function' ||
    typeof vacantSlot !== 'function' ||
    typeof slotOf !== 'function'
  ) {
    throw new AnchorNotBuilt(
      "this device was not given the account's functions for its record anchor. Reload the page to use the " +
        'current build'
    );
  }
  return {
    anchorKey,
    anchorHeadOf,
    anchorHeldOf,
    anchorRecoveredOf,
    anchorTagOf,
    anchorSeatKey,
    signerPublicKey,
    vacantSlot,
    slotOf
  };
};

/** A signer tree's root as a header names it: the field, as 64 hex digits, big-endian. */
const rootHexOf = (field: bigint): string => field.toString(16).padStart(64, '0');
export const rootOfHex = (hex: string): { field: bigint } => {
  const h = String(hex).toLowerCase();
  if (!HEX64.test(h))
    throw new AnchorNotBuilt("the batch does not name the root of the account's signers as it was judged");
  return { field: BigInt(`0x${h}`) };
};

/**
 * The root of a signer tree holding `signers` slot by slot from slot 0, as a header names a root: a tree of height
 * ten with each leaf hashed as the chain hashes it, as the account's own signer tree is.
 */
export function signerRootOf(deps: Pick<GovernedCallDeps, 'accountTree'>, signers: readonly string[]): string {
  const T = deps.accountTree;
  if (T === undefined)
    throw new AnchorNotBuilt(
      "this device was not given the account's signer tree. Reload the page to use the current build"
    );
  const bytes = new T.CompactTypeBytes(32);
  let tree = new T.StateBoundedMerkleTree(10);
  signers.forEach((leaf, slot) => {
    const b = bytesOf('leaf', String(leaf).toLowerCase());
    tree = tree.update(BigInt(slot), { value: bytes.toValue(b), alignment: bytes.alignment() });
  });
  const root = tree.rehash().root();
  if (root === undefined) throw new AnchorNotBuilt("the root of the account's signers could not be worked out");
  return rootHexOf(T.CompactTypeMerkleTreeDigest.fromValue(root.value).field);
}

/** Whether a header's leaves, slot by slot, make the signer-tree root it names: only then are they the account's. */
export function signersMakeTheirRoot(deps: Pick<GovernedCallDeps, 'accountTree'>, held: BatchHolders): boolean {
  if (deps.accountTree === undefined) signerRootOf(deps, []);
  try {
    return signerRootOf(deps, held.signers) === String(held.signerRoot).toLowerCase();
  } catch {
    return false;
  }
}

/**
 * Who holds the account in one of its states as a batch's header names them: the approvals it requires, its signer
 * tree's root, and each slot's leaf up to the first free one (the vacant-slot leaf where no signer sits).
 */
export function batchHoldersIn(
  deps: Pick<GovernedCallDeps, 'accountPure' | 'accountLedger' | 'runtimeState'>,
  accountState: Uint8Array
): BatchHolders {
  const P = anchorPure(deps);
  if (deps.accountLedger === undefined) throw new AnchorNotBuilt("this device was not given the account's reader");
  const view = deps.accountLedger(deps.runtimeState.deserialize(accountState).data) as {
    threshold: bigint;
    signers: { root(): { field: bigint } | undefined; firstFree(): bigint; findPathForLeaf(leaf: Uint8Array): unknown };
    signerLeaves: Iterable<Uint8Array>;
  };
  const root = view.signers.root();
  if (root === undefined) throw new AnchorNotBuilt("the account's signers could not be read from its state");
  const free = Number(view.signers.firstFree());
  const vacant = hexOf(P.vacantSlot());
  const signers: string[] = Array.from({ length: free }, () => vacant);
  for (const leaf of view.signerLeaves) {
    const path = view.signers.findPathForLeaf(leaf);
    const slot = path === undefined ? -1 : Number(P.slotOf(path));
    if (!(slot >= 0 && slot < free))
      throw new AnchorNotBuilt("a seated signer's slot could not be read from the account's state");
    signers[slot] = hexOf(leaf);
  }
  return { approvals: Number(view.threshold), signerRoot: rootHexOf(root.field), signers };
}

/** The head an account's roles hold under the anchor's own `key`: thirty-two zero bytes before the first anchor. */
export const anchorHeadOf = (roles: Pick<Ledger['signerRoles'], 'member' | 'lookup'>, key: Uint8Array): string =>
  roles.member(key) ? hexOf(roles.lookup(key)) : hexOf(ZERO_32);

/**
 * The head a state holds under the anchor's own key (thirty-two zero bytes before the first anchor) and the tag of the
 * seat that moved it there, null before the first.
 */
export const headInState = (
  deps: Pick<GovernedCallDeps, 'accountPure' | 'accountLedger' | 'runtimeState'>,
  accountState: Uint8Array
): { readonly head: string; readonly tag: string | null } => {
  const P = anchorPure(deps);
  if (deps.accountLedger === undefined) throw new AnchorNotBuilt("this device was not given the account's reader");
  const view = deps.accountLedger(deps.runtimeState.deserialize(accountState).data);
  const key = P.anchorKey();
  const seat = P.anchorSeatKey();
  return {
    head: anchorHeadOf(view.signerRoles, key),
    tag: view.signerRoles.member(seat) ? hexOf(view.signerRoles.lookup(seat)) : null
  };
};

/** The head a state holds under the anchor's own key, as a raise passes it: thirty-two zero bytes before the first. */
export function anchorHeadIn(
  deps: Pick<GovernedCallDeps, 'accountPure' | 'accountLedger' | 'runtimeState'>,
  accountState: Uint8Array
): string {
  const key = deps.accountPure.anchorKey;
  if (deps.accountLedger === undefined || typeof key !== 'function') {
    throw new Error(
      "this device was not given the account's reader for its record anchor, so nothing was raised. Reload the page"
    );
  }
  return anchorHeadOf(deps.accountLedger(deps.runtimeState.deserialize(accountState).data).signerRoles, key());
}

/**
 * The head the latest recovery carried out wrote, as one state holds it (hex; zero bytes before any): a recovery names
 * it and is carried out only while the account still holds it, since the account refuses any other after the fee.
 */
export function lastRecoveryIn(
  deps: Pick<GovernedCallDeps, 'accountPure' | 'accountLedger' | 'runtimeState'>,
  accountState: Uint8Array
): string {
  const key = deps.accountPure.lastRecoveryKey;
  if (deps.accountLedger === undefined || typeof key !== 'function') {
    throw new Error(
      "this device was not given the account's reader for its latest recovery, so no recovery was raised or carried out. " +
        'Reload the page to use the current build'
    );
  }
  const view = deps.accountLedger(deps.runtimeState.deserialize(accountState).data) as {
    signerRoles: { member(key: Uint8Array): boolean; lookup(key: Uint8Array): Uint8Array };
  };
  const at = key.call(deps.accountPure);
  return view.signerRoles.member(at) ? hexOf(view.signerRoles.lookup(at)) : hexOf(ZERO_32);
}

/** The seats a header's leaves name: every leaf but the account's vacant-slot one. */
export function seatsNamedBy(deps: Pick<GovernedCallDeps, 'accountPure'>, signers: readonly string[]): string[] {
  const vacant = hexOf(anchorPure(deps).vacantSlot());
  return signers.map((l) => String(l).toLowerCase()).filter((l) => l !== vacant);
}

/**
 * One step of the account's head as asked: the head before, a header's digest, who held the account as it was judged,
 * the anchoring seat's tag, and for a recovery the head it resumes from.
 */
export interface HeadStepAsked {
  readonly previous: string;
  readonly batch: string;
  readonly held: BatchHolders;
  readonly tag: string;
  readonly resumesFrom?: string;
}

/**
 * The head after each batch asked about, made with the account's own functions, and the seats its holders' leaves name
 * where they make the root the header names (null where not); the same seats for each of `holders`. Reads no chain.
 */
export function anchorHeadsAfter(
  deps: Pick<GovernedCallDeps, 'accountPure' | 'accountTree'>,
  input: {
    readonly after: readonly HeadStepAsked[];
    readonly holders?: readonly BatchHolders[];
  }
): { after: string[]; seats: (string[] | null)[]; holderSeats: (string[] | null)[] } {
  const P = anchorPure(deps);
  /* A batch whose holders the account's own functions refuse - a root that is no field element - folds to the empty head, which no batch on the chain's path ever leaves, so it is passed over and never believed. */
  const seatsOf = (held: BatchHolders): string[] | null =>
    signersMakeTheirRoot(deps, held) ? seatsNamedBy(deps, held.signers) : null;
  const headAfter = (x: HeadStepAsked): string => {
    try {
      const previous = bytesOf('head', String(x.previous).toLowerCase());
      const batch = bytesOf('batch', String(x.batch).toLowerCase());
      const tag = bytesOf('tag', String(x.tag).toLowerCase());
      const approvals = BigInt(x.held.approvals);
      const root = rootOfHex(x.held.signerRoot);
      return hexOf(
        P.anchorHeadOf(
          previous,
          x.resumesFrom === undefined
            ? P.anchorHeldOf(batch, approvals, root, tag)
            : P.anchorRecoveredOf(batch, approvals, root, tag, bytesOf('head', String(x.resumesFrom).toLowerCase()))
        )
      );
    } catch {
      return hexOf(ZERO_32);
    }
  };
  return {
    after: input.after.map(headAfter),
    seats: input.after.map((x) => seatsOf(x.held)),
    holderSeats: (input.holders ?? []).map(seatsOf)
  };
}

/**
 * One head the account's history shows: the head the last anchor call of a block left, and that block; who judged a
 * batch is never read off these states, only from the header the call checked.
 */
export interface AnchorLanded {
  readonly head: string;
  /** The approvals a change of who is seated needed in the state this head's block left; a bar changed in it shows changed. */
  readonly seatBar: number;
  /** The tag of the seat that moved the head there, as the account wrote it beside the head; absent where a test's chain names none. */
  readonly tag?: string;
  readonly height: number;
  readonly at: number;
  /**
   * How many calls to move the anchor this head's block held, whatever their results, where the history names its calls;
   * with more than one, the tag is the block's last anchoring seat's.
   */
  readonly anchorsInBlock?: number;
  /** A recovery the quorum approved moved the anchor in this head's block, where the history names its calls. */
  readonly recovered?: boolean;
}

/** What a device reads of the account's history: every head, oldest first, and who holds the account in its latest state. */
export interface AnchorsOnChain {
  readonly landed: readonly AnchorLanded[];
  readonly now: BatchHolders;
  /** The seats `now` names: every leaf but the vacant-slot one. */
  readonly seatsNow: readonly string[];
  /** How the account was deployed (`accountDeployedIn`); null when its history does not open with its deploy. */
  readonly deployed: AccountDeployed | null;
  /** Every payroll run whose approvals vouch for the head its raiser sealed (`vouchingRunsIn`), oldest first. */
  readonly vouching: readonly VouchingRun[];
  /** Every removal the account carried, by the seat it removed, oldest first (`removalsOnChainIn`). */
  readonly removals: Readonly<Record<string, readonly RemovalOnChain[]>>;
}

/**
 * How the account was deployed, as the first step of its history shows it: seats, committee, threshold, update counter,
 * and whether it already ran a second-step circuit; an update in the deploy's block shows as a counter above zero.
 */
export interface AccountDeployed {
  readonly seats: readonly string[];
  readonly committee: readonly CommitteeKey[];
  readonly threshold: number;
  /** How many updates the maintenance committee had made by then: zero for the deploy's own state. */
  readonly updates: number;
  readonly ranALaterStep: boolean;
}

/**
 * How the account was deployed, from the first step of its history; null unless that step is the deploy. Throws when
 * the deploy's authority cannot be read, since an unread counter is not one no update touched.
 */
export function accountDeployedIn(
  deps: Pick<GovernedCallDeps, 'runtimeState'>,
  steps: readonly { readonly kind: string; readonly state: Uint8Array }[],
  seatsIn: (state: Uint8Array) => {
    readonly seats: readonly string[];
    readonly committee: readonly CommitteeKey[];
    readonly threshold: number;
  }
): AccountDeployed | null {
  const first = steps[0];
  if (first === undefined || first.kind !== 'deploy') return null;
  const held = seatsIn(first.state);
  const state = deps.runtimeState.deserialize(first.state);
  const authority = authorityIn(state);
  if ('why' in authority) throw new Error(`how the company's account was deployed cannot be read: ${authority.why}`);
  const later = new Set<string>(LATER_STEP_CIRCUITS);
  const ranALaterStep = state
    .operations()
    .some((op) => later.has(typeof op === 'string' ? op : new TextDecoder().decode(op)));
  return {
    seats: held.seats.map((s) => String(s).toLowerCase()),
    committee: held.committee.map((k) => ({ tag: String(k.tag), value: String(k.value).toLowerCase() })),
    threshold: Number(held.threshold),
    updates: Number(authority.counter),
    ranALaterStep
  };
}

/**
 * Every head the account's history shows, oldest first, each with its block, its seat bar and, where the history names
 * each step's call, how many calls moved the anchor in that block and whether one was a recovery.
 */
export function anchorsLandedIn(
  deps: Pick<GovernedCallDeps, 'accountPure' | 'accountLedger' | 'runtimeState'>,
  steps: readonly {
    readonly state: Uint8Array;
    readonly block: { readonly height: number; readonly at: number };
    readonly entryPoint?: string;
    readonly succeeded?: boolean;
  }[],
  seatBarIn: (state: Uint8Array) => number
): AnchorLanded[] {
  const landed: AnchorLanded[] = [];
  const blocks = new Map<number, (typeof steps)[number][]>();
  for (const x of steps) blocks.set(x.block.height, [...(blocks.get(x.block.height) ?? []), x]);
  let before = hexOf(ZERO_32);
  for (const step of steps) {
    const { head, tag } = headInState(deps, step.state);
    if (head === before) continue;
    /* One state a block: every anchor call in it is counted whatever its result, so the count errs only towards naming no
       seat; a recovery is read only from a call whose transaction succeeded in full. */
    const block = blocks.get(step.block.height)!;
    const named = block.some((x) => x.entryPoint !== undefined);
    const calls = block.filter((x) => x.entryPoint === 'anchor' || x.entryPoint === 'recoverAnchor');
    const seatBar = seatBarIn(step.state);
    if (!Number.isSafeInteger(seatBar) || seatBar < 1)
      throw new AnchorNotBuilt(
        "the approvals a change of who is seated needs could not be read from the account's state"
      );
    landed.push({
      head,
      seatBar,
      ...(tag === null ? {} : { tag }),
      height: step.block.height,
      at: step.block.at,
      ...(named
        ? {
            anchorsInBlock: calls.length,
            recovered: calls.some((x) => x.entryPoint === 'recoverAnchor' && x.succeeded === true)
          }
        : {})
    });
    before = head;
  }
  return landed;
}
