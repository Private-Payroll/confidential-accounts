/* The shared steps a seat action calls, stood in so their order and arguments are tried, and the company the tests stand them over. */
import { identityFromSecret, newSecret } from 'midnight-identity/keys/derivation';
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import type { AccountHoldersRead } from 'midnight-identity/profile/records-key';
import type { DirectoryHere } from 'vaults-web-shared/vault-page-doors.js';
import { vi } from 'vitest';

import type * as AnchoredOnTheWayInModule from '../../../../packages/web-shared/src/anchored-on-the-way-in.js';
import type * as CompanyKeySealedModule from '../../../../packages/web-shared/src/company-key-sealed.js';
import { type ViewHeld } from '../../../../packages/web-shared/src/company-view.js';
import { believeAll, NOTHING_LANDED } from '../../../../packages/web-shared/src/company-view.test-support.js';
import type { Keyring, OwedDirectoryEntry } from '../../../../packages/web-shared/src/keyring-blob.js';
import type * as PayKeyWrappedHereModule from '../../../../packages/web-shared/src/pay-key-wrapped-here.js';
import type { PayKeyWrapDoors } from '../../../../packages/web-shared/src/pay-key-wrapped-here.js';
import type * as PoliciesResealedHereModule from '../../../../packages/web-shared/src/policies-resealed-here.js';
import type * as RecordsAnchoredHereModule from '../../../../packages/web-shared/src/records-anchored-here.js';
import type { AnsweredCall } from '../../../../packages/web-shared/src/records-source.js';
import type { CoinsKeptHere } from '../../../../packages/web-shared/src/vault-coins-kept-here.js';
import type * as VaultKeysGivenModule from '../../../../packages/web-shared/src/vault-keys-given.js';
import type * as VaultNotesHereModule from '../../../../packages/web-shared/src/vault-notes-here.js';
import type * as VaultPageDoorsModule from '../../../../packages/web-shared/src/vault-page-doors.js';
import type * as VaultPrivateDepositModule from '../../../../packages/web-shared/src/vault-private-deposit.js';
import type * as VaultSecretGivenModule from '../../../../packages/web-shared/src/vault-secret-given.js';
import type { VaultOnChainOnTheWire } from '../../../../packages/web-shared/src/vault-worker-wire.js';
import { vaultsReadInTheView } from '../../../../packages/web-shared/src/vaults-read-in-the-view.js';
import { signingPublicKeyOf } from '../../../../src/core/crypto.js';
import type { RotateChange } from '../../../../src/midnight/seat-directory.js';
import { aWorkerAnswering } from '../../../../src/testing/a-worker-that-answers-only-what-a-test-hands-it.js';
import { holdersAdopting } from '../../../../src/testing/account-holders-adopting.js';
import { acmeAccountOf } from '../../../../src/testing/acme-account-of-signers.js';
import { accountAddressFrom } from '../../../../src/testing/branded-ids.js';
import {
  aChainServing,
  aCompanyKeyHere,
  aCompanyReachServing,
  aDirectorySeat,
  aDirectoryWith,
  aStepContext,
  aSuperAdminWorkerListing,
  intent,
  judgesServing,
  nothingElse,
  rosterReadsServing,
  SECRETS_KEPT_NOWHERE
} from './a-company-reach.test-support.js';
import type { CompanyReach } from './company-reach.js';
import { type StepContext } from './definition.js';
import type * as LeavingReadInTheWalletModule from './leaving-read-in-the-wallet.js';
import { callOf, NO_VIEW_OPENED, viewsOfTheStep } from './step-views.test-support.js';
import type * as VaultSecretsChangedHereModule from './vault-secrets-changed-here.js';

