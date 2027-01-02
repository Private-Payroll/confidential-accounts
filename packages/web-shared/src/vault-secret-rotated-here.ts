/**
 * Changes a vault's secret where the chain shows a change is owed, or where a signer asked for one. Only a person's
 * press (`may: 'raise'`) raises a run; `'finish'` only sets the secret of a run already approved and writes its copies.
 */
import { type Hex, HEX64, signingPublicKeyOf } from 'vaults-core/core/crypto.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import {
  newNonceSecret,
  type OpenedNonceSecrets,
  openNonceSecrets,
  refileNonceSecret,
  rotateNonceSecret
} from 'vaults-core/midnight/company-nonce-secret.js';
import { mayFile } from 'vaults-core/midnight/seat-directory.js';
import type { SealedPool } from 'vaults-core/midnight/vault-pool.js';

import { removalWaitsHere, type RotationDoors } from './company-key-here.js';
import { newestKeyReached } from './company-key-sealed.js';
import { nonceSecretOpenerOf, ownCopyAmong } from './own-copy-opened.js';
import { removalsOnTheChainHere } from './removals-on-the-chain.js';
import { sealingKeysHere } from './sealing-keys-here.js';
import type { CreateVaultDoors, RunKept, VaultOnChainDoors } from './vault-doors.js';
import type { DirectoryRead } from './vault-page-doors.js';
import type { RunSecret } from './vault-pool-opened.js';
import { theVaultReadForItsStart } from './vault-read-here.js';
import {
  everyCopyWritten,
  raiseASecretRunHere,
  readersNow,
  secretRunApprovedHere,
  secretSetHere
} from './vault-secret-run.js';
import { heldSecretsOf, NEW_SECRET_SUMMARY, noOtherRunStanding, runLive } from './vault-secret-run-record.js';
import { ownChainSecret } from './vault-secret-to-spend.js';
import { approvedHere, standingNow, type StartStanding } from './vault-start-steps.js';
import { AnotherSecretOpen } from './vault-start-stops.js';
import {
  OWED_ON_THE_CHAIN,
  seatsWithNoCopyOnTheChain,
  secretMustChange,
  whenTheSecretWasSetHere
} from './who-holds-the-vaults-secret.js';

/** What the rotation reads and acts through: a vault's start doors, the directory, and the removal's waits. */
interface VaultRotationDoors extends CreateVaultDoors, Pick<RotationDoors, 'leaving' | 'admitted' | 'filings'> {
  readonly directory: DirectoryRead;
}

/** `raise`: a person's press, which may raise a new secret run. `finish`: the upkeep, which never raises or approves. */
type RotationMay = 'raise' | 'finish';

/** A change nothing requires: asked for on this press, or raised on an earlier one and finished while there is time. */
interface NotRequired {
  /** A signer asked for a new secret, so one is made though nothing is owed; one press sets one at most. */
  readonly asked?: boolean;
  /** Whether the action has time left to set a secret and write a copy for each of `readers`. Absent, it has. */
  readonly timeFor?: (readers: number) => boolean;
}

/** Where one vault's secret change stands after a press. */
type RotationOutcome =
  | { readonly state: 'not-owed' | 'rotated' }
  | { readonly state: 'waits' | 'not-this-seat' | 'owed' | 'not-rotated' | 'already-open'; readonly why: string }
  | { readonly state: 'awaiting-approvals'; readonly approvals: number; readonly needed: number };

/** What became of one vault's secret. `did` names each step taken on this press. */
type VaultSecretRotated = { readonly vault: Hex; readonly did: readonly string[] } & RotationOutcome;

/** A run's copies tree this wallet kept, with this signer's own copy opened from it. */
interface TreeHere {
  readonly secret: Hex;
  readonly readers: readonly Hex[];
  readonly previous: Hex;
  /** Every seat that any run of this secret kept in this wallet was sealed to: all who can open it. */
  readonly everReaders: readonly Hex[];
}

/** The newest filed record this signer opens, and the record itself. */
interface Newest {
  readonly rec: SealedPool;
  readonly opened: OpenedNonceSecrets;
}

/** Everything read to decide what a vault's secret still needs. */
interface RotationRead {
  readonly state: string;
  readonly commitment: Hex;
  readonly removals: number;
  readonly readers: readonly Hex[];
  readonly newest: Newest | null;
  readonly tree: TreeHere | null;
}

