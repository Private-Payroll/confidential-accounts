/**
 * The company's key at every epoch as this device opens it, and its change after a signer leaves; a copy that does not
 * open costs only its own epoch's key, and nothing new is sealed until a seat that stays changes the key again.
 */
import { companyKeyOfPayKey, keyCheckOf, openedPrevious } from 'vaults-core/core/company-key.js';
import { type Hex, signingPublicKeyOf } from 'vaults-core/core/crypto.js';
import { RefusedBecause } from 'vaults-core/core/refused-because.js';
import { payKeyLinkInTheField } from 'vaults-core/midnight/pay-key-epochs.js';
import { copiesNotSealedIn, type PayKeyWrapsRead } from 'vaults-core/midnight/pay-key-wraps.js';
import { directoryEntry } from 'vaults-core/midnight/record-manifest.js';
import {
  type DirectoryFiling,
  type DirectoryRotation,
  type DirectorySeat,
  type PayKeyCopy,
  type RotateChange
} from 'vaults-core/midnight/seat-directory.js';

import { removalWaitsHere, removedHoldingTheKey } from './key-change-owed.js';
import type { DirectoryHere, DirectoryRead } from './vault-page-doors.js';
import type { VaultBuilderClient } from './vault-worker-client.js';

export { removalWaitsHere };
import { answerDigestOf, type SealedAnswer } from 'vaults-core/core/answer-opened.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';

/** A waiting seat request or a payee's handover, as the service serves it: sealed to the company's inbox. */
export type { SealedAnswer };
export { answerDigestOf };

/** What finding this device's company key needs. */
interface CompanyKeyDoors {
  readonly accountId: string;
  /**
   * This device's filing key for the company, or only its public half: how its own seat is found in the directory. A
   * read of the company's keys needs the public half alone; a rotation signs, so its doors carry the secret.
   */
  readonly material: { readonly signingSecret: string } | { readonly signingPublicKey: string };
  /** The company's directory as this device believes it, read afresh. */
  readonly records: { readonly directory: DirectoryRead };
  /** Every filing of the company's directory, as the service serves them; each rotation read from it is held to its anchored digest. */
  readonly filings: () => Promise<readonly DirectoryFiling[]>;
  /** The company's key from the copy the service serves this seat, opened on this device; read only when the chain gives none. */
  readonly served: () => Promise<Hex>;
  /**
   * Every chain epoch's pay key this seat reaches from its own wrap and the chain's links, oldest first, each checked
   * against the chain (`payKeysFromOwnWrap`); none where this device opens no wrap of its own.
   */
  readonly chainPayKeys?: () => Promise<readonly Hex[]>;
  /**
   * This seat's pay key from its copy in a change of the key, opened by the wallet (asked only when `ask`), or null.
   * @throws CompanyKeyNotOpened when the wallet released none and was not asked
   */
  readonly payKeyOpened: (copy: PayKeyCopy, ask: boolean) => Promise<Hex | null>;
  /**
   * The key epoch a believed taking-away of a read grant was filed at, or null when none is (`revokedAtHere`): while it
   * is the newest epoch, the reader it was taken from still holds the key in force, and nothing new is sealed.
   */
  readonly revoked: () => Promise<number | null>;
  /** The account, whose chain read gives each seat's sealing key: with both, every copy in a change is checked. */
  readonly account?: Hex;
  readonly onChain?: () => Promise<PayKeyWrapsRead>;
  /** The account's own pay-key circuits, asked where they run: a page loads no contract. */
  readonly payKeyCircuits: PayKeyCircuitsAsked;
}

/** The account's `payKeyCommitmentOf` and `earlierSecretOf`, each answered where the contract is loaded. */
export interface PayKeyCircuitsAsked {
  readonly commitmentOf: (key: Hex) => Promise<Hex>;
  readonly linkedFrom: (link: Hex, key: Hex) => Promise<Hex>;
}

