/** The change of the company's key from this device: a new pay key sealed to every seat that stays, and the filing. */
import { answerDigestOf } from '../../../src/core/answer-opened.js';
import { companyKeyOfPayKey, keyCheckOf, sealedPrevious } from '../../../src/core/company-key.js';
import { type Hex, sign, signingPublicKeyOf, toHex } from '../../../src/core/crypto.js';
import { openFromInbox } from '../../../src/core/sealed-records.js';
import { messageOf } from '../../../src/core/what-was-thrown.js';
import { newNonceSecret } from '../../../src/midnight/company-nonce-secret.js';
import { publishedSealingKeyFrom, sealPayKeyTo } from '../../../src/midnight/on-chain-seal.js';
import { accountPayKeyLinks, payKeyCommitmentOf, payKeyLinkOf } from '../../../src/midnight/pay-key-commitment.js';
import { ownPayKeyIn, ownWrapsIn, type PayKeyWrapsRead } from '../../../src/midnight/pay-key-wraps.js';
import {
  directoryChangeMessage,
  type DirectorySeat,
  mayInvite,
  type PayKeyCopy,
  type RotateChange,
  seatsGivenTheKey
} from '../../../src/midnight/seat-directory.js';
import {
  anchoredRotationsIn,
  type CompanyKeyHere,
  companyKeyHere,
  type KeyRotated,
  ownSeatIn,
  type RotationDoors,
  triedHere
} from './company-key-here.js';
import { filedByARemovedSeat, newestKeyReachedIn, owedIn, removalWaitsHere } from './key-change-owed.js';
import type { DirectoryHere } from './vault-page-doors.js';

/** Whether the company's newest key, as the anchored directory holds it, reached any of `seats` (`newestKeyReachedIn`). */
export const newestKeyReached = async (
  doors: Pick<RotationDoors, 'filings'>,
  here: DirectoryHere,
  seats: readonly string[]
): Promise<boolean> =>
  newestKeyReachedIn(
    here,
    (here.dir.rotations ?? []).length === 0 ? [] : anchoredRotationsIn(here, await doors.filings()),
    seats
  );

/**
 * Whether a seat the newest change owes a copy, with a sealing key on the chain, holds none in it while the chain has not
 * taken that change up: no device can seal that seat the key, so the change is repaired.
 */
const copyMissingIn = (doors: RotationDoors, here: DirectoryHere) => async (): Promise<boolean> => {
  const last =
    (here.dir.rotations ?? []).length === 0 ? undefined : anchoredRotationsIn(here, await doors.filings()).at(-1);
  if (last === undefined) return false;
  const read = await doors.onChain();
  const named = new Set(last.change.wraps.map((w) => w.seat));
  const missing = seatsGivenTheKey(here.dir.seats, here.holders.seats).some(
    (x) => !named.has(x.seat) && publishedSealingKeyFrom(read.seats.find((c) => c.leaf === x.seat)?.sealingKey) !== null
  );
  if (!missing) return false;
  const now = await companyKeyHere(doors);
  const key = now.epoch === last.rotation.epoch ? now.payKey : null;
  return key === null || read.newest?.commitment !== payKeyCommitmentOf(key);
};

/**
 * What a change of the key from this device waits for (`removalWaitsHere`), in one pass. The read grants are read only
 * when no removal is owed a change: a removal's change never waits on them, and clears any taking-away anyway.
 */
const keyChangeWaited = async (
  doors: RotationDoors,
  here: DirectoryHere,
  o: { readonly leaf?: string; readonly repair?: boolean }
): Promise<Awaited<ReturnType<typeof removalWaitsHere>>> => {
  const mayAct = (s: DirectorySeat): string | null =>
    mayInvite(s) ? null : "this seat's role files no proposal, so it does not change the company's key";
  const reachedRemoved = (seats: readonly string[]) => newestKeyReached(doors, here, seats);
  return removalWaitsHere(
    here,
    ownSeatIn(here, doors.material),
    { ...o, revoked: doors.revoked, reachedRemoved, copyMissing: copyMissingIn(doors, here) },
    mayAct,
    doors
  );
};

/** Why this seat may not change the company's key now, or null when it may. */
function refusedBeforeRotating(here: DirectoryHere, now: CompanyKeyHere, repairs: unknown): KeyRotated | null {
  if (repairs !== null && now.epoch < now.newest) {
    return {
      state: 'not-rotated',
      why: "this seat holds no copy of the company's newest key, so it cannot change the key after a read grant is taken away; a signer who holds it does"
    };
  }
  if (
    now.epoch < now.newest &&
    (here.dir.rotations ?? []).some((r) => r.epoch > now.epoch && !filedByARemovedSeat(here, r))
  ) {
    return {
      state: 'not-rotated',
      why: "this seat holds no copy of the company's newest key, and the signer who changed it is not removed from the company yet"
    };
  }
  return null;
}

/**
 * The pay key the company's key in force derives from: as this seat reached it through the directory, or else opened
 * from this seat's own wrap on the chain.
 */
async function payKeyInForce(doors: RotationDoors, now: CompanyKeyHere, seat: string, read: PayKeyWrapsRead) {
  if (now.payKey !== null || read.newest === null) return now.payKey;
  const open = (sealed: Hex) => doors.payKeyOpened({ seat, sealed }, true);
  const wraps = ownWrapsIn(read, seat as Hex);
  const key = await ownPayKeyIn(wraps, read.newest.commitment, open, accountPayKeyLinks.payKeyCommitmentOf);
  return key !== null && companyKeyOfPayKey(key) === now.key ? key : null;
}