/** What a vault's secret still needs, from the chain and the company's records. */
type SecretOwed =
  | { readonly owed: 'nothing'; readonly read: RotationRead }
  | { readonly owed: 'not-started' }
  | { readonly owed: 'copies'; readonly read: RotationRead }
  | { readonly owed: 'file'; readonly read: RotationRead }
  | { readonly owed: 'count'; readonly read: RotationRead }
  | { readonly owed: 'new-run'; readonly read: RotationRead; readonly why: string };

const lower = (x: string): Hex => String(x).toLowerCase() as Hex;
const allOn = (keys: readonly string[], list: readonly Hex[]): boolean => keys.every((k) => list.includes(lower(k)));

/**
 * The kept copies with this signer's own copy opened. Null when they are for another vault, or none of them opens with
 * this signer's key.
 */
function treeOpened(doors: CreateVaultDoors, vault: Hex, kept: RunKept | null): Omit<TreeHere, 'everReaders'> | null {
  if (
    kept === null ||
    typeof kept.previous !== 'string' ||
    !HEX64.test(lower(kept.previous)) ||
    lower(kept.vault) !== lower(vault)
  )
    return null;
  /* No copy of mine that opens is no tree to write from: the copies are then owed a new run. */
  const secret = ownCopyAmong(doors.me, vault, kept.copies);
  return secret === null
    ? null
    : { secret, readers: kept.copies.map((c) => lower(c.reader)), previous: lower(kept.previous) };
}

/** Every run of `commitment` this wallet kept, oldest first; none when one of them cannot be read. */
async function runsOf(doors: CreateVaultDoors, vault: Hex, commitment: Hex): Promise<readonly RunKept[]> {
  // When one kept run cannot be read, nobody can say who holds the secret, so it is treated as if no run was kept here.
  return (await doors.secretKeptHere?.runsHeld?.(vault, commitment)) ?? [];
}

/** The newest kept run of `commitment`, opened, with everyone every kept run of it sealed the secret to. */
async function treeHere(doors: CreateVaultDoors, vault: Hex, commitment: Hex): Promise<TreeHere | null> {
  const runs = await runsOf(doors, vault, commitment);
  const tree = treeOpened(doors, vault, runs.at(-1) ?? null);
  return tree === null
    ? null
    : { ...tree, everReaders: [...new Set(runs.flatMap((r) => r.copies.map((c) => lower(c.reader))))] };
}

async function newestHere(doors: CreateVaultDoors, vault: Hex): Promise<Newest | null> {
  const rec = await doors.records('nonce-secret').get(vault);
  return rec === null ? null : { rec, opened: openNonceSecrets(rec, vault, nonceSecretOpenerOf(doors.me)) };
}

/**
 * Says what a vault still needs, in order: copies, a filing, a new run, or a re-file carrying the removal count.
 * The count is read before and after the readers, so a removal that lands between the reads stops the press.
 */
async function vaultSecretOwedHere(doors: CreateVaultDoors, vault: Hex): Promise<SecretOwed> {
  const { view, refusal } = await theVaultReadForItsStart(doors, vault);
  if (refusal !== null) throw new Error(refusal);
  const commitment = lower(view.nonceCommitment ?? '');
  if (view.state === undefined || !HEX64.test(commitment) || /^0+$/u.test(commitment)) return { owed: 'not-started' };
  const copyOf = doors.builder.ownChainCopy;
  if (copyOf === undefined)
    throw new Error(
      "this page cannot read the vault's sealed copies on the chain. Reload it to get the current version."
    );
  const removals = await removalsOnTheChainHere(doors, vault);
  const readers = (await readersNow(doors, vault)).map((r) => lower(r.seat));
  if ((await removalsOnTheChainHere(doors, vault)) !== removals) {
    throw new Error(
      'a signer was removed while this device read who stays, so nothing was done; pressing again goes on.'
    );
  }
  const written = (await ownChainSecret(doors, vault, view.state, 'copies-written')).commitment;
  const tree = await treeHere(doors, vault, commitment);
  const read: RotationRead = {
    state: view.state,
    commitment,
    removals,
    readers,
    newest: await newestHere(doors, vault),
    tree
  };
  if (written === null || lower(written) !== commitment) {
    return tree !== null && allOn(tree.everReaders, readers)
      ? { owed: 'copies', read }
      : {
          owed: 'new-run',
          read,
          why: "the vault's secret is set and its sealed copies are not all written, and a signer who left may open them"
        };
  }
  const newest = read.newest;
  const chainsNewest =
    newest !== null &&
    (await doors.builder.secretIsTheVaults({
      vault,
      state: view.state,
      secret: newest.opened.secrets[newest.opened.secrets.length - 1]!
    }));
  if (!chainsNewest) return { owed: 'file', read };
  const state = view.state;
  const must = await secretMustChange({
    opened: newest.opened,
    chainRemovals: removals,
    set: () => whenTheSecretWasSetHere(doors, vault, commitment),
    uncopied: () => seatsWithNoCopyOnTheChain(copyOf, vault, state, readers)
  });
  if (must === null) return { owed: 'nothing', read };
  if (must.why === 'behind-the-chain') return { owed: 'count', read };
  return {
    owed: 'new-run',
    read,
    why:
      must.why === OWED_ON_THE_CHAIN.removed
        ? "a signer was removed after the vault's secret was set, so they may open it"
        : "a signer with a sealing key on the company's account holds no copy of the vault's secret on the chain"
  };
}