/** The pay-key circuits as a vault builder answers them. */
export const payKeyCircuitsOf = (
  builder: () => Promise<Pick<VaultBuilderClient, 'payKeyCommitmentOf' | 'payKeyLinkedFrom'>>
): PayKeyCircuitsAsked => ({
  commitmentOf: async (key) => (await (await builder()).payKeyCommitmentOf(key)).toLowerCase() as Hex,
  linkedFrom: async (link, key) => (await (await builder()).payKeyLinkedFrom(link, key)).toLowerCase() as Hex
});

/** The company's keys this device holds. */
export interface CompanyKeyHere {
  /** The newest epoch this device holds a key for, and that key: what it opens with. */
  readonly epoch: number;
  readonly key: Hex;
  /** The newest epoch the company's anchored directory holds. */
  readonly newest: number;
  /** The key at `epoch`; throws for an epoch this device holds no key for. */
  readonly keyAt: (epoch: number) => Hex;
  /** Every pay key this seat reaches, by the commitment the chain's `payKeyEpochs` holds for it, never by an epoch. */
  readonly payKeys: ReadonlyMap<Hex, Hex>;
  /** The pay key `key` derives from, or null where this seat holds that key and not its pay key. */
  readonly payKey: Hex | null;
  /**
   * The answers each anchored rotation found waiting, by the epoch of the key whose inbox they were sealed to: an
   * answer sealed to an older inbox is believed only when its digest is here.
   */
  readonly answered: ReadonlyMap<number, ReadonlySet<string>>;
  /** Why nothing new may be sealed now, or null: a removal not yet followed by a new key, or no copy of the newest key or seed. */
  readonly notSealing: string | null;
  /** With `unreleased: 'not-opened'`: the epochs held but not opened on this visit, each refused by `keyAt`. */
  readonly notOpened?: readonly number[];
  /** The key and epoch to seal under now; throws `CompanyKeyBeingChanged` while `notSealing` says why not. */
  readonly sealing: () => { readonly key: Hex; readonly epoch: number };
}

/** Nothing new is sealed: the company's key is being changed, or this seat holds no copy of the newest key or its seed. */
export class CompanyKeyBeingChanged extends RefusedBecause {
  constructor(why: string) {
    super(`${why}.`, 'Nothing was sealed. Everything sealed under a key this device holds still opens.');
    this.name = 'CompanyKeyBeingChanged';
  }
}

/**
 * No key of the company was released by the person's wallet on this visit, whether it was asked and gave none (a press)
 * or deliberately not asked (a quiet read), so this device opens no key it needs above the first.
 */
export class CompanyKeyNotOpened extends Error {
  constructor() {
    super(
      "this device opens the company's key with the key your wallet releases for the company, and your wallet has not released one on this visit. " +
        'Nothing was changed. Open the company with your wallet, then try again.'
    );
    this.name = 'CompanyKeyNotOpened';
  }
}

/**
 * What puts right a change of the company's key a seat cannot hold: the change its filer made is passed over by the
 * next one, which a staying seat makes from the newest key it holds once that filer is retired.
 */
const CLEARED =
  'It is put right once the signer who made that change is removed from the company: then a signer who stays ' +
  'changes the key again from the newest key it holds';

/** The rotations served are not the bytes the anchor holds, or no key of the company this seat holds leads back. */
export class CompanyKeyNotBelieved extends Error {
  constructor(
    readonly epoch: number,
    why: string
  ) {
    super(
      `the change of the company's key is not believed on this device: ${why}. Nothing was sealed, and ` +
        "this device opens none of the company's records while it says this. Reload the page, which reads the company's " +
        "directory again; if it says this again, tell the company's other signers."
    );
    this.name = 'CompanyKeyNotBelieved';
  }
}

/** This device holds no key of the company for the epoch asked, so nothing sealed under it opens here. */
export class CompanyKeyNotHeld extends Error {
  constructor(readonly epoch: number) {
    super("this device does not hold one of the company's keys, so it cannot open what was sealed under it.");
    this.name = 'CompanyKeyNotHeld';
  }
}

/** How `companyKeyHere` takes a wallet that has not released the company's key on this visit. */
export interface CompanyKeyHereOptions {
  /**
   * `'refuse'` (the default): the wallet is asked, and a key not given refuses. `'not-opened'` (a quiet read): the
   * wallet is never asked, and each epoch it would have opened is named in `notOpened`.
   */
  readonly unreleased?: 'refuse' | 'not-opened';
}