type RotationDoors = Parameters<typeof CompanyKeySealedModule.rotateTheCompanyKeyHere>[0];
export type AnchorOnTheWayInDoors = Parameters<typeof AnchoredOnTheWayInModule.anchoredOnTheWayIn>[0];
type NotesDoors = Parameters<typeof VaultNotesHereModule.vaultNotesHere>[0];
type RosterDoors = Parameters<typeof VaultKeysGivenModule.rosterFollowed>[0];
type GiveInput = Parameters<typeof VaultSecretGivenModule.giveEachVaultSecretHere>[0];
type OnTheWayInAnswer =
  | Awaited<ReturnType<typeof AnchoredOnTheWayInModule.anchoredOnTheWayIn>>
  | ((
      doors: AnchorOnTheWayInDoors
    ) => Promise<Awaited<ReturnType<typeof AnchoredOnTheWayInModule.anchoredOnTheWayIn>>>);
type DirectorySeat = DirectoryHere['dir']['seats'][number];
type ResealDoors = Parameters<typeof PoliciesResealedHereModule.sealPoliciesToNewSignersHere>[0];

const t = vi.hoisted(() => ({
  order: [] as string[],
  /** The vaults the account lists retired and does not hold again. */
  retired: [] as string[],
  rotated: [] as unknown[],
  rotationDoors: null as null | RotationDoors,
  anchorDoors: [] as AnchorOnTheWayInDoors[],
  rebuilt: [] as { doors: NotesDoors; vault: string }[],
  onTheWayIn: { anchored: 2, head: '00' } as OnTheWayInAnswer,
  anchorNow: { anchored: 3, head: '00' } as unknown,
  roster: async (_d: RosterDoors): Promise<unknown> => null,
  notes: { of: 'as-filed', notes: [], unexplained: 0, said: [] } as unknown,
  owedFiled: [] as unknown[],
  gives: [] as GiveInput[],
  give: null as null | 'real' | ((input: GiveInput) => Promise<unknown>),
  /** The sealed-pool records a vault's secret is given through, in memory, when a test drives the real give. */
  store: null as null | ((record: string) => unknown),
  /** What each real give returned, in order. */
  givenOut: [] as Awaited<ReturnType<typeof VaultSecretGivenModule.giveEachVaultSecretHere>>[],
  /** Each change of the vault secrets the upkeep asked for, and what each answers. */
  changed: [] as { may: unknown; o: unknown }[],
  change: [] as unknown[],
  /** What sealing the spending policies again answers, and the doors it was handed. */
  resealed: null as unknown,
  resealDoors: null as null | ResealDoors,
  /** Whether the anchor's read of who is leaving could be made; unread, it binds nobody new and says why. */
  leavingRead: true,
  /** The seats owed the newest pay key, each sealed through the step's own door; `not-held` without the key, or what it throws. */
  payKey: [] as readonly string[] | 'not-held' | Error
}));
export { t };
vi.mock('./leaving-read-in-the-wallet.js', async (real) => ({
  ...(await real<typeof LeavingReadInTheWalletModule>()),
  leavingForTheAnchor: (_r: unknown, _key: unknown, unread?: (why: string) => void) => async () => {
    if (!t.leavingRead) unread?.('the seat bar of the company was not read');
    return { boundaries: new Map([['ee'.repeat(32), {}]]), unchecked: new Set<string>() };
  }
}));
vi.mock('../../../../packages/web-shared/src/policies-resealed-here.js', async (real) => ({
  ...(await real<typeof PoliciesResealedHereModule>()),
  sealPoliciesToNewSignersHere: async (doors: ResealDoors) => {
    t.order.push('reseal');
    t.resealDoors = doors;
    if (t.resealed instanceof Error) throw t.resealed;
    return t.resealed ?? { sealed: [], refused: [], skipped: [], owed: [], notThisSeat: true };
  }
}));
vi.mock('../../../../packages/web-shared/src/pay-key-wrapped-here.js', async (real) => {
  const actual = await real<typeof PayKeyWrappedHereModule>();
  return {
    ...actual,
    payKeyWrappedHere: async (doors: PayKeyWrapDoors) => {
      t.order.push('pay key');
      if (t.payKey instanceof Error) throw t.payKey;
      if (t.payKey === 'not-held') return 'not-held';
      const owed = t.payKey.map((leaf) => ({ leaf, sealed: '0xab' }));
      const seals = await actual.sealedToEach(doors, { epoch: 0, key: '0x11' }, owed);
      return { ...seals, unwrapped: seals.notSealed.map((x) => x.leaf) };
    }
  };
});
vi.mock('./vault-secrets-changed-here.js', async (real) => ({
  ...(await real<typeof VaultSecretsChangedHereModule>()),
  vaultSecretsChangedHere: async (...a: unknown[]) => {
    t.order.push('finish');
    t.changed.push({ may: a[4], o: a[5] });
    return t.change;
  }
}));
vi.mock('../../../../packages/web-shared/src/company-key-sealed.js', async (real) => ({
  ...(await real<typeof CompanyKeySealedModule>()),
  rotateTheCompanyKeyHere: async (doors: RotationDoors) => {
    t.order.push('rotate');
    t.rotationDoors = doors;
    const next = t.rotated.shift();
    if (next instanceof Error) throw next;
    return next ?? { state: 'not-needed' };
  }
}));
vi.mock('../../../../packages/web-shared/src/vault-private-deposit.js', async (real) => ({
  ...(await real<typeof VaultPrivateDepositModule>()),
  depositIntoCompanyVault: async () => {
    t.order.push('deposit');
    return { note: { nonce: '01'.repeat(32), token: '9b'.repeat(32), value: 1n } };
  }
}));
vi.mock('../../../../packages/web-shared/src/vault-notes-here.js', async (real) => ({
  ...(await real<typeof VaultNotesHereModule>()),
  vaultNotesHere: async (doors: NotesDoors, vault: string) => {
    t.order.push(`refile ${vault.slice(0, 4)}`);
    t.rebuilt.push({ doors, vault });
    return t.notes;
  }
}));
vi.mock('../../../../packages/web-shared/src/anchored-on-the-way-in.js', async (real) => ({
  ...(await real<typeof AnchoredOnTheWayInModule>()),
  anchoredOnTheWayIn: async (doors: AnchorOnTheWayInDoors) => {
    t.order.push('anchor');
    t.anchorDoors.push(doors);
    const answer = t.onTheWayIn;
    return typeof answer === 'function' ? answer(doors) : answer;
  },
  directoryChangeFiledHere: async (_doors: unknown, _change: unknown, signedFor: number) => {
    t.order.push(`filed the change ${signedFor}`);
    return { version: signedFor, anchor: {} };
  }
}));
vi.mock('../../../../packages/web-shared/src/records-anchored-here.js', async (real) => ({
  ...(await real<typeof RecordsAnchoredHereModule>()),
  anchorTheRecordsHere: async () => {
    t.order.push('anchor now');
    return t.anchorNow;
  }
}));
vi.mock('../../../../packages/web-shared/src/vault-page-doors.js', async (real) => {
  const doors = await real<typeof VaultPageDoorsModule>();
  return {
    ...doors,
    deviceRecordsFor: (...a: Parameters<typeof doors.deviceRecordsFor>) =>
      t.store === null ? doors.deviceRecordsFor(...a) : t.store
  };
});
vi.mock('../../../../packages/web-shared/src/vault-secret-given.js', async (real) => {
  const given = await real<typeof VaultSecretGivenModule>();
  return {
    ...given,
    giveEachVaultSecretHere: async (input: GiveInput) => {
      t.order.push(`give ${input.seats.map((s) => s.slice(0, 4)).join('+')} ${String(input.vaultIds[0]).slice(0, 4)}`);
      t.gives.push(input);
      if (t.give === 'real') {
        const out = await given.giveEachVaultSecretHere(input);
        t.givenOut.push(out);
        return out;
      }
      if (t.give !== null) return t.give(input);
      return { given: input.vaultIds, had: [], skipped: [] };
    }
  };
});
vi.mock('../../../../packages/web-shared/src/vault-keys-given.js', async (real) => ({
  ...(await real<typeof VaultKeysGivenModule>()),
  ownEntryFiled: async (_id: string, owed: { read(): unknown; settle(): Promise<void> }) => {
    t.owedFiled.push(owed.read());
    await owed.settle();
    return 'filed';
  },
  rosterFollowed: async (d: RosterDoors) => {
    t.order.push('roster');
    const r = await t.roster(d);
    return typeof r === 'object' && r !== null && 'refused' in r ? r : { changed: Boolean(r), refused: [] };
  }
}));