/** Writes every copy of the chain's secret from the kept tree. */
async function copiesWrittenHere(doors: CreateVaultDoors, vault: Hex, read: RotationRead): Promise<void> {
  const tree = read.tree!;
  const run: RunSecret = {
    secret: tree.secret,
    readers: tree.readers,
    previous: tree.previous,
    earlier: await heldSecretsOf(doors, vault)
  };
  const at = await standingNow(doors, vault, run);
  if (
    at.run === undefined ||
    lower(at.run.commitment) !== read.commitment ||
    at.standing.secret?.rootIsThisRuns !== true
  ) {
    throw new Error(
      "the sealed copies this wallet kept are not the ones the vault's signers approved, so none was written."
    );
  }
  await everyCopyWritten(doors, vault, at, at.run, run);
}

/**
 * Files the secret the chain holds as the vault's next one: sealed to every reader of the runs kept here, or, when none
 * was kept, to the seats that stay.
 */
async function chainsSecretFiledHere(doors: CreateVaultDoors, vault: Hex, read: RotationRead): Promise<string | null> {
  const own = read.tree?.secret ?? (await ownChainSecret(doors, vault, read.state, 'commitment')).secret;
  if (own === null || !(await doors.builder.secretIsTheVaults({ vault, state: read.state, secret: own }))) {
    return 'this device holds no copy of the secret the vault holds now; a signer whose copy is on the chain files it';
  }
  const base = read.newest;
  if (base === null) return "the company's records hold no secret of this vault to carry into the new one";
  const removals =
    read.tree !== null && allOn(read.tree.everReaders, read.readers) ? read.removals : base.opened.removals;
  await doors
    .records('nonce-secret')
    .put(vault, await nextRecordOf(doors, vault, base, read.tree?.everReaders ?? read.readers, own, removals));
  await doors.secretKeptHere?.drop(vault, own, read.commitment);
  return null;
}

/**
 * The next secret this wallet already made and keeps, if every run of it was sealed only to signers who stay. One that
 * a leaver was given is never raised.
 */
async function keptNextSecret(doors: CreateVaultDoors, vault: Hex, read: RotationRead): Promise<Hex | null> {
  const base = read.newest;
  if (base === null) return null;
  for (const kept of (await doors.secretKeptHere?.held(vault))?.records ?? []) {
    const secret = await nextSecretIn(doors, vault, read, base, kept);
    if (secret !== null) return secret;
  }
  return null;
}

/** The next epoch's secret in one kept record, when it is one that may still be raised. */
async function nextSecretIn(
  doors: CreateVaultDoors,
  vault: Hex,
  read: RotationRead,
  base: Newest,
  kept: SealedPool
): Promise<Hex | null> {
  const opener = nonceSecretOpenerOf(doors.me);
  let k: OpenedNonceSecrets;
  try {
    k = openNonceSecrets(kept, vault, opener);
  } catch {
    return null; // a kept record that does not open here is not the next epoch
  }
  const extends1 =
    k.secrets.length === base.opened.secrets.length + 1 &&
    base.opened.secrets.every((s, i) => lower(s) === lower(k.secrets[i]!));
  if (!extends1) return null;
  const secret = lower(k.secrets[k.secrets.length - 1]!);
  const probe = await standingNow(doors, vault, {
    secret,
    readers: read.readers,
    previous: read.commitment,
    earlier: []
  });
  const runs = probe.run === undefined ? [] : await runsOf(doors, vault, lower(probe.run.commitment));
  return runs.length > 0 &&
    runs.every((r) =>
      allOn(
        r.copies.map((c) => c.reader),
        read.readers
      )
    )
    ? secret
    : null;
}