/**
 * The key changes the anchor holds, oldest first, each with its own filing. Each filing must match the digest the
 * anchor holds for its version; the list stops before the first one that is not anchored.
 */
export const anchoredRotationsIn = (
  here: DirectoryHere,
  filings: readonly DirectoryFiling[]
): readonly { readonly rotation: DirectoryRotation; readonly change: RotateChange }[] => {
  const out: { rotation: DirectoryRotation; change: RotateChange }[] = [];
  for (const rotation of here.dir.rotations ?? []) {
    const held = here.records.directory.get(rotation.version);
    if (held === undefined) break;
    const filing = filings[rotation.version - 1];
    if (
      filing === undefined ||
      filing.version !== rotation.version ||
      filing.change.kind !== 'rotate' ||
      directoryEntry(filing).digest !== held.digest
    ) {
      throw new CompanyKeyNotBelieved(
        rotation.epoch,
        "the service served other bytes for it than the company's records anchor"
      );
    }
    out.push({ rotation, change: filing.change });
  }
  return out;
};

/**
 * What this device's last try to change each company's key answered, so the pause says why it still holds: a try made
 * at the start of a seat action in the wallet leaves no other trace there.
 */
export const triedHere = new Map<string, KeyRotated>();

/**
 * Why nothing new is sealed, or null: a signer who left may hold the newest key, by a retirement anchored after the
 * newest key change, or a removal nobody filed. Says too why this device could not change the key.
 */
const pauseIn = (
  here: DirectoryHere,
  anchored: Parameters<typeof removedHoldingTheKey>[1],
  accountId: string
): string | null => {
  const lastRotated = anchored.at(-1)?.rotation.version ?? 0;
  const paused =
    here.dir.seats.some(
      (x) =>
        x.retired !== null &&
        x.retiredAt !== undefined &&
        x.retiredAt > lastRotated &&
        here.records.directory.has(x.retiredAt) &&
        !here.holders.seats.includes(x.seat)
    ) || removedHoldingTheKey(here, anchored);
  if (!paused) return null;
  const tried = triedHere.get(accountId);
  const why = tried !== undefined && 'why' in tried ? tried.why : null;
  return (
    "the company's key is being changed: a signer's removal is carried out on the chain, and the key they held is not yet " +
    'replaced. The next action a signer who stays makes in their wallet changes it first' +
    (why === null ? '' : `. This device tried to change it and could not yet: ${why}`)
  );
};

/** Why nothing new is sealed after a read grant is taken away, and what clears it. */
const REVOKED_PAUSE =
  "a read grant was taken away and the company's key has not changed since, so the reader it was taken from " +
  'still holds the key in force and this device seals nothing new. The next action a signer who stays makes in their wallet changes it first';

/**
 * Why the read grants stop new sealing, or null: a grant was taken away and the key has not changed since the epoch it
 * was filed at, or the grants could not be read, so nobody knows.
 */
const grantsPauseOf = async (doors: Pick<CompanyKeyDoors, 'revoked'>, newest: number): Promise<string | null> => {
  let revokedAt: number | null;
  try {
    revokedAt = await doors.revoked();
  } catch (e) {
    return (
      `the company's read grants could not be read (${messageOf(e)}), so whether a reader's grant was ` +
      'taken away is not known and this device seals nothing new. Reload the page, which reads them again'
    );
  }
  return revokedAt !== null && revokedAt >= newest ? REVOKED_PAUSE : null;
};

/** This device's own seat in the directory, by its filing key or that key's public half. */
export const ownSeatIn = (here: DirectoryHere, material: CompanyKeyDoors['material']): DirectorySeat | undefined => {
  const mine = (
    'signingPublicKey' in material ? material.signingPublicKey : signingPublicKeyOf(material.signingSecret as Hex)
  ).toLowerCase();
  return here.dir.seats.find((x) => x.signingKey.toLowerCase() === mine);
};