export const { rebuildDoorsIn, upkeepSteps, UPKEEP } = await import('./upkeep.js');
export const { anchorDoorsIn } = await import('./upkeep-anchor-doors.js');
export const { rotationDoorsIn } = await import('./upkeep-rotation-doors.js');
export const { viewOfTheStep } = await import('./company-reach.js');
export const { createVaultAction } = await import('./create-vault.js');
export const { giveVaultKeysAction } = await import('./give-vault-keys.js');
export const { privateDepositAction } = await import('./private-deposit.js');
export const { oneOffPaymentAction } = await import('./one-off-payment.js');

export const secret = newSecret();
export const identity = identityFromSecret(secret);
export const LABEL = drawCompanyLabel();
export const ACCOUNT = accountAddressFrom('c0'.repeat(32));
export const LEAF = 'aa'.repeat(32);
export const VAULTS = ['d1'.repeat(32), 'd2'.repeat(32)];
export const JOINER = 'bb'.repeat(32);
export const SEAT = {
  signerId: 's1',
  signingSecret: '01'.repeat(32),
  wrappingSecret: '02'.repeat(32),
  blinding: '03'.repeat(32),
  scope: '04'.repeat(32)
};
export const CHAIN_STATE = { blockHash: 'b1', accountState: 'AAAA', parameters: 'BBBB' };

