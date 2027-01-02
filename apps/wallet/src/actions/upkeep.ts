/**
 * What a seat action also owes its company, done in this wallet from its own reads and never from a list the page keeps.
 * What it could not do is said and left for the next seat action; a transaction the service did not confirm stops it.
 */
import { type Hex, signingPublicKeyOf } from 'vaults-core/core/crypto.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import type { ManifestEntry } from 'vaults-core/midnight/record-manifest.js';
import { WIRE_RECORDS } from 'vaults-core/midnight/sealed-record-wire.js';
import { mayFile } from 'vaults-core/midnight/seat-directory.js';
import { type KeyRotated } from 'vaults-web-shared/company-key-here.js';
import { rotateTheCompanyKeyHere } from 'vaults-web-shared/company-key-sealed.js';
import { withCompanyKeys } from 'vaults-web-shared/governed-call-on-device.js';
import { grantsWrappedAgainHere } from 'vaults-web-shared/grants-filed-here.js';
import { withoutOwedEntry } from 'vaults-web-shared/keyring-blob.js';
import { displacedToTell } from 'vaults-web-shared/own-number-taken-here.js';
import { sealPoliciesToNewSignersHere } from 'vaults-web-shared/policies-resealed-here.js';
import { keepRecoveryWindowHere, recoveryWindowHere } from 'vaults-web-shared/recovery-window-here.js';
import { readsJoinedIn } from 'vaults-web-shared/sealed-store-reach.js';
import { publishedKeysOnce } from 'vaults-web-shared/sealing-keys-here.js';
import { coinsKeptOnThisDevice } from 'vaults-web-shared/vault-coins-kept-here.js';
import { ownEntryFiled, rosterFollowed } from 'vaults-web-shared/vault-keys-given.js';
import { type RebuildDoors, seatHereIn, unnamedKeptIn, vaultNotesHere } from 'vaults-web-shared/vault-notes-here.js';
import {
  deviceSignerFrom,
  type DirectoryHere,
  type DirectoryRead,
  readersIn
} from 'vaults-web-shared/vault-page-doors.js';
import { deviceRecordsFor } from 'vaults-web-shared/vault-records-filed-here.js';
import { VaultRecordsHeld } from 'vaults-web-shared/vault-records-filed-together.js';
import { giveEachVaultSecretHere } from 'vaults-web-shared/vault-secret-given.js';

import { seatsWithNoRightsRead } from './approvers-here.js';
import { enteredFor, governanceRecordsFor } from './company-doors-of-the-step.js';
import { type CompanyReach } from './company-reach.js';
import {
  type ActionStep,
  type ShownLine,
  type StepContext,
  type StepEnd,
  StepRefused,
  type Words
} from './definition.js';
import { grantsFilingDoorsIn } from './grant-read.js';
import { stopsFor } from './leaving-read-in-the-wallet.js';
import { payKeyChangedInTheUpkeep } from './pay-key-rotated-here.js';
import { payKeySealedHere } from './pay-key-sealed-here.js';
import { policiesInTheWallet } from './policy-doors-in-the-wallet.js';
import { removalsFinishedInTheUpkeep } from './removal-finished-here.js';
import { retiredVaultsKeptHere } from './retired-vaults-here.js';
import { ActionStopped } from './run.js';
import { seatsNeverTakenLetGo } from './seats-never-taken.js';
import { anchorDoorsIn, anchoredAtTheEnd } from './upkeep-anchor-doors.js';
import { payKeySealingIn, rotationDoorsIn } from './upkeep-rotation-doors.js';
import { watchedSteps } from './upkeep-watched.js';
import type { VaultDoorsReach } from './vault-doors-here.js';
import { stillOwed, vaultSecretsChangedHere } from './vault-secrets-changed-here.js';

/** What an act may hand its upkeep. */
export interface UpkeepReach {
  /** How finishing a change of a vault's secret waits and reads; absent, as the upkeep itself does. */
  readonly vaultSecrets?: VaultDoorsReach;
}

/**
 * How a step finds the company it acts on, and how it forgets that read, so that the next one sees what the first step
 * filed or anchored.
 */
export interface UpkeepCompany {
  readonly reach: (ctx: StepContext) => Promise<CompanyReach>;
  readonly renew: () => void;
}

