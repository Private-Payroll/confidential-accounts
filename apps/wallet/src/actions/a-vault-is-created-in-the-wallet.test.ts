import { identityFromSecret, newSecret } from 'midnight-identity/keys/derivation';
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import type { AccountHoldersRead } from 'midnight-identity/profile/records-key';
import { type ActIntent, intentShapeOf, routeOf } from 'midnight-identity/profile/request';
import { seatKeysFor } from 'midnight-identity/profile/seat-keys';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { OpenedAccount } from '../../../../packages/web-shared/src/company-judges.js';
import type { HoldersStanding } from '../../../../packages/web-shared/src/company-view-probe.js';
import type { DeviceRecords } from '../../../../packages/web-shared/src/deposit-on-device.js';
import type * as DirectoryFiledHere from '../../../../packages/web-shared/src/directory-filed-here.js';
import type { Keyring, KeyringMetadata } from '../../../../packages/web-shared/src/keyring-blob.js';
import type { AnsweredCall } from '../../../../packages/web-shared/src/records-source.js';
import type * as RosterFiledHere from '../../../../packages/web-shared/src/roster-filed-here.js';
import type { SecretKeptHere } from '../../../../packages/web-shared/src/vault-doors.js';
import { standIn } from '../../../../packages/web-shared/src/vault-operation.test-support.js';
import type { DirectoryHere } from '../../../../packages/web-shared/src/vault-page-doors.js';
import type {
  AccountCallChainOnTheWire,
  VaultBuilderClient
} from '../../../../packages/web-shared/src/vault-worker-client.js';
import type { Hex } from '../../../../src/core/crypto.js';
import { NO_VAULT_COUNTED } from '../../../../src/core/seat-rights.js';
import { refuseLeavingAVaultShort } from '../../../../src/core/vault-approvers.js';
import type * as VaultKeys from '../../../../src/core/vault-keys.js';
import type * as SecretReaders from '../../../../src/midnight/secret-readers.js';
import type { SealedPool } from '../../../../src/midnight/vault-pool.js';
import { aServedAccount } from '../../../../src/testing/a-sealed-account-of-members.js';
import { accountAddressFrom, vaultAddressFrom } from '../../../../src/testing/branded-ids.js';
import type { HeldKeyring } from '../keyring/held-keyring.js';
import EN from '../locales/en.json' with { type: 'json' };
import type { CompanyChain, CompanyReach } from './company-reach.js';
import type { CreateVaultReach } from './create-vault.js';
import { type Held, type StepContext, StepRefused, type Words } from './definition.js';
import { pinnedIn } from './seats-the-words-make.test-support.js';
import { firstReadsAnswered, NO_VIEW_OPENED, stepOverItsCall, viewOverItsApi } from './step-views.test-support.js';
import type { VaultDoorsReach } from './vault-doors-here.js';

/*
 * Every service answer reaches the wallet through the page, so the page's answers are forged one at a time here and
 * each is caught by the wallet's own read of the chain, its own keys or the secret it kept before the filing left.
 */

const t = vi.hoisted(() => ({
  refusalSeats: [] as unknown[],
  refusal: null as null | { code: string; says: string },
  order: [] as string[],
  filed: 'filed' as unknown
}));
vi.mock('../../../../src/midnight/secret-readers.js', async (real) => ({
  ...(await real<typeof SecretReaders>()),
  rosterRefusalOf: (input: { seats: unknown }) => {
    t.refusalSeats.push(input.seats);
    return t.refusal;
  }
}));
vi.mock('../../../../src/core/vault-keys.js', async (real) => ({
  ...(await real<typeof VaultKeys>()),
  rosterVaultKeys: (account: { signers: { id: string; vaultKeys?: { recordsKey: string } }[] }) =>
    account.signers.map((x) => ({
      signerId: x.id,
      userId: null,
      name: x.id,
      filingKey: '00',
      keys: x.vaultKeys === undefined ? null : { recordsKey: x.vaultKeys.recordsKey }
    }))
}));
vi.mock('../../../../packages/web-shared/src/directory-filed-here.js', async (real) => ({
  ...(await real<typeof DirectoryFiledHere>()),
  fileTheOwedDirectoryEntry: async (_id: string, owed: { read(): unknown }) => {
    t.order.push(owed.read() === null ? 'filed with nothing owed' : 'filed what was kept');
    return t.filed;
  }
}));
vi.mock('../../../../packages/web-shared/src/roster-filed-here.js', async (real) => ({
  ...(await real<typeof RosterFiledHere>()),
  offerVaultKeysHere: async () => {
    t.order.push('offered');
  },
  foldOffersHere: async () => {
    t.order.push('folded');
    return { folded: [], refused: [] };
  }
}));