/* What a view of the company reads before its first answer: no directory filed yet, and no record entered. */
const viewsFirstRead = (path: string, body?: string): { status: number; body: unknown } | undefined => {
  if (path === '/api/accounts/acc_1/directory') return { status: 200, body: { filings: [] } };
  if (path === '/api/accounts/acc_1/manifest/newest') {
    const asked: { records: unknown[] } = JSON.parse(body!);
    return { status: 200, body: { versions: asked.records.map(() => 0) } };
  }
  return undefined;
};

/** `reach` with its step's view of the company opened over `ctx`'s calls (or `call`, standing in for them), wired as the wallet wires it. */
export const withItsView = (reach: CompanyReach, ctx: StepContext, call: AnsweredCall = callOf(ctx)): CompanyReach => {
  const later = { judges: reach.judges, roster: reach.roster };
  const chain = { ...reach.chain, holders: async () => reach.holders() };
  const stepView = viewOfTheStep({ ...ctx, ...viewsOfTheStep(call) }, { ...reach, chain }, later);
  return { ...reach, stepView, vaultsHere: vaultsReadInTheView(() => stepView.current(), reach.builder) };
};

/** A device that keeps no coin and is asked for none. */
export const COINS_KEPT_NOWHERE: CoinsKeptHere = { coins: async () => [], keep: async () => undefined };

/** What the four actions are built over, every door refusing by name. */
export const theActionsReach = {
  chain: () => aChainServing({}),
  builder: () => aWorkerAnswering({}),
  now: () => 1,
  secrets: () => SECRETS_KEPT_NOWHERE,
  pause: async () => undefined,
  indexerHttp: 'x'
};

/** A change of the company's key as a seat signs it, every field a placeholder. */
export const aRotation = (): RotateChange => ({
  kind: 'rotate',
  epoch: 1,
  keyCheck: 'cc'.repeat(32),
  after: 3,
  wraps: [],
  previous: { iv: 'dd'.repeat(12), tag: 'dd'.repeat(16), body: 'dd'.repeat(32) },
  previousPayKey: 'ee'.repeat(32),
  waiting: [],
  signatures: [{ publicKey: LEAF, signature: 'ab'.repeat(64) }]
});

/** A vault as the chain holds it for this company, started unless `over` says otherwise, holding nothing. */
export const aVaultOnChain = (
  over: Partial<Extract<VaultOnChainOnTheWire, { onChain: true }>> = {}
): VaultOnChainOnTheWire => ({
  onChain: true,
  state: '00',
  notesFromThisBuild: true,
  everCreated: [],
  account: ACCOUNT,
  started: true,
  ...over
});