/** What the outcome says of the upkeep: all of it done, or some of it left for the next seat action. */
export const UPKEEP = { done: 'done', partial: 'partial' } as const;

const why = (key: string, values?: Readonly<Record<string, string | number>>): Words => ({
  key: `act.upkeep.why.${key}`,
  ...(values === undefined ? {} : { values })
});

/** A pause that ends early, as stopped, when the action is stopped. */
const pauseUntil = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new ActionStopped('stopped'));
      return;
    }
    const done = new AbortController();
    const timer = setTimeout(() => {
      done.abort();
      resolve();
    }, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new ActionStopped('stopped'));
      },
      { once: true, signal: done.signal }
    );
  });

/** How the upkeep finishes a change of a vault's secret; the change reads no indexer of its own. */
const VAULT_SECRETS: VaultDoorsReach = { pause: pauseUntil, indexerHttp: '' };

/**
 * What one vault's records are filed again from: this seat, the signers in the directory and the coins kept here. Pass
 * `read` to use a directory already read; pass `held` to send the filings later, in the step's one checked batch.
 */
export function rebuildDoorsIn(
  ctx: StepContext,
  r: CompanyReach,
  read?: DirectoryRead,
  held?: VaultRecordsHeld
): RebuildDoors {
  if (ctx.person === null) throw new StepRefused(why('no-person'));
  const me = deviceSignerFrom(r.leaf, r.companyKey, r.ownCopy);
  const directory = read ?? r.judges.directoryHereFor(r.accountId, r.label, r.account, r.companyKeys, r.roster);
  const judge = r.judges.filingJudgeFor(r.accountId, r.label, r.account, r.companyKeys, r.roster);
  return {
    account: r.account,
    builder: r.builder,
    indexer: async () => r.chain.indexer,
    vaultsHere: r.vaultsHere,
    onChain: async () => ({ holders: await r.holders() }),
    me,
    records: deviceRecordsFor(r.seat.signingSecret, judge, {
      ...readsJoinedIn(r.stepView, stopsFor(r)),
      ...(held === undefined ? {} : { held })
    }),
    signers: readersIn(directory).signers,
    seatHere: () => seatHereIn(directory, r.seat.signingSecret),
    ...unnamedKeptIn(r.stepView.current()),
    kept: coinsKeptOnThisDevice(r.onDevice, me)
  };
}

/**
 * Sends the held vault filings as one checked batch; a refused or unsent one is left for the next seat action, and only
 * a stop ends the step.
 */
export async function heldFilingsSent(held: Pick<VaultRecordsHeld, 'sent'>, left: () => void): Promise<void> {
  for (const { outcome } of await held.sent()) {
    if (outcome.status === 'fulfilled') continue;
    if (outcome.reason instanceof ActionStopped) throw outcome.reason;
    left();
  }
}

/**
 * Gives each vault's secret to every other seat that lacks it, before the anchor so that the copies are anchored too.
 * Only a seat whose role may file a secret does this. What could not be given is left for the next seat action.
 */
async function vaultSecretsGiven(
  ctx: StepContext,
  r: CompanyReach,
  w: ReturnType<typeof watchedSteps>,
  vaults: readonly string[],
  seats: readonly string[],
  left: () => void,
  held?: VaultRecordsHeld
): Promise<void> {
  const others = [...new Set(seats.map((x) => x.toLowerCase()))].filter((x) => x !== r.leaf.toLowerCase());
  if (vaults.length === 0 || others.length === 0) return;
  const read = r.judges.directoryHereFor(r.accountId, r.label, r.account, r.companyKeys, r.roster);
  let once: Promise<DirectoryHere> | null = null;
  const directory = () => (once ??= read());
  let doors: RebuildDoors;
  let mine: { readonly role: Parameters<typeof mayFile>[0]['role'] } | null;
  try {
    doors = rebuildDoorsIn(ctx, r, directory, held);
    mine = (await doors.seatHere?.()) ?? null;
  } catch (e) {
    if (e instanceof ActionStopped) throw e;
    left();
    return;
  }
  w.rethrow();
  if (mine === null || !mayFile(mine).includes('nonce-secret')) {
    left();
    return;
  }
  const published = publishedKeysOnce(
    { account: r.account, builder: r.builder, indexer: async () => r.chain.indexer },
    others
  );
  /* Asked only for seats that lack a secret, so it is said only where a copy is made. */
  const sealingKeys: typeof published = (vault, asked) => {
    ctx.doing?.('encrypting-secrets');
    return published(vault, asked);
  };
  for (const vault of vaults) {
    try {
      const done = await giveEachVaultSecretHere({
        vaultIds: [vault.toLowerCase()],
        me: doors.me,
        seats: others,
        records: doors.records,
        sealingKeys
      });
      if (done.skipped.length > 0) left();
    } catch (e) {
      if (e instanceof ActionStopped) throw e;
      left();
    }
    w.rethrow();
  }
}