/**
 * A copy of `payKey` for every seat given the key, sealed to its sealing key on the account as the chain keeps a wrap,
 * or the first such seat that has published none.
 */
const copiesFor = (
  doors: RotationDoors,
  here: DirectoryHere,
  read: PayKeyWrapsRead,
  payKey: Hex
): PayKeyCopy[] | { readonly unpublished: string } => {
  const copies: PayKeyCopy[] = [];
  for (const x of seatsGivenTheKey(here.dir.seats, here.holders.seats)) {
    const sealingKey = publishedSealingKeyFrom(read.seats.find((c) => c.leaf === x.seat)?.sealingKey);
    if (sealingKey === null) return { unpublished: x.seat };
    const sealed = toHex(sealPayKeyTo({ account: doors.account, seat: x.seat as Hex, key: payKey, sealingKey }));
    copies.push({ seat: x.seat, sealed });
  }
  return copies;
};

/** The digests of the answers waiting in the inbox that open under the company's current key. */
async function waitingThatOpen(doors: RotationDoors, now: CompanyKeyHere): Promise<Hex[]> {
  const waiting: Hex[] = [];
  for (const box of (await doors.waiting?.()) ?? []) {
    try {
      openFromInbox(box, doors.accountId, now.key);
    } catch {
      continue;
    }
    const d = answerDigestOf(box);
    if (!waiting.includes(d)) waiting.push(d);
  }
  return waiting;
}

const rotatedHere = async (
  doors: RotationDoors,
  o: { readonly leaf?: string; readonly repair?: boolean }
): Promise<KeyRotated> => {
  const here = await doors.records.directory();
  const waited = await keyChangeWaited(doors, here, o);
  if (waited.state !== 'ready') return waited;
  const { seat, owed } = waited;
  let now: CompanyKeyHere;
  let read: PayKeyWrapsRead;
  try {
    now = await companyKeyHere(doors);
    read = await doors.onChain();
  } catch (e) {
    return { state: 'not-rotated', why: messageOf(e) };
  }
  const repairs = 'repairs' in owed ? owed.repairs : null;
  const refused = refusedBeforeRotating(here, now, repairs);
  if (refused !== null) return refused;
  let before: Hex | null;
  try {
    before = await payKeyInForce(doors, now, seat.seat, read);
  } catch (e) {
    return { state: 'not-rotated', why: messageOf(e) };
  }
  if (before === null)
    return {
      state: 'not-rotated',
      why: "this seat holds no pay key of the company's key in force to link the new one to"
    };
  const epoch = now.newest + 1;
  const payKey = newNonceSecret();
  // Every seat held and not retired gets a copy, believed or not: a seat's records key is attested only under the
  // company's key, so a seat left out could never attest. A reader is never one.
  const wraps = copiesFor(doors, here, read, payKey);
  if (!Array.isArray(wraps))
    return {
      state: 'waits',
      why: `seat ${wraps.unpublished} has not published its sealing key on the account, which it does at its next action in its wallet`
    };
  const own = wraps.find((w) => w.seat === seat.seat);
  if (own === undefined)
    return { state: 'not-rotated', why: 'this seat is not among the seats given a copy of the new key' };
  if ((await doors.payKeyOpened(own, true)) !== payKey) {
    return { state: 'not-rotated', why: 'this seat could not open its own copy of the new key' };
  }
  const waiting = await waitingThatOpen(doors, now);
  const signedFor = here.dir.version + 1;
  const unsigned = {
    kind: 'rotate' as const,
    epoch,
    keyCheck: keyCheckOf(doors.accountId, epoch, companyKeyOfPayKey(payKey)),
    after: owed.after,
    wraps,
    previous: sealedPrevious(companyKeyOfPayKey(payKey), now.key),
    previousPayKey: payKeyLinkOf(before, payKey),
    waiting,
    ...(repairs !== null ? { repairs } : {}),
    ...(repairs === null && now.epoch < now.newest ? { replaces: now.epoch } : {})
  };
  const message = directoryChangeMessage(doors.accountId, signedFor, unsigned);
  const secret = doors.material.signingSecret as Hex;
  const change: RotateChange = {
    ...unsigned,
    signatures: [{ publicKey: signingPublicKeyOf(secret), signature: sign(message, secret) }]
  };
  let filed: { readonly version: number; readonly anchor: object };
  try {
    filed = await doors.file(change, signedFor);
  } catch (e) {
    const after = await doors.records.directory();
    const newest = (after.dir.rotations ?? []).reduce((n, r) => Math.max(n, r.epoch), 0);
    if (repairs !== null ? newest > repairs : owedIn(after) === null) return { state: 'rotated-elsewhere', epoch };
    throw e;
  }
  const notAnchored = (filed.anchor as { readonly notAnchored?: unknown }).notAnchored;
  return typeof notAnchored === 'string'
    ? { state: 'filed-not-anchored', epoch, version: filed.version, why: notAnchored }
    : { state: 'rotated', epoch, version: filed.version };
};

/**
 * Changes the company's key from this device once a signer's removal is carried out and anchored, or repairs the
 * newest key when that is owed: a new pay key sealed to every seat that stays, filed as the directory's next version.
 */
export async function rotateTheCompanyKeyHere(
  doors: RotationDoors,
  o: { readonly leaf?: string; readonly repair?: boolean } = {}
): Promise<KeyRotated> {
  const outcome = await rotatedHere(doors, o);
  triedHere.set(doors.accountId, outcome);
  return outcome;
}