const { companyReachFor } = await import('./company-reach.js');
const { createVaultAction, namedCode, rosterChecksOut, startRefusalOf, recordsKeepingTheSecret, vaultDoorsFor } =
  await import('./create-vault.js');

const secret = newSecret();
const identity = identityFromSecret(secret);
const LABEL = drawCompanyLabel();
const ACCOUNT = accountAddressFrom('c0'.repeat(32));
const LEAF = 'aa'.repeat(32);
/* The founding seat this wallet's words make for the company. */
const SEAT = {
  signerId: 's1',
  signingSecret: Buffer.from(seatKeysFor(identity, LABEL, 0).signingSecret).toString('hex'),
  wrappingSecret: '02'.repeat(32),
  blinding: '03'.repeat(32),
  scope: '04'.repeat(32)
};
const why = (key: string, values?: Readonly<Record<string, string | number>>) => ({
  key,
  ...(values === undefined ? {} : { values })
});
const intent = (fields: Record<string, string> = {}): ActIntent =>
  ({ name: 'create-vault', fields: { record: 'acc_1', company: LABEL, account: ACCOUNT, ...fields } }) as ActIntent;

const holdersOf = (seats: readonly string[], extra: Partial<AccountHoldersRead> = {}) =>
  standIn<AccountHoldersRead>({
    seats,
    committee: [],
    threshold: 1,
    approvals: 1,
    vaultThresholds: [],
    adoptedVaults: [],
    account: ACCOUNT,
    ...extra
  });
const NO_HOLDERS: HoldersStanding = {
  seats: [],
  approvals: 1,
  adoptedVaults: [],
  threshold: 1,
  committee: [],
  vaultThresholds: [],
  policyBar: null
};

const ctxWith = (over: Partial<StepContext> & { answers?: Record<string, unknown> } = {}) => {
  const calls: string[] = [];
  let keys: Keyring = { ...pinnedIn({ accounts: { acc_1: SEAT } }, LABEL, ACCOUNT), counter: 1 };
  const call: AnsweredCall = async (method, path) => {
    calls.push(`${method} ${path}`);
    const a = over.answers?.[`${method} ${path}`];
    return a === undefined ? { status: 404, body: { error: 'none' } } : { status: 200, body: a };
  };
  const opened: HeldKeyring = {
    read: () => structuredClone(keys),
    metadata: () => standIn<KeyringMetadata>({}),
    seal: () => {
      throw new Error('not here');
    },
    letGo: () => undefined
  };
  const ctx = standIn<StepContext>(
    stepOverItsCall({
      intent: intent(),
      asker: { origin: 'https://app.example', name: 'Payroll', rdns: 'example.payroll' },
      person: 'usr_a',
      held: { identity, secret, wallet: { drewTheLabel: () => true } },
      at: { step: 1, steps: 3 },
      signal: new AbortController().signal,
      relay: async () => {
        throw new Error('a vault is created through calls, never a bare relay');
      },
      call: firstReadsAnswered(call),
      tell: () => undefined,
      keyring: {
        open: () => opened,
        keep: async (change: (current: Keyring) => Keyring) => {
          keys = change(structuredClone(keys));
          t.order.push('kept');
        }
      },
      ...over
    })
  );
  return { ctx, calls, keysNow: () => keys };
};
const chainWith = (seats: string[] | Words): CompanyChain => ({
  indexer: { indexerUri: 'https://indexer.example', indexerWsUri: 'wss://indexer.example' },
  holders: async () =>
    Array.isArray(seats)
      ? holdersOf(seats, { committee: [{ tag: 'schnorr', value: '11'.repeat(32) }], founding: LEAF })
      : seats,
  callState: async () =>
    standIn<AccountCallChainOnTheWire>({ blockHash: 'b1', accountState: 'AAAA', parameters: 'BBBB' })
});
const builder = standIn<VaultBuilderClient>({ ownSeat: async () => LEAF });
/* The refusal a step threw, whatever else it did. */
const refusalOf = async (run: Promise<unknown>): Promise<StepRefused> => {
  const e = await run.then(
    () => null,
    (x: unknown) => x
  );
  if (!(e instanceof StepRefused)) throw new Error('the step was expected to refuse', { cause: e });
  return e;
};