/**
 * Finishes a vault secret's change that stopped part way, raising and approving nothing: a vault still owed one leaves
 * the upkeep partial. `vaults.retired` is the step's own read, so the change does not read them again.
 */
async function vaultSecretsFinished(
  ctx: StepContext,
  r: CompanyReach,
  w: ReturnType<typeof watchedSteps>,
  reach: UpkeepReach,
  vaults: { readonly adopted: readonly string[]; readonly retired: readonly string[] },
  left: () => void
): Promise<void> {
  if (vaults.adopted.length === 0 && vaults.retired.length === 0) return;
  const how = reach.vaultSecrets ?? VAULT_SECRETS;
  try {
    const retired = vaults.retired.map((v) => v.toLowerCase() as Hex);
    if (stillOwed(await vaultSecretsChangedHere(ctx, r, how, await rotationDoorsIn(r), 'finish', { retired }))) left();
  } catch (e) {
    if (e instanceof ActionStopped) throw e;
    left();
  }
  w.rethrow();
}

/**
 * Seals each policy in force again when a signer who stays cannot open it, as one batch after the vault filings. A seat
 * that may not file policies names the ones still to be sealed. A refused or failed seal leaves the upkeep partial.
 */
async function policiesSealedAgain(
  ctx: StepContext,
  r: CompanyReach,
  w: ReturnType<typeof watchedSteps>,
  left: () => void
): Promise<void> {
  let notSealed: readonly string[];
  let owed: readonly string[] = [];
  try {
    const done = await sealPoliciesToNewSignersHere(
      withCompanyKeys(
        {
          records: { ...governanceRecordsFor(r), spendingPolicies: policiesInTheWallet(r, { files: true }) },
          accountId: r.accountId,
          keyEpoch: r.companyKeys.epoch,
          filingKey: signingPublicKeyOf(r.seat.signingSecret as Hex)
        },
        r.companyKeys
      )
    );
    notSealed = done.refused.map((x) => `${x.id}: ${x.why}`);
    owed = done.owed;
  } catch (e) {
    if (e instanceof ActionStopped) throw e;
    notSealed = [messageOf(e)];
  }
  w.rethrow();
  if (notSealed.length > 0 || owed.length > 0) left();
  if (notSealed.length > 0)
    ctx.show({ key: 'act.upkeep.left.policies-not-sealed', values: { policies: notSealed.join('; ') } });
  if (owed.length > 0) ctx.show({ key: 'act.upkeep.left.policies-owed', values: { policies: owed.join(', ') } });
}

/** Names every adopted vault's records to the step's view and reads them in one request, however many vaults there are. */
const vaultRecordsDeclared = async (r: CompanyReach, vaults: readonly string[]): Promise<void> => {
  if (vaults.length === 0) return;
  r.vaultsHere.declare(vaults);
  const asked = vaults.flatMap((v) => WIRE_RECORDS.map((record) => ({ vault: v.toLowerCase(), record })));
  try {
    const view = r.stepView.current();
    view.declare({ records: asked.map((a) => ({ store: 'vault' as const, kind: a.record, id: a.vault })) });
    await view.vaultRecords(asked);
  } catch (e) {
    if (e instanceof ActionStopped) throw e;
    /* Nothing is kept from a read that failed: each vault's own read below reads its records again and says what it could not. */
  }
};

/**
 * What `read` answers. When it fails, gives `otherwise` and marks the step's work as left for later; only a stop is
 * thrown.
 */
const orLeft = <T>(read: Promise<T>, otherwise: T, left: () => void): Promise<T> =>
  read.catch((e: unknown) => {
    if (e instanceof ActionStopped) throw e;
    left();
    return otherwise;
  });

/**
 * Tells the person which offers of vault keys the roster refused, and which seats have rights this wallet cannot read
 * yet.
 */