/**
 * Walks each key change's key back to the one it replaces, and keeps a key only where it matches the check of its
 * epoch. An epoch whose key does not lead back, or repeats an earlier key, is dropped with the reason.
 */
const keysBelievedIn = (
  accountId: string,
  rotations: readonly { readonly rotation: DirectoryRotation; readonly change: RotateChange }[],
  keys: Map<number, Hex>,
  servedAtZero: Hex | null
): Map<number, string> => {
  const notBelieved = new Map<number, string>();
  const checkAt = new Map<number, Hex>(rotations.map(({ rotation }) => [rotation.epoch, rotation.keyCheck]));
  for (let i = rotations.length - 1; i >= 0; i -= 1) {
    const { rotation, change } = rotations[i]!;
    const key = keys.get(rotation.epoch);
    if (key === undefined) continue;
    const below = change.replaces ?? rotation.epoch - 1;
    const before = openedPrevious(key, change.previous);
    if (before === null) {
      notBelieved.set(rotation.epoch, 'the key it replaces does not open under it');
      continue;
    }
    const matches =
      below === 0
        ? servedAtZero === null || before === servedAtZero
        : keyCheckOf(accountId, below, before) === checkAt.get(below);
    if (!matches) {
      notBelieved.set(rotation.epoch, 'the key it replaces does not match the key check of the epoch it names');
      continue;
    }
    if (!keys.has(below)) keys.set(below, before);
  }
  for (const { rotation } of rotations) {
    const key = keys.get(rotation.epoch);
    if (
      key !== undefined &&
      !notBelieved.has(rotation.epoch) &&
      [...keys].some(([e, k]) => e < rotation.epoch && k === key)
    )
      notBelieved.set(rotation.epoch, 'its key is one an earlier epoch had');
  }
  return notBelieved;
};

/**
 * Walks each pay key held back through the link its change carries, and takes the older one only where it derives the
 * key that change replaced. A change whose link leads elsewhere is not believed.
 */
const payKeysLinkedIn = async (
  circuits: PayKeyCircuitsAsked,
  rotations: readonly { readonly rotation: DirectoryRotation; readonly change: RotateChange }[],
  keys: ReadonlyMap<number, Hex>,
  payKeys: Map<number, Hex>,
  notBelieved: Map<number, string>
): Promise<void> => {
  for (let i = rotations.length - 1; i >= 0; i -= 1) {
    const { rotation, change } = rotations[i]!;
    const payKey = payKeys.get(rotation.epoch);
    const below = keys.get(change.replaces ?? rotation.epoch - 1);
    if (payKey === undefined || below === undefined || notBelieved.has(rotation.epoch)) continue;
    if (!payKeyLinkInTheField(change.previousPayKey)) {
      notBelieved.set(rotation.epoch, 'its link to the pay key it replaces is not one the account can open');
      continue;
    }
    const before = await circuits.linkedFrom(change.previousPayKey, payKey);
    if (companyKeyOfPayKey(before) !== below)
      notBelieved.set(rotation.epoch, 'the pay key it links to is not the one the key it replaces derives from');
    else if (!payKeys.has(change.replaces ?? rotation.epoch - 1))
      payKeys.set(change.replaces ?? rotation.epoch - 1, before);
  }
};

/**
 * Derives a company key from each of the chain's pay keys and sets it at the epoch whose check it matches (the first at
 * epoch 0); one no anchored change names yet is skipped. Returns the epochs set: those changes landed.
 */
async function chainKeysIn(
  doors: Pick<CompanyKeyDoors, 'accountId' | 'chainPayKeys'>,
  rotations: ReturnType<typeof anchoredRotationsIn>,
  keys: Map<number, Hex>,
  payKeys: Map<number, Hex>
): Promise<ReadonlySet<number>> {
  let chain: readonly Hex[] = [];
  try {
    chain = doors.chainPayKeys === undefined ? [] : await doors.chainPayKeys();
  } catch {
    /* The chain unread leaves this seat's copies and the served key, each still held to its change's key check. */
  }
  const landed = new Set<number>();
  chain.forEach((payKey, at) => {
    const key = companyKeyOfPayKey(payKey);
    const epoch =
      at === 0
        ? 0
        : rotations.find(({ rotation }) => keyCheckOf(doors.accountId, rotation.epoch, key) === rotation.keyCheck)
            ?.rotation.epoch;
    if (epoch === undefined) return;
    keys.set(epoch, key);
    payKeys.set(epoch, payKey.toLowerCase() as Hex);
    landed.add(epoch);
  });
  return landed;
}