/** Keeps in this wallet the vault's next record: the newest filed with `secret` as its next epoch, wrapped to `readers`. */
async function nextRecordKept(
  doors: CreateVaultDoors,
  vault: Hex,
  base: Newest,
  secret: Hex,
  readers: readonly Hex[]
): Promise<void> {
  if (doors.secretKeptHere === undefined)
    throw new Error('this wallet cannot keep a new secret, so none was made or raised.');
  await doors.secretKeptHere.keep(
    vault,
    secret,
    await nextRecordOf(doors, vault, base, readers, secret, base.opened.removals)
  );
}

/**
 * **THE VAULT'S NEXT NONCE-SECRET RECORD**: the newest one's epochs and `secret` as the next, wrapped to `readers`, every
 * reader of the newest one not among them named as leaving, good for `removals`.
 */
async function nextRecordOf(
  doors: CreateVaultDoors,
  vault: Hex,
  base: Newest,
  readers: readonly Hex[],
  secret: Hex,
  removals: number
): Promise<SealedPool> {
  const to = readers.map(lower);
  const leaving = base.opened.readers.map(lower).filter((k) => !to.includes(k));
  return rotateNonceSecret(
    base.rec,
    vault,
    nonceSecretOpenerOf(doors.me),
    { remaining: await sealingKeysHere(doors, vault, to, 'refuse'), leaving: leaving.map((seat) => ({ seat })) },
    secret,
    removals
  );
}

/** The vault's next secret: the one this wallet keeps, or a new one, kept in this wallet before anything is raised. */
async function nextSecretKept(doors: CreateVaultDoors, vault: Hex, read: RotationRead): Promise<Hex> {
  const base = read.newest;
  if (base === null)
    throw new Error("the company's records hold no secret of this vault to carry into a new one, so none was made.");
  const again = await keptNextSecret(doors, vault, read);
  if (again !== null) return again;
  const secret = newNonceSecret();
  await nextRecordKept(doors, vault, base, secret, read.readers);
  return secret;
}

type Carried =
  | { readonly state: 'carried' }
  | { readonly state: 'awaiting-approvals'; readonly approvals: number; readonly needed: number }
  | { readonly state: 'owed'; readonly why: string };

/** Approves (on a press only) and sets the run's secret once its approvals are met, then writes every copy. */
async function carriedWhenMet(
  doors: CreateVaultDoors,
  vault: Hex,
  from: StartStanding,
  run: RunSecret,
  may: RotationMay,
  timeFor?: NotRequired['timeFor']
): Promise<Carried> {
  let at = from;
  let r = at.standing.secret?.run ?? null;
  if (r === null || !runLive(r)) {
    return {
      state: 'owed',
      why:
        r?.beforeARemoval === true
          ? "a signer was removed after the vault's secret run was raised; pressing again raises it afresh"
          : "the vault's secret run is not open on the chain; pressing again raises it"
    };
  }
  if (r.approvals < r.needed && may === 'raise' && !approvedHere(vault, r, 'its new secret')) {
    at = await secretRunApprovedHere(doors, vault, at, run, r, NEW_SECRET_SUMMARY);
    r = at.standing.secret?.run ?? r;
  }
  if (r.approvals < r.needed) return { state: 'awaiting-approvals', approvals: r.approvals, needed: r.needed };
  if (timeFor?.(run.readers.length) === false)
    return {
      state: 'owed',
      why: 'it is approved, and too little of this action is left to set it; pressing again does'
    };
  at = await secretSetHere(doors, vault, at, run, r);
  await everyCopyWritten(doors, vault, at, at.run!, run);
  return { state: 'carried' };
}