const whatIsLeftShown = (ctx: StepContext, offers: readonly string[], seats: readonly string[]): void => {
  if (offers.length > 0) ctx.show({ key: 'act.upkeep.left.vault-keys-refused', values: { offers: offers.join('; ') } });
  if (seats.length > 0) ctx.show({ key: 'act.upkeep.left.seat-rights-unread', values: { seats: seats.join(', ') } });
};

/* What the person is told when another filing was recorded in place of theirs, by the kind of record. */
const REPLACED_WORDS: Readonly<Record<string, string>> = Object.freeze({
  person: 'act.upkeep.left.replaced-person',
  vendor: 'act.upkeep.left.replaced-person',
  policy: 'act.upkeep.left.replaced-setting',
  grants: 'act.upkeep.left.replaced-readers',
  roster: 'act.upkeep.left.replaced-signers',
  directory: 'act.upkeep.left.replaced-signers',
  run: 'act.upkeep.left.replaced-run',
  'vault-info': 'act.upkeep.left.replaced-vault-setting',
  'spending-policy': 'act.upkeep.left.replaced-vault-setting'
});
/* A vault's own records are filed by this wallet, never by a press, so nobody is told to make one again. */
const replacedWords = ({ store, kind }: Pick<ManifestEntry, 'store' | 'kind'>): string =>
  store === 'vault' ? 'act.upkeep.left.replaced-vault' : (REPLACED_WORDS[kind] ?? 'act.upkeep.left.replaced-record');

const ROTATED: ReadonlySet<KeyRotated['state']> = new Set(['rotated', 'rotated-elsewhere']);
const LEFT_FOR_LATER: ReadonlySet<KeyRotated['state']> = new Set(['not-rotated', 'filed-not-anchored', 'waits']);
const NOT_YET_ANCHORED = /not yet anchored/u;

/**
 * The first step runs before the action seals anything: it files this seat's owed entry, changes a key that must change
 * and updates the roster. The last files the vaults' records, gives their secrets, seals policies and anchors.
 */