/** What a test hands `ctxWith`: the directory entry its saved keys owe, and the calls its service answers beyond the first reads. */
export interface CtxOver {
  readonly owed?: OwedDirectoryEntry;
  readonly answer?: (method: string, path: string) => { status: number; body: unknown } | undefined;
}

/** A directory entry this seat signed and the company's directory does not yet hold. */
export const anOwedEntry = (): OwedDirectoryEntry => ({
  person: 'usr_a',
  company: LABEL,
  signed: {
    committeeKey: { tag: 'k', value: 'k' },
    entry: {
      account: ACCOUNT,
      signingKey: SEAT.signingSecret,
      wrappingKey: SEAT.wrappingSecret,
      seat: LEAF,
      signature: 'e'
    }
  }
});

export const ctxWith = (
  name: 'create-vault' | 'give-vault-keys' | 'private-deposit' | 'admit-signer' | 'approve-proposal',
  over: CtxOver = {}
) => {
  const calls: string[] = [];
  const told: Record<string, string | number> = {};
  let keys: Keyring = {
    accounts: { acc_1: SEAT },
    counter: 1,
    ...(over.owed === undefined ? {} : { directoryEntriesOwed: { acc_1: over.owed } })
  };
  const ctx = aStepContext({
    intent: intent(name, { record: 'acc_1', company: LABEL, account: ACCOUNT }),
    steps: 4,
    keys,
    held: { identity, secret, account: 0 },
    relay: async () => {
      throw new Error('upkeep sends through its calls, never a bare relay');
    },
    call: async (method, path, body) => {
      calls.push(`${method} ${path}`);
      return over.answer?.(method, path) ?? viewsFirstRead(path, body) ?? { status: 200, body: {} };
    },
    tell: (o) => {
      Object.assign(told, o);
    },
    keyring: {
      open: () => ({
        read: () => structuredClone(keys),
        metadata: nothingElse('reading the metadata of the keys'),
        seal: nothingElse('sealing the keys'),
        letGo: nothingElse('letting the keys go')
      }),
      keep: async (change) => {
        keys = change(structuredClone(keys));
        t.order.push('kept');
      }
    }
  });
  return { ctx, calls, told, keysNow: () => keys };
};

/* A view that answers only a read of records, each never filed; every other read or write through it throws. */
export const GRANTS_NEVER_FILED: ViewHeld<AccountHoldersRead> = {
  current: () =>
    new Proxy(NO_VIEW_OPENED.current(), {
      get: (v, name) =>
        name === 'records'
          ? async (asked: readonly unknown[]) => asked.map(() => ({ versions: [] }))
          : Reflect.get(v, name)
    }),
  again: () => NO_VIEW_OPENED.again('')
};

/** What the company's roster is read with, and the keys read after a change, as the stood-in steps are handed them. */
export const ROSTER_READS = rosterReadsServing({});
export const KEYS_AFTER_THE_CHANGE = aCompanyKeyHere();
export const KEYS_BEFORE_THE_CHANGE = aCompanyKeyHere();
/** The wallet's own worker, and the chain reads it makes at the wallet's own indexer or at another. */
export const ANCHORS_AT_THE_WALLETS_INDEXER = { ...NOTHING_LANDED };
export const ANCHORS_AT_ANOTHER_INDEXER = { ...NOTHING_LANDED };
export const WALLETS_INDEXER = {
  indexerUri: 'https://indexer.wallet.example',
  indexerWsUri: 'wss://indexer.wallet.example'
};
export const THE_WALLETS_BUILDER = aWorkerAnswering({
  roundsOnChain: async () => ({}),
  superAdmins: aSuperAdminWorkerListing(() => ({ adopted: [], retired: t.retired })),
  anchorsOnChain: async (q) =>
    q.indexer.indexerUri === WALLETS_INDEXER.indexerUri ? ANCHORS_AT_THE_WALLETS_INDEXER : ANCHORS_AT_ANOTHER_INDEXER
});