/** The run of the next secret this wallet made and keeps, and where it stands; null when this wallet keeps none. */
async function keptRunHere(
  doors: CreateVaultDoors,
  vault: Hex,
  read: RotationRead
): Promise<{ readonly at: StartStanding; readonly run: RunSecret } | null> {
  const secret = await keptNextSecret(doors, vault, read);
  if (secret === null) return null;
  const earlier = await heldSecretsOf(doors, vault);
  const first: RunSecret = { secret, readers: read.readers, previous: read.commitment, earlier };
  const probe = await standingNow(doors, vault, first);
  const kept = probe.run === undefined ? null : await treeHere(doors, vault, lower(probe.run.commitment));
  if (kept === null || kept.secret !== secret) return null;
  const run: RunSecret = { secret, readers: kept.readers, previous: kept.previous, earlier };
  return { at: await standingNow(doors, vault, run), run };
}

/** An approved run this wallet made, set and written (the upkeep's carry); null when this wallet keeps none. */
async function keptRunCarried(doors: CreateVaultDoors, vault: Hex, read: RotationRead): Promise<Carried | null> {
  const kept = await keptRunHere(doors, vault, read);
  return kept === null ? null : carriedWhenMet(doors, vault, kept.at, kept.run, 'finish');
}

/**
 * Raises the run for the vault's next secret, and carries it out when this press meets its approvals. This wallet's
 * record is then kept again, sealed to the run's readers, since they are read afresh at the raise.
 */
async function raisedAndCarried(
  doors: CreateVaultDoors,
  vault: Hex,
  read: RotationRead,
  timeFor?: NotRequired['timeFor']
): Promise<Carried> {
  const secret = await nextSecretKept(doors, vault, read);
  const raised = await raiseASecretRunHere(doors, vault, secret);
  await nextRecordKept(doors, vault, read.newest!, secret, raised.run.readers);
  return carriedWhenMet(doors, vault, raised.at, raised.run, 'raise', timeFor);
}

/**
 * Finishes a change that nothing requires, once it is approved. One that still waits, has closed or cannot be read is
 * left alone, and the vault owes nothing for it.
 */
async function notRequiredFinished(
  doors: CreateVaultDoors,
  vault: Hex,
  read: RotationRead,
  timeFor: NotRequired['timeFor']
): Promise<Carried | null> {
  const kept = await keptRunHere(doors, vault, read).catch(() => {
    /* Nothing requires this change, so one that cannot be read now holds no action up: a later one reads it again. */
    return null;
  });
  const r = kept?.at.standing.secret?.run ?? null;
  if (kept === null || r === null || !runLive(r) || r.approvals < r.needed) return null;
  if (timeFor?.(kept.run.readers.length) === false) return null;
  return carriedWhenMet(doors, vault, kept.at, kept.run, 'finish');
}

/**
 * Raises the new secret a signer asked for, or carries on with the one this wallet raised earlier. It first refuses if
 * another change is open, before any secret is made.
 */
async function askedForHere(
  doors: CreateVaultDoors,
  vault: Hex,
  read: RotationRead,
  timeFor: NotRequired['timeFor']
): Promise<Carried> {
  if ((await keptNextSecret(doors, vault, read)) === null)
    await noOtherRunStanding(doors, vault, await standingNow(doors, vault), null);
  return raisedAndCarried(doors, vault, read, timeFor);
}

/** What a step did, as `did` names it. */
const DID = {
  copies: 'copies written',
  filed: 'new secret filed',
  set: 'new secret set',
  counted: 'filed again for the removals counted'
} as const;