export function upkeepSteps(company: UpkeepCompany, reach: UpkeepReach, o: { readonly ownEntry?: boolean } = {}) {
  let partial = false;
  let payKeyWaits = false;
  const waits = (): void => {
    payKeyWaits = true;
  };
  /* A change that waits for other signers says so before anything else that was left. */
  const endOf = (ctx: StepContext, didAnything: boolean): StepEnd => {
    ctx.tell({ upkeep: partial ? UPKEEP.partial : UPKEEP.done });
    if (payKeyWaits) return 'needs-approvals';
    if (partial) return 'not-finished';
    return didAnything ? 'done' : 'not-needed';
  };
  const offersRefused: string[] = [];
  /*
   * Marks something as left for the next seat action. When it is an offer of vault keys the roster refused, the person
   * is told its seat and why.
   */
  const left = (offerRefused?: string): void => {
    partial = true;
    if (offerRefused !== undefined) offersRefused.push(offerRefused);
  };
  const payKeyDoors = { rotationDoorsIn, left, waits, pause: pauseUntil };
  /*
   * When the anchor could not read who is leaving, that is shown on a line of its own saying what to do, once for each
   * step.
   */
  const leavingUnread = (ctx: StepContext) => {
    const said = new Set<string>();
    return (reason: string): void => {
      partial = true;
      if (said.has(reason)) return;
      said.add(reason);
      ctx.show({ key: 'act.upkeep.left.leaving-unread', values: { why: reason } });
    };
  };

  const first: ActionStep = {
    title: { key: 'act.upkeep.step.first' },
    run: async (ctx) => {
      const w = watchedSteps(ctx);
      let r = w.watching(await company.reach(ctx));
      let changed = false;
      if (o.ownEntry === true && ctx.keyring !== null) {
        try {
          const kept = ctx.keyring.open().read().directoryEntriesOwed?.[r.accountId] ?? null;
          if (kept !== null) {
            const filed = await ownEntryFiled(
              r.accountId,
              {
                read: () => ctx.keyring!.open().read().directoryEntriesOwed?.[r.accountId] ?? null,
                settle: () => ctx.keyring!.keep((k) => withoutOwedEntry(k, r.accountId))
              },
              { signingSecret: r.seat.signingSecret as Hex, companyKeys: r.companyKeys },
              async () => (await r.holders()).founding ?? null,
              r.stepView
            );
            if (typeof filed === 'object') left();
            if (filed === 'filed') changed = true;
          }
        } catch (e) {
          if (e instanceof ActionStopped) throw e;
          left();
        }
        w.rethrow();
      }
      /* Before the key is changed: a change made over a seat nobody retired leaves its person unable to be seated again. */
      const finished = await removalsFinishedInTheUpkeep(ctx, r, signingPublicKeyOf(r.seat.signingSecret as Hex), left);
      w.rethrow();
      if (finished) {
        changed = true;
        company.renew();
        r = w.watching(await company.reach(ctx));
      }
      const rotate = async (): Promise<KeyRotated | null> => {
        try {
          return await rotateTheCompanyKeyHere(await rotationDoorsIn(r));
        } catch (e) {
          if (e instanceof ActionStopped) throw e;
          return null;
        }
      };
      let rotated = await rotate();
      w.rethrow();
      if (
        rotated !== null &&
        (rotated.state === 'filed-not-anchored' || (rotated.state === 'waits' && NOT_YET_ANCHORED.test(rotated.why)))
      ) {
        changed = true;
        const anchored = await anchoredAtTheEnd(await anchorDoorsIn(r, leavingUnread(ctx))).catch((e: unknown) => {
          if (e instanceof ActionStopped) throw e;
          return { notAnchored: String(e) };
        });
        w.rethrow();
        if ('notAnchored' in anchored) left();
        if (rotated.state === 'waits') rotated = await rotate();
        w.rethrow();
      }
      if (rotated === null || LEFT_FOR_LATER.has(rotated.state)) left();
      if (rotated === null || rotated.state === 'filed-not-anchored') changed = true;
      if (rotated !== null && ROTATED.has(rotated.state)) {
        company.renew();
        r = w.watching(await company.reach(ctx));
      }
      const at = r;
      const sealed = async (key: Hex) => payKeySealedHere(ctx, at, w, left, payKeySealingIn(at, true, key));
      if (await payKeyChangedInTheUpkeep(r, ctx, { ...payKeyDoors, sealed })) changed = true;
      w.rethrow();
      /* The read grants in force, wrapped again to the company's newest key and sealed to every seat, when owed. */
      const rewrapped = await grantsWrappedAgainHere(grantsFilingDoorsIn(r)).catch((e: unknown) => {
        if (e instanceof ActionStopped) throw e;
        return { state: 'not-wrapped' as const, why: String(e) };
      });
      w.rethrow();
      if (rewrapped.state === 'not-wrapped') left();
      if (rewrapped.state === 'filed') changed = true;
      try {
        const companyKeys = await r.judges.companyKeysFor(r.accountId, r.sealed, r.seat);
        const followed = await rosterFollowed({
          accountId: r.accountId,
          companyKeys,
          signingSecret: r.seat.signingSecret as Hex,
          label: r.label,
          account: r.account,
          reads: r.judges.rosterReadsFor(r.accountId, r.label, r.account),
          entered: enteredFor(r),
          view: r.stepView
        });
        if (followed.changed) changed = true;
        for (const offer of followed.refused) left(`seat ${offer.seat}: ${offer.why}`);
      } catch (e) {
        if (e instanceof ActionStopped) throw e;
        left();
      }
      w.rethrow();
      /* A seat whose rights this wallet cannot read yet is counted on no vault; the person is told which, and what clears it. */
      const unread = await orLeft(seatsWithNoRightsRead(r), [], left);
      w.rethrow();
      if (changed) company.renew();
      whatIsLeftShown(ctx, offersRefused, unread);
      return endOf(ctx, changed || rotated?.state === 'rotated');
    }
  };

  const lastRun = async (ctx: StepContext): Promise<StepEnd | undefined> => {
    ctx.doing?.('checking-records');
    const w = watchedSteps(ctx);
    const r = w.watching(await company.reach(ctx));
    let vaults: readonly string[] = [];
    let retired: readonly string[] = [];
    let seats: readonly string[] = [];
    try {
      const held = await r.holders();
      vaults = held.adoptedVaults;
      seats = held.seats;
    } catch (e) {
      if (e instanceof ActionStopped) throw e;
      left();
    }
    /* Read once for the whole step; one that cannot be read leaves the upkeep partial and holds back no adopted vault's work. */
    try {
      retired = await retiredVaultsKeptHere(r, {
        builder: r.builder,
        indexer: async () => r.chain.indexer,
        account: r.account
      });
    } catch (e) {
      if (e instanceof ActionStopped) throw e;
      left();
    }
    await vaultRecordsDeclared(r, vaults);
    /* Every vault's records and secret copies are filed together after they are all read: one check, then each in order. */
    const held = new VaultRecordsHeld((writes) => r.stepView.current().write(writes));
    for (const vault of vaults) {
      const notes = await vaultNotesHere(rebuildDoorsIn(ctx, r, undefined, held), vault.toLowerCase() as Hex);
      w.rethrow();
      if ((notes.of !== 'as-filed' && notes.of !== 'filed') || (notes.unsealed ?? []).length > 0) left();
    }
    /* A retired vault whose secret is still kept, or half changed, is finished and given as an adopted one is. */
    await vaultSecretsFinished(ctx, r, w, reach, { adopted: vaults, retired }, left);
    await vaultSecretsGiven(ctx, r, w, [...vaults, ...retired], seats, left, held);
    ctx.doing?.('checking-records');
    await heldFilingsSent(held, left);
    w.rethrow();
    await payKeySealedHere(ctx, r, w, left, payKeySealingIn(r, false));
    await policiesSealedAgain(ctx, r, w, left);
    let anchored = 0;
    ctx.doing?.('anchoring-records');
    try {
      const done = await anchoredAtTheEnd(await anchorDoorsIn(r, leavingUnread(ctx)));
      if ('notAnchored' in done) left();
      else anchored = done.anchored;
    } catch (e) {
      if (e instanceof ActionStopped) throw e;
      left();
    }
    const replaced = displacedToTell(r.accountId);
    if (replaced.length > 0) left();
    for (const key of new Set(replaced.map(replacedWords))) ctx.show({ key });
    w.rethrow();
    const window = await keepRecoveryWindowHere(
      r.accountId,
      () => recoveryWindowHere(r, { anchoredOnly: true }),
      r.treeKept
    ).catch((e: unknown) => {
      if (e instanceof ActionStopped) throw e;
      return null;
    });
    if (window?.unread !== undefined) left();
    w.rethrow();
    ctx.tell({ upkeep: partial ? UPKEEP.partial : UPKEEP.done, anchored });
    await seatsNeverTakenLetGo(ctx, r);
    return replaced.length > 0 ? 'not-finished' : undefined;
  };
  const last: ActionStep = {
    title: { key: 'act.upkeep.step.last' },
    run: async (ctx) => {
      try {
        return await lastRun(ctx);
      } catch (e) {
        /* What the action was asked for is done by now, so a no to this step's own fee leaves the upkeep partial and no more. */
        if (!(e instanceof ActionStopped) || ctx.saidNoToAFee?.() !== true) throw e;
        ctx.tell({ upkeep: UPKEEP.partial });
        return 'not-finished';
      }
    }
  };

  return { first, last } as const;
}

/** The lines every seat action's window shows before the passkey: what it may also do, as this wallet, never the page, decides. */
export const upkeepShown = (o: { readonly ownEntry?: boolean } = {}): ShownLine[] => [
  { key: 'act.upkeep.shown.may', from: 'action' },
  ...(o.ownEntry === true ? [{ key: 'act.upkeep.shown.entry', from: 'action' as const }] : []),
  { key: 'act.upkeep.shown.retirement', from: 'action' },
  { key: 'act.upkeep.shown.rotation', from: 'action' },
  { key: 'act.upkeep.shown.pay-key-change', from: 'action' },
  { key: 'act.upkeep.shown.roster', from: 'action' },
  { key: 'act.upkeep.shown.vaults', from: 'action' },
  { key: 'act.upkeep.shown.finish', from: 'action' },
  { key: 'act.upkeep.shown.secrets', from: 'action' },
  { key: 'act.upkeep.shown.pay-key', from: 'action' },
  { key: 'act.upkeep.shown.policies', from: 'action' },
  { key: 'act.upkeep.shown.anchor', from: 'action' }
];

/** What is checked of the upkeep after the passkey. */
export const UPKEEP_CHECK: Words = Object.freeze({ key: 'act.upkeep.check.worked-out' });