/** Who holds the company: `seats`, with the vaults `adopted` adopted by its account. */
export const holdersOf = (seats: readonly string[], adopted: readonly string[] = VAULTS): AccountHoldersRead => ({
  ...holdersAdopting(adopted),
  seats,
  account: ACCOUNT,
  founding: LEAF
});

export const reachWith = (over: Partial<CompanyReach> = {}): CompanyReach =>
  aCompanyReachServing({
    accountId: 'acc_1',
    label: LABEL,
    account: ACCOUNT,
    seat: SEAT,
    leaf: LEAF,
    companyKey: '11'.repeat(32),
    /* The step's view of the company: this stand-in reads only the read grants through it, and none was ever filed. */
    stepView: GRANTS_NEVER_FILED,
    holders: async () => holdersOf([LEAF]),
    judges: judgesServing({
      keysFoundFor: async () => aCompanyKeyHere(),
      directoryHereFor: () => async () => aDirectoryWith(LABEL, []),
      directoryWithItsRecordsFor: () => async () => aDirectoryWith(LABEL, []),
      filingJudgeFor: () => believeAll,
      vouchingFor: () => ({ runs: async () => [], identity: async () => null }),
      tagSeatsFor: () => async () => new Map(),
      leavesFor: () => async () => [],
      seatsAdmittedOn: async () => new Set(),
      companyKeysFor: async () => KEYS_AFTER_THE_CHANGE,
      rosterReadsFor: () => ROSTER_READS
    }),
    roster: async () => ({ ...acmeAccountOf('acc_1', [], ACCOUNT, LABEL), notBelieved: [], refused: [] }),
    served: () => '22'.repeat(32),
    companyKeys: KEYS_BEFORE_THE_CHANGE,
    builder: THE_WALLETS_BUILDER,
    chain: aChainServing({ indexer: WALLETS_INDEXER, callState: async () => CHAIN_STATE }),
    /* The step's vaults, read only through a view a test opens (`withItsView`): this stand-in opens none. */
    vaultsHere: {
      declare: () => undefined,
      read: async () => {
        throw new Error('no view of the company was opened to read the vaults through');
      }
    },
    ...over
  });

/** A company whose chain seats this seat and a joiner, with both vaults, and whose directory believes this seat in `role`. */
export const givingReach = (
  role: DirectorySeat['role'] | null = 'admin',
  over: Partial<CompanyReach> = {}
): CompanyReach => {
  const believed = async () =>
    aDirectoryWith(
      LABEL,
      role === null
        ? []
        : [
            aDirectorySeat(LEAF, {
              signingKey: signingPublicKeyOf(SEAT.signingSecret).toLowerCase(),
              wrappingKey: '00'.repeat(32),
              role
            })
          ]
    );
  return reachWith({
    holders: async () => holdersOf([LEAF, JOINER]),
    judges: { ...reachWith().judges, directoryHereFor: () => believed },
    ...over
  });
};

export const company = (reaches = [reachWith()]) => {
  let read = 0;
  const renewed: number[] = [];
  return {
    renewed,
    doors: {
      reach: async () => reaches[Math.min(read++, reaches.length - 1)]!,
      renew: () => {
        renewed.push(read);
      }
    }
  };
};

/** Clears what the stood-in shared steps recorded, before each test. */
export const resetTheSteps = () => {
  vi.stubGlobal('localStorage', {});
  t.changed = [];
  t.change = [];
  t.resealed = null;
  t.resealDoors = null;
  t.leavingRead = true;
  t.payKey = [];
  t.order = [];
  t.rotated = [];
  t.rotationDoors = null;
  t.anchorDoors = [];
  t.rebuilt = [];
  t.owedFiled = [];
  t.gives = [];
  t.give = null;
  t.store = null;
  t.givenOut = [];
  t.retired = [];
  t.onTheWayIn = { anchored: 2, head: '00' };
  t.anchorNow = { anchored: 3, head: '00' };
  t.roster = async () => null;
  t.notes = { of: 'as-filed', notes: [], unexplained: 0, said: [] };
};