beforeEach(() => {
  t.refusalSeats = [];
  t.refusal = null;
  t.order = [];
  t.filed = 'filed';
});

type Api = (path: string, init?: RequestInit) => Promise<unknown>;
const noCall: Api = async () => {
  throw new Error('no call expected');
};

describe("the company the page names is believed only as the wallet's own chain read shows it", () => {
  it('refuses an account the chain does not show carrying the label, before anything is asked of the page', async () => {
    // RED WHEN: a forged record naming another company's account is acted on because the page said it was this one
    const { ctx, calls } = ctxWith();
    await expect(companyReachFor(ctx, chainWith({ key: 'act.company.why.other-label' }), builder, why)).rejects.toThrow(
      StepRefused
    );
    expect(calls).toEqual([]);
  });

  it("refuses a seat the chain does not hold, whatever the service's records say", async () => {
    // RED WHEN: the seat the saved keys hold is acted for though the chain no longer seats it
    const { ctx } = ctxWith();
    const e = await refusalOf(companyReachFor(ctx, chainWith(['bb'.repeat(32)]), builder, why));
    expect(e.words.key).toBe('seat-not-held');
  });

  it("refuses the company's record when the service serves one for another label or account", async () => {
    // RED WHEN: a forged company record (another label, another account) is taken as the one the chain names
    const forged = aServedAccount('acc_1', [], { companyLabel: drawCompanyLabel(), contractAddress: ACCOUNT });
    const { ctx } = ctxWith({ answers: { 'GET /api/accounts/acc_1': forged } });
    const e = await refusalOf(companyReachFor(ctx, chainWith([LEAF]), builder, why));
    expect(e.words.key).toBe('not-a-company');
  });
});

/*
 * The company's directory as the wallet believes it: this seat's entry names the roster's key, Bo's another; the chain
 * holds `held`.
 */
const BO_LEAF = 'bb'.repeat(32);
const believing = (
  held: readonly string[],
  keys: Readonly<Record<string, string>> = { [LEAF]: '5a'.repeat(32), [BO_LEAF]: '7c'.repeat(32) },
  another: readonly string[] = []
) =>
  standIn<DirectoryHere>({
    dir: {
      seats: Object.entries(keys).map(([seat, wrappingKey]) => ({
        seat,
        wrappingKey,
        retired: null,
        rights: { every: true }
      }))
    },
    another: new Set(another),
    holders: { seats: held },
    leafOf: () => null
  });
const judgesFor = (held: readonly string[], keys?: Readonly<Record<string, string>>, another?: readonly string[]) =>
  standIn<CompanyReach['judges']>({
    directoryHereFor: () => async () => believing(held, keys, another),
    filingJudgeFor: () => async () => () => null
  });
const rosterOf = (notBelieved?: string[]) => async () =>
  standIn<OpenedAccount>({
    id: 'acc_1',
    signers: [{ id: 's1', status: 'active', leafCommitment: LEAF, vaultKeys: { recordsKey: '5a'.repeat(32) } }],
    notBelieved: notBelieved ?? []
  });
const builderOf = (extra: Partial<VaultBuilderClient> = {}) =>
  standIn<VaultBuilderClient>({
    companyWide: async () => '00'.repeat(32),
    bornHeldVault: async () => ({ vault: 'DE'.repeat(32), tx: 'AAAA' }),
    runsOutrun: async () => ({}),
    ...extra
  });