/**
 * Sets the key the service serves in `keys`, at the epoch whose check it matches. Returns it only when that is the
 * first epoch.
 */
async function servedKeyIn(
  doors: CompanyKeyDoors,
  rotations: ReturnType<typeof anchoredRotationsIn>,
  keys: Map<number, Hex>,
  own: ReturnType<typeof ownSeatIn>,
  quiet: boolean,
  notOpened: number[]
): Promise<Hex | null> {
  const staying = own !== undefined && own.retired === null;
  /* The copy the service serves this seat: the key of the change whose key check it matches, or else epoch 0's. */
  let served: Hex | null = null;
  if (keys.size === 0) {
    served = await doors.served().then(
      (k) => k.toLowerCase(),
      (e: unknown) => {
        /* A quiet read with nothing opened and no served copy holds no key at all: it is a key not opened yet. */
        throw quiet && notOpened.length > 0 ? new CompanyKeyNotOpened() : e;
      }
    );
  } else if (staying) {
    try {
      served = (await doors.served()).toLowerCase();
    } catch {
      served = null;
    }
  }
  const servedAt =
    served === null
      ? 0
      : (rotations.find(({ rotation }) => keyCheckOf(doors.accountId, rotation.epoch, served!) === rotation.keyCheck)
          ?.rotation.epoch ?? 0);
  if (served !== null && !keys.has(servedAt)) keys.set(servedAt, served);
  const servedAtZero = servedAt === 0 ? served : null;
  return servedAtZero;
}

/**
 * When the newest key believed came down a link and not from this seat's own copy, opens its pay key from this seat's
 * copy in that epoch's change, and then every older pay key reached from it.
 */
async function payKeyInForceOpened(
  doors: Pick<CompanyKeyDoors, 'payKeyOpened' | 'payKeyCircuits'>,
  o: {
    readonly rotations: ReturnType<typeof anchoredRotationsIn>;
    readonly unlanded: ReturnType<typeof anchoredRotationsIn>;
    readonly own: DirectorySeat | undefined;
    readonly keys: ReadonlyMap<number, Hex>;
    readonly payKeys: Map<number, Hex>;
    readonly notBelieved: Map<number, string>;
    readonly ask: boolean;
  }
): Promise<void> {
  if (o.keys.size === 0 || o.own === undefined) return;
  const epoch = Math.max(...o.keys.keys());
  const copy = o.rotations
    .find(({ rotation }) => rotation.epoch === epoch)
    ?.change.wraps.find((w) => w.seat === o.own!.seat);
  if (o.payKeys.has(epoch) || copy === undefined) return;
  const payKey = await doors.payKeyOpened(copy, o.ask).catch((e: unknown) => {
    if (e instanceof CompanyKeyNotOpened) return null;
    throw e;
  });
  if (payKey === null || companyKeyOfPayKey(payKey) !== o.keys.get(epoch)) return;
  o.payKeys.set(epoch, payKey);
  await payKeysLinkedIn(doors.payKeyCircuits, o.unlanded, o.keys, o.payKeys, o.notBelieved);
}

/**
 * Stops believing a change whose copies are not its key sealed to each seat. A device that holds the key can check
 * this.
 */
async function copiesCheckedIn(
  doors: Pick<CompanyKeyDoors, 'account' | 'onChain'>,
  rotations: ReturnType<typeof anchoredRotationsIn>,
  payKeys: ReadonlyMap<number, Hex>,
  notBelieved: Map<number, string>
): Promise<void> {
  const held = rotations.filter(({ rotation }) => payKeys.has(rotation.epoch) && !notBelieved.has(rotation.epoch));
  if (doors.account === undefined || doors.onChain === undefined || held.length === 0) return;
  const read = await doors.onChain();
  for (const { rotation, change } of held) {
    const [seat] = copiesNotSealedIn(change.wraps, read, doors.account, payKeys.get(rotation.epoch)!);
    if (seat !== undefined)
      notBelieved.set(rotation.epoch, `its copy of the new key for seat ${seat} is not that key sealed to that seat`);
  }
}