/** One vault: the owed function, then its step, until nothing is owed or a step waits. */
async function oneVaultRotatedHere(
  doors: CreateVaultDoors,
  vault: Hex,
  may: RotationMay,
  notRequired: NotRequired
): Promise<VaultSecretRotated> {
  const did: string[] = [];
  const changed = (): boolean => did.some((d) => d !== DID.counted);
  const out = (o: RotationOutcome): VaultSecretRotated => ({ vault, did, ...o });
  try {
    for (let step = 0; step < 6; step += 1) {
      const owed = await vaultSecretOwedHere(doors, vault);
      if (owed.owed === 'not-started') return out({ state: 'not-owed' });
      if (owed.owed === 'nothing') {
        const more = changed()
          ? null
          : may === 'finish'
            ? await notRequiredFinished(doors, vault, owed.read, notRequired.timeFor)
            : notRequired.asked === true
              ? await askedForHere(doors, vault, owed.read, notRequired.timeFor)
              : null;
        /* Finishing an earlier change is not the secret asked for, which this press then says it did not make. */
        if (more === null && notRequired.asked === true && !did.includes(DID.set))
          return out({
            state: 'not-rotated',
            why: 'an earlier change was finished; pressing again makes a new secret'
          });
        if (more === null) return out({ state: did.length === 0 ? 'not-owed' : 'rotated' });
        if (more.state !== 'carried') return out(more);
        did.push(DID.set);
        continue;
      }
      if (owed.owed === 'copies') {
        await copiesWrittenHere(doors, vault, owed.read);
        did.push(DID.copies);
        continue;
      }
      if (owed.owed === 'file') {
        const no = await chainsSecretFiledHere(doors, vault, owed.read);
        if (no !== null) return out({ state: 'owed', why: no });
        did.push(DID.filed);
        continue;
      }
      if (owed.owed === 'count') {
        const base = owed.read.newest!;
        await doors
          .records('nonce-secret')
          .put(
            vault,
            refileNonceSecret(
              base.rec,
              vault,
              nonceSecretOpenerOf(doors.me),
              base.opened.version + 1,
              owed.read.removals
            )
          );
        did.push(DID.counted);
        continue;
      }
      const carried =
        may === 'raise'
          ? await raisedAndCarried(doors, vault, owed.read)
          : await keptRunCarried(doors, vault, owed.read);
      if (carried === null)
        return out({
          state: 'owed',
          why: `${owed.why}; a signer who stays changes it by pressing to change the vault's secret`
        });
      if (carried.state !== 'carried') return out(carried);
      did.push(DID.set);
    }
    return out({
      state: 'not-rotated',
      why: "the vault's secret change did not settle on this press; pressing again goes on from where it stopped"
    });
  } catch (e) {
    const open = notRequired.asked === true && e instanceof AnotherSecretOpen;
    return out({ state: open ? 'already-open' : 'not-rotated', why: messageOf(e) });
  }
}

/** Why a vault's secret cannot change yet, or null when it can. After a removal, the company's key changes first. */
async function waitsHere(
  doors: VaultRotationDoors,
  leaf: string | undefined
): Promise<{ readonly state: 'waits' | 'not-this-seat'; readonly why: string } | null> {
  const here = await doors.directory();
  const mine = signingPublicKeyOf(doors.material.signingSecret as Hex).toLowerCase();
  const seat = here.dir.seats.find((x) => x.signingKey.toLowerCase() === mine);
  /* Keyed on the chain's removal, as the company key's is: a leaver's retirement, which may never be filed, holds nothing up. */
  const reachedRemoved = (seats: readonly string[]) => newestKeyReached(doors, here, seats);
  const waited = await removalWaitsHere(
    here,
    seat,
    leaf === undefined ? { admittedFirst: true, reachedRemoved } : { leaf, admittedFirst: true, reachedRemoved },
    (s) =>
      mayFile(s).includes('nonce-secret') ? null : "this seat's role files no vault secret, so it does not change one",
    doors
  );
  if (waited.state === 'waits' || waited.state === 'not-this-seat') return waited;
  if (waited.state === 'ready')
    return {
      state: 'waits',
      why: "the company's key is changed first, after a signer's removal; it is changed by the next action a signer who stays takes in their wallet"
    };
  return null;
}

/**
 * The same doors, with each retired vault treated as an adopted one, so that its secret can be changed. For this change
 * only.
 */
export const heldForItsSecret = <D extends VaultOnChainDoors>(doors: D, retired: readonly Hex[]): D =>
  retired.length === 0 ? doors : { ...doors, retiredAdmitted: retired.map(lower) };

/** Changes each vault's secret where a change is owed or asked for, from a seated signer's device; a vault that cannot go on says why and the others do. */
export async function vaultSecretsRotatedHere(
  given: VaultRotationDoors,
  vaults: readonly Hex[],
  may: RotationMay,
  o: NotRequired & { readonly leaf?: string; readonly retired?: readonly Hex[] } = {}
): Promise<readonly VaultSecretRotated[]> {
  const doors = heldForItsSecret(given, o.retired ?? []);
  let waited: Awaited<ReturnType<typeof waitsHere>>;
  try {
    waited = await waitsHere(doors, o.leaf);
  } catch (e) {
    waited = { state: 'waits', why: `the company's directory could not be read (${messageOf(e)})` };
  }
  if (waited !== null) return vaults.map((vault) => ({ vault, did: [], ...waited! }));
  doors.vaultsHere?.declare(vaults);
  const out: VaultSecretRotated[] = [];
  for (const vault of vaults) out.push(await oneVaultRotatedHere(doors, lower(vault), may, o));
  return out;
}