const doorsReach = (indexerHttp: string): VaultDoorsReach => ({
  secrets: () => ({ keep: async () => undefined, held: async () => null, drop: async () => undefined }),
  pause: async () => undefined,
  indexerHttp
});
const reachParts = (over: Partial<CompanyReach> & { api?: Api } = {}) => ({
  accountId: 'acc_1',
  label: LABEL,
  account: ACCOUNT,
  seat: SEAT,
  leaf: LEAF,
  companyKey: '11'.repeat(32),
  stepView: NO_VIEW_OPENED,
  api: noCall,
  send: async () => ({ status: 404, body: {} }),
  holders: async () => holdersOf([LEAF, 'bb'.repeat(32)]),
  judges: judgesFor([LEAF, BO_LEAF]),
  sealed: {},
  companyKeys: {},
  roster: rosterOf(),
  builder: builderOf(),
  chain: chainWith([LEAF]),
  ...over
});
const reach = (over: Partial<CompanyReach> = {}) => standIn<CompanyReach>(reachParts(over));

describe("the vault's secret is sealed only to the seats the wallet reads on the chain", () => {
  it("checks the readers against the chain's seats as the wallet read them, and refuses when the check does", async () => {
    // RED WHEN: the readers are checked against seats the page or the service named, so a signer they leave out gets no
    // copy
    await rosterChecksOut(reach()).catch(() => undefined);
    expect(t.refusalSeats).toEqual([{ seats: [LEAF, 'bb'.repeat(32)] }]);
    t.refusal = { code: 'roster-not-the-chains', says: 'the list is out of date' };
    // RED WHEN: a roster the check refuses still yields readers, so the secret is sealed to a forged list
    await expect(rosterChecksOut(reach())).rejects.toThrow(StepRefused);
  });

  it("passes a seat the chain holds that the wallet's directory does not believe, or that the roster does not name", async () => {
    const over = (held: readonly string[], keys?: Readonly<Record<string, string>>, another?: readonly string[]) =>
      reach({ holders: async () => holdersOf(held), judges: judgesFor(held, keys, another) });
    /* RED WHEN: a seat the chain holds and the directory believes is refused, so no vault can be built. */
    await expect(
      rosterChecksOut(over([LEAF, BO_LEAF], { [LEAF]: '6b'.repeat(32), [BO_LEAF]: '7c'.repeat(32) }))
    ).resolves.toBeUndefined();
    /* RED WHEN: creation waits on a seat whose attested records key is not the one its entry names, not believed here. */
    await expect(rosterChecksOut(over([LEAF, BO_LEAF.toUpperCase()], undefined, [BO_LEAF]))).resolves.toBeUndefined();
    /* RED WHEN: creation waits on a seat the chain holds that the roster does not name yet. */
    await expect(rosterChecksOut(reach({ roster: rosterOf([BO_LEAF]) }))).resolves.toBeUndefined();
  });

  it("says the adoption's send adopts that vault, and says nothing of the approval sent on the same route", async () => {
    const V = 'ab'.repeat(32);
    const moves: { adoption: boolean; chain: readonly string[]; vaults: readonly string[] }[] = [];
    const r = standIn<CompanyReach>(viewOverItsApi(reachParts({ api: async () => ({ txRef: 'r1' }) })));
    const { ctx } = ctxWith({
      movesWhoHolds: (sends, move) => {
        moves.push({
          adoption: sends.some((s) => 'start' in s && s.start === V),
          chain: sends.flatMap((s) => ('circuit' in s ? [`${s.circuit} ${s.contract}`] : [])),
          vaults: move(NO_HOLDERS).adoptedVaults
        });
      }
    });
    const doors = vaultDoorsFor(ctx, r, doorsReach('x'));
    await doors.service.startAccountCall!(V, { tx: 'AA', step: 'adoption', call: 'approve' });
    await doors.service.startAccountCall!(V, { tx: 'BB', step: 'adoption', call: 'adopt' });
    /*
     * RED WHEN: the adoption's send is taken for another signer's change, whether our service sends it or the wallet
     * sends the adopt to the chain after the service took nothing, or the approval before it is said to move who holds.
     */
    expect(moves).toEqual([{ adoption: true, chain: [`adopt ${ACCOUNT}`], vaults: [V] }]);
  });

  it("builds every call on the wallet's own read of the account", async () => {
    const r = standIn<CompanyReach>(viewOverItsApi(reachParts({ api: async () => [] })));
    const { ctx } = ctxWith();
    const doors = vaultDoorsFor(ctx, r, doorsReach('https://indexer.example'));
    // RED WHEN: a proposal is proved on an account state the page or the service handed over
    expect(await doors.proposals.service.callState('acc_1')).toEqual({
      blockHash: 'b1',
      accountState: 'AAAA',
      parameters: 'BBBB',
      account: ACCOUNT
    });
    const shape = intentShapeOf('create-vault')!;
    expect(routeOf(shape, 'GET', '/api/accounts/acc_1/call-state')).toBeNull();
    expect(routeOf(shape, 'GET', '/api/me/keys')).toBeNull();
  });

  it('counts who approves each vault from the seats the chain holds, a seat the roster does not name counting on no vault', async () => {
    const { ctx } = ctxWith();
    const doorsOver = (notBelieved: string[]) =>
      vaultDoorsFor(
        ctx,
        reach({ roster: rosterOf(notBelieved), judges: judgesFor([LEAF], { [LEAF]: '5a'.repeat(32) }) }),
        doorsReach('x')
      );
    /*
     * RED WHEN: a seat the chain holds is left out of the count, or the count is refused, because the roster names no
     * signer for it, such as one waiting for Finish adding.
     */
    const counted = await doorsOver([BO_LEAF]).approvers();
    expect([...counted.seats.keys()]).toEqual([LEAF, BO_LEAF]);
    expect(counted.seats.get(BO_LEAF)).toEqual(NO_VAULT_COUNTED);
    expect([...(await doorsOver([]).approvers()).seats.keys()]).toEqual([LEAF, BO_LEAF]);
  });

  it('adopts a vault while the named signers meet its bar, and refuses it when only a seat the roster does not name could', async () => {
    const { ctx } = ctxWith();
    const NEW = 'ab'.repeat(32) as Hex;
    const approversWith = (approvals: number) =>
      vaultDoorsFor(
        ctx,
        reach({
          roster: rosterOf([BO_LEAF]),
          holders: async () => holdersOf([LEAF, BO_LEAF], { approvals }),
          judges: judgesFor([LEAF], { [LEAF]: '5a'.repeat(32) })
        }),
        doorsReach('x')
      ).approvers();
    /* RED WHEN: an adoption waits on a seat the roster does not name while the named signers already meet the bar. */
    const met = await approversWith(1);
    expect(() => refuseLeavingAVaultShort(met, { kind: 'adopt', vault: NEW }, (v) => v)).not.toThrow();
    /* RED WHEN: a seat whose rights this wallet cannot read is counted as an approver, so an adoption passes that the chain would leave unpayable. */
    const unmet = await approversWith(2);
    expect(() => refuseLeavingAVaultShort(unmet, { kind: 'adopt', vault: NEW }, (v) => v)).toThrow(
      /its runs need 2 approvals and 1 signer could give them/u
    );
  });

  it('counts an adoption raised before a removal at one more approval for each signer removed since, as the chain does', async () => {
    const { ctx } = ctxWith();
    const outrun = reach({
      builder: builderOf({ runsOutrun: async () => ({ ['ee'.repeat(32)]: 1 }) }),
      roster: rosterOf([])
    });
    const doors = vaultDoorsFor(ctx, outrun, doorsReach('x'));
    /*
     * RED WHEN: the adoption's approvers are counted as though no signer was removed since an open run was raised, so
     * the wallet passes what the chain refuses.
     */
    expect((await doors.approvers()).removals).toBe(1);
  });

  it('names the vault to the page as soon as it is built, before it is sent', async () => {
    // RED WHEN: a vault built and then stopped before its answer is named to nobody, so a second one is created
    const told: unknown[] = [];
    const { ctx } = ctxWith({
      tell: (o) => {
        told.push(o);
      }
    });
    const doors = vaultDoorsFor(ctx, reach(), doorsReach('x'));
    await doors.builder.bornHeldVault!({ account: ACCOUNT, holders: { committee: [], threshold: 1 } });
    expect(told).toEqual([{ vault: 'de'.repeat(32) }]);
  });
});