/**
 * Every key of the company this device holds, from one read of the directory: the chain's pay keys this seat opens from its
 * own wrap, else its copies in the changes and the served copy, each checked against its rotation and walked back to epoch 0.
 * @throws CompanyKeyNotOpened when the wallet gives no key; CompanyKeyNotBelieved when no key leads back.
 */
export async function companyKeyHere(
  doors: CompanyKeyDoors,
  options: { readonly unreleased?: CompanyKeyHereOptions['unreleased'] } = {}
): Promise<CompanyKeyHere> {
  const quiet = options.unreleased === 'not-opened';
  const here = await doors.records.directory();
  const rotations = anchoredRotationsIn(here, (here.dir.rotations ?? []).length === 0 ? [] : await doors.filings());
  const own = ownSeatIn(here, doors.material);
  const newest = rotations.length === 0 ? 0 : rotations[rotations.length - 1]!.rotation.epoch;
  const keys = new Map<number, Hex>();
  const payKeys = new Map<number, Hex>();
  const landed = await chainKeysIn(doors, rotations, keys, payKeys);
  /* Only a change filed and not yet landed on the chain is walked through the directory's link to the pay key before it. */
  const unlanded = rotations.filter(({ rotation }) => !landed.has(rotation.epoch));
  /* A copy is opened only for an epoch the keys already opened do not reach through their links. */
  let unopened = false;
  const notOpened: number[] = [];
  const reached = (epoch: number): boolean => {
    const trial = new Map(keys);
    const refused = keysBelievedIn(doors.accountId, rotations, trial, null);
    return trial.has(epoch) && !refused.has(epoch);
  };
  for (let i = rotations.length - 1; i >= 0 && own !== undefined; i -= 1) {
    const copy = rotations[i]!.change.wraps.find((w) => w.seat === own.seat);
    const { epoch, keyCheck } = rotations[i]!.rotation;
    if (copy === undefined || reached(epoch)) continue;
    let payKey: Hex | null;
    try {
      payKey = await doors.payKeyOpened(copy, !quiet);
    } catch (e) {
      if (!quiet || !(e instanceof CompanyKeyNotOpened)) throw e;
      notOpened.unshift(epoch);
      continue;
    }
    const key = payKey === null ? null : companyKeyOfPayKey(payKey);
    if (payKey === null || keyCheckOf(doors.accountId, epoch, key!) !== keyCheck) {
      unopened ||= i === rotations.length - 1;
      continue;
    }
    payKeys.set(epoch, payKey);
    keys.set(epoch, key!);
  }
  const servedAtZero = landed.has(0) ? keys.get(0)! : await servedKeyIn(doors, rotations, keys, own, quiet, notOpened);
  const notBelieved = keysBelievedIn(doors.accountId, rotations, keys, servedAtZero);
  const dropped = (): void =>
    notBelieved.forEach((_, e) => {
      keys.delete(e);
      payKeys.delete(e);
    });
  await payKeysLinkedIn(doors.payKeyCircuits, unlanded, keys, payKeys, notBelieved);
  dropped();
  await payKeyInForceOpened(doors, { rotations, unlanded, own, keys, payKeys, notBelieved, ask: !quiet });
  await copiesCheckedIn(doors, rotations, payKeys, notBelieved);
  dropped();
  if (keys.size === 0)
    throw new CompanyKeyNotBelieved(
      newest,
      'no key of the company that this seat holds leads back to the keys before it'
    );
  const epoch = Math.max(...keys.keys());
  const key = keys.get(epoch)!;
  const newestNotBelieved = notBelieved.get(newest);
  const grantsPause = await grantsPauseOf(doors, newest);
  const notOpenedNow = notOpened.filter((e) => !keys.has(e));
  const notSealing = notOpenedNow.includes(newest)
    ? "the company's newest key is not opened on this page, because your wallet has not released the company's key on this " +
      'visit, so this page seals nothing new. Open the company with your wallet to open it'
    : epoch < newest && newestNotBelieved !== undefined
      ? `the company's newest change of its key is not believed on this device, because ${newestNotBelieved}, so this device ` +
        `seals nothing new. ${CLEARED}`
      : epoch < newest && unopened
        ? "this seat's copy of the company's newest key does not open to the key its change names, so this device seals " +
          `nothing new. If this is not the wallet this seat was entered with, open the company with that wallet. ${CLEARED}`
        : epoch < newest
          ? "this seat holds no copy of the company's newest key, so it seals nothing new"
          : own?.retired !== null && own !== undefined
            ? 'this seat is retired from the company, so it seals nothing new'
            : (grantsPause ?? pauseIn(here, rotations, doors.accountId));
  const answered = new Map<number, ReadonlySet<string>>(
    rotations.map(({ rotation, change }) => [
      change.replaces ?? rotation.epoch - 1,
      new Set(change.waiting.map((d) => d.toLowerCase()))
    ])
  );
  return Object.freeze({
    epoch,
    key,
    newest,
    payKeys: new Map(
      await Promise.all(
        [...payKeys.values()].map(async (k) => [await doors.payKeyCircuits.commitmentOf(k), k] as const)
      )
    ),
    payKey: payKeys.get(epoch) ?? null,
    notSealing,
    answered,
    notOpened: Object.freeze(notOpenedNow),
    keyAt: (e: number): Hex => {
      const k = keys.get(e);
      /* An epoch a quiet read left unopened is the typed "not opened yet", which its caller offers to open with the wallet. */
      if (k === undefined && notOpenedNow.includes(e)) throw new CompanyKeyNotOpened();
      if (k === undefined) throw new CompanyKeyNotHeld(e);
      return k;
    },
    sealing: () => {
      if (notSealing !== null) throw new CompanyKeyBeingChanged(notSealing);
      return { key, epoch };
    }
  });
}

/** What changing the company's key needs, beyond finding it. */
export interface RotationDoors extends CompanyKeyDoors {
  /** The seat's filing key itself: a rotation is signed with it. */
  readonly material: { readonly signingSecret: string };
  /** The account's address on the chain: the place each copy of a new pay key is sealed for. */
  readonly account: Hex;
  /** Each seated leaf's published sealing key and its wraps, read off the account (`payKeyWrapsIn`). */
  readonly onChain: () => Promise<PayKeyWrapsRead>;
  /** Files the signed change at the version it names and anchors it at once (`directoryChangeFiledHere`). */
  readonly file: (
    change: RotateChange,
    signedFor: number
  ) => Promise<{ readonly version: number; readonly anchor: object }>;
  /** Every waiting seat request and payee handover the service serves, sealed to the company's inbox. */
  readonly waiting?: () => Promise<readonly SealedAnswer[]>;
  /**
   * Every seat the roster admitted, entered or not, read afresh; a throw makes the rotation wait. A seat never admitted
   * holds no key and gets no copy; one admitted and not yet entered makes the rotation wait for its entry.
   */
  readonly admitted?: () => Promise<ReadonlySet<string>>;
  /**
   * The filing keys of seats an approved removal is about, read from the chain (`seatsLeavingHere`). A throw is read as
   * "not known", and nothing is filed: a seat on its way out never makes the key the seats that stay keep.
   */
  readonly leaving: () => Promise<ReadonlySet<string>>;
}

/** What one attempt to change the company's key came to. */
export type KeyRotated =
  | { readonly state: 'rotated'; readonly epoch: number; readonly version: number }
  | { readonly state: 'filed-not-anchored'; readonly epoch: number; readonly version: number; readonly why: string }
  | { readonly state: 'rotated-elsewhere'; readonly epoch: number }
  | { readonly state: 'not-needed' }
  | { readonly state: 'waits'; readonly why: string }
  | { readonly state: 'not-this-seat'; readonly why: string }
  | { readonly state: 'not-rotated'; readonly why: string };