describe("the vault's secret is kept in the wallet before its filing leaves", () => {
  it('keeps the secret first, and files nothing when it could not be kept', async () => {
    const order: string[] = [];
    const inner: DeviceRecords = () => ({
      get: async () => null,
      put: async () => {
        order.push('filed');
      },
      versions: async () => []
    });
    let refuse = false;
    const kept: SecretKeptHere = {
      keep: async () => {
        if (refuse) throw new Error('the store is full');
        order.push('kept');
      },
      held: async () => null,
      drop: async () => undefined
    };
    const records = recordsKeepingTheSecret(inner, kept);
    const filed = standIn<SealedPool>({});
    await records('nonce-secret').put('d1'.repeat(32), filed);
    // RED WHEN: the secret's filing leaves before the wallet kept it, so a page that withholds the filing loses it
    expect(order).toEqual(['kept', 'filed']);
    refuse = true;
    await expect(records('nonce-secret').put('d1'.repeat(32), filed)).rejects.toThrow(/full/);
    expect(order).toEqual(['kept', 'filed']);
    await records('pool').put('d1'.repeat(32), filed);
    // RED WHEN: every record is kept in the wallet, not the secret alone
    expect(order).toEqual(['kept', 'filed', 'filed']);
  });
});

const reachOver = (chain: CompanyChain) =>
  standIn<CreateVaultReach>({ chain: () => chain, builder: () => builder, now: () => 1 });

describe("the window lists, before the passkey, how many seats the vault's secret is sealed to, as the wallet reads the chain", () => {
  it("counts the seats from the wallet's own read, and marks the names the page gives as the page's", async () => {
    const action = createVaultAction(reachOver(chainWith([LEAF, 'bb'.repeat(32), 'cc'.repeat(32)])));
    const shown = await action.shown(intent({ readers: 'Ada, Bo' }));
    // RED WHEN: the number of readers before the passkey is the page's word, or the page's names are shown as the
    // wallet's
    expect(shown.find((l) => l.key === 'act.create-vault.shown.sealed-to')).toEqual({
      key: 'act.create-vault.shown.sealed-to',
      values: { seats: 3 },
      from: 'wallet'
    });
    expect(shown.find((l) => l.key === 'act.create-vault.shown.readers')).toEqual({
      key: 'act.create-vault.shown.readers',
      values: { names: 'Ada, Bo' },
      from: 'page'
    });
    const named = await action.shown(intent({ title: 'Payroll', about: 'For the monthly run' }));
    // RED WHEN: the description the wallet signs into the vault's name filing is not shown before the passkey, as the
    // page's
    expect(named.find((l) => l.key === 'act.create-vault.shown.about')).toEqual({
      key: 'act.create-vault.shown.about',
      values: { about: 'For the monthly run' },
      from: 'page'
    });
    // RED WHEN: the window still says it may keep the page's account as the company's: no action but the seating pins
    // one
    expect(named.some((l) => l.key === 'act.create-vault.shown.pin')).toBe(false);
    const unread = await createVaultAction(reachOver(chainWith({ key: 'x' }))).shown(intent());
    // RED WHEN: the line saying the wallet could not read the account is marked as something the wallet read
    expect(unread.some((l) => l.key === 'act.create-vault.shown.sealed-to-unread' && l.from === 'action')).toBe(true);
  });

  it("marks the company and the vault as the page names them, and what the wallet checks of them as neither the page's nor a read", async () => {
    const action = createVaultAction(reachOver(chainWith([LEAF])));
    const carrying = await action.shown(intent({ vault: 'dd'.repeat(32) }));
    const marks = carrying.map((l) => [l.key, l.from]);
    // RED WHEN: a check the wallet makes after the passkey is shown inside a line marked as only the page's words
    expect(marks).toContainEqual(['act.create-vault.shown.company', 'page']);
    expect(marks).toContainEqual(['act.create-vault.shown.company-check', 'action']);
    expect(marks).toContainEqual(['act.create-vault.shown.carry-on', 'page']);
    expect(marks).toContainEqual(['act.create-vault.shown.carry-on-check', 'action']);
    // RED WHEN: a description of what the action does is marked as something this wallet read
    for (const key of ['act.create-vault.shown.keys', 'act.create-vault.shown.nothing-else', 'act.upkeep.shown.may']) {
      expect(marks, key).toContainEqual([key, 'action']);
    }
  });
});

describe('the window promises no more privacy for the vault than the page is given', () => {
  it("says the page holds the vault's secret from the moment this wallet files it, read only", () => {
    const said = EN['act.create-vault.shown.nothing-else'];
    // RED WHEN: the window names a later moment than when the page can first read the vault
    expect(said).not.toMatch(/once the copies are written/);
    expect(said).toMatch(/The page holds the vault's secret from the moment this wallet files it/);
    // RED WHEN: the window says less than the page can read with the secret, or that it can spend
    expect(said).toMatch(
      /every amount paid into and out of the vault and where each payment out goes, and it can never spend from the vault/
    );
  });
});

describe("a refused start names its kind of stop to the page only from the start's own codes", () => {
  it("takes a retired vault to adopt again only with the vault and the company's record of the retire that retired it", async () => {
    const def = createVaultAction(standIn<CreateVaultReach>({}));
    const held = standIn<Held>({ wallet: {} });
    /*
     * RED WHEN: an adoption made again for no vault, or under something that is no record's name, is let through to be
     * built.
     */
    expect(await def.check(intent({ retired: 'prp_retire1' }), held)).toEqual(why('act.create-vault.why.not-a-retire'));
    expect(await def.check(intent({ vault: 'ab'.repeat(32), retired: 'not a record' }), held)).toEqual(
      why('act.create-vault.why.not-a-retire')
    );
    expect(await def.check(intent({ vault: 'ab'.repeat(32), retired: 'prp_retire1' }), held)).toBeNull();
  });

  it("names a start's stop, a read that failed and a vault not built, and nothing else", async () => {
    const { NOT_BUILT, START_READ_STOP, START_STOP } =
      await import('../../../../packages/web-shared/src/vault-start-stops.js');
    /*
     * RED WHEN: a kind of stop the start names is not carried, so the page cannot say which read or check stopped it.
     */
    for (const code of [
      START_STOP.readersCannotOpen,
      START_READ_STOP.chainUnread,
      START_READ_STOP.standingUnread,
      NOT_BUILT.committeeUnread
    ]) {
      expect(namedCode(code)).toBe(code);
    }
    /* RED WHEN: a code the start does not name, or none, is carried as a kind of stop. */
    for (const code of ['seat 7', 'signer-left-out', undefined]) expect(namedCode(code)).toBeUndefined();
  });

  it('the start step passes the kind of stop to its refusal, for a start not finished and for a vault not built', async () => {
    const { NOT_BUILT, START_READ_STOP, VaultStartOwed } =
      await import('../../../../packages/web-shared/src/vault-start-stops.js');
    const { VaultNotBuilt } = await import('../../../../packages/web-shared/src/vault-created-and-started.js');
    const told: Record<string, unknown>[] = [];
    const ctx = {
      tell: (o: Record<string, string | number>) => {
        told.push(o);
      }
    };
    const owed = startRefusalOf(
      new VaultStartOwed(vaultAddressFrom('ab'.repeat(32)), 'the read ran out.', START_READ_STOP.chainUnread),
      ctx
    );
    /* RED WHEN: a start not finished stops with no kind of stop, so the stop line cannot say which read failed. */
    expect(owed).toMatchObject({
      words: { key: 'act.create-vault.why.start-owed' },
      code: START_READ_STOP.chainUnread
    });
    expect(told).toEqual([{ vault: 'ab'.repeat(32), stopped: START_READ_STOP.chainUnread }]);
    const notBuilt = startRefusalOf(new VaultNotBuilt(NOT_BUILT.committeeUnread, 'no vault was built.'), ctx);
    /* RED WHEN: a vault not built stops with no kind of stop. */
    expect(notBuilt).toMatchObject({
      words: { key: 'act.create-vault.why.not-built' },
      code: NOT_BUILT.committeeUnread
    });
    /* RED WHEN: any other error is taken for a refusal of the start. */
    expect(startRefusalOf(new Error('no'), ctx)).toBeNull();
  });
});
