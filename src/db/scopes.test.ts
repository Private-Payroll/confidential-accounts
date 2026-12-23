/** The checks that make the scopes a caller hands the store, against the real database. */
import * as L from '@midnightntwrk/ledger-v9';
import { readCompanyLabel } from 'midnight-identity/profile/company-label';
import postgres from 'postgres';
import { inviteKeyOf } from 'vaults-core/core/stored-keys.js';
import type { Invite, SealedAccount, SealedRun, User } from 'vaults-core/core/types.js';
import type { AuthorityRead } from 'vaults-core/midnight/ledger.js';
import { superAdminRequestBytes } from 'vaults-core/midnight/super-admin-request.js';
import { describe, expect, it, onTestFinished } from 'vitest';

import { freshDatabase } from '../testing/fresh-store.js';
import { aCompanyMade, aPersonSignedIn } from '../testing/scopes-through-their-checks.js';
import { CompanyAlreadyKept, CompanyStore } from './company-store.js';
import { RowTaken } from './company-store/row-taken.js';
import { PostgresSessionStore } from './postgres-sessions.js';
import { partVersionsOf, PostgresStore, VersionMoved, versionOf } from './postgres-store.js';
import {
  companyAccessIn,
  type CompanyWriteScopeOf,
  isPersonScope,
  readerScopeOf,
  type SuperAdminChain
} from './scopes.js';
import { PostgresCompanyRecords } from './vault-records.js';

const SEALED = { iv: '00', tag: '11', body: '22' };
const ADDRESS_OF_C1 = 'ee'.repeat(32);
const account = (id: string, extra: Partial<SealedAccount> = {}): SealedAccount => ({
  id,
  createdAt: '2026-11-01T00:00:00.000Z',
  keyEpoch: 0,
  signerCount: 1,
  memberUserIds: ['usr_a'],
  pendingSigners: [],
  wrappedKeys: [],
  inboxPublicKey: 'aa',
  sealedPolicy: SEALED,
  wiring: 'chain',
  companyLabel: null,
  ...extra
});
const waiting = (id: string, userId: string) => ({
  id,
  userId,
  createdAt: 'x',
  sealed: { ephemeral: '00', ...SEALED }
});
const user = (id: string, walletKey = `wk_${id}`): User => ({
  id,
  email: null,
  name: id,
  keyBundle: null,
  walletKey,
  createdAt: 'x'
});
const invite = (token: string, extra: Partial<Invite> = {}): Invite => ({
  token: inviteKeyOf(token),
  accountId: 'c1',
  kind: 'signer',
  createdAt: '2026-11-03T00:00:00.000Z',
  acceptanceHash: 'ah',
  ...extra
});

const NOT_MADE = /^this was not a scope a check made, so nothing was read or written\.$/u;

const opened = async (...accounts: SealedAccount[]) => {
  const db = await freshDatabase();
  const store = await PostgresStore.open(db.sql);
  const scopes: CompanyWriteScopeOf[] = [];
  for (const a of accounts) scopes.push(await aCompanyMade(store, a));
  return { ...db, store, scopes };
};

/** A store on its own pool whose every query is written down by the driver's debug hook. */
const watched = async (url: string) => {
  const seen: { text: string; values: unknown[] }[] = [];
  const sql = postgres(url, {
    fetch_types: false,
    onnotice: () => undefined,
    debug: (_c: number, text: string, values: unknown[]) => {
      seen.push({ text, values });
    }
  });
  onTestFinished(() => sql.end({ timeout: 5 }));
  return { store: await PostgresStore.open(sql), seen };
};
const settingsIn = (seen: readonly { text: string; values: unknown[] }[]): unknown[] =>
  seen.filter((q) => q.text.includes('set_config')).map((q) => q.values[0]);

describe("a company scope is made only for a person the company's own rows admit", () => {
  it('a sign-in the sign-in check did not make admits nobody, however its rows read', async () => {
    // RED WHEN: a copy or a literal of a sign-in, carrying a member's or a reader's row, is let into a company.
    const { sql } = await opened(account('c1'), account('c2', { memberUserIds: ['usr_b'] }));
    const ada = await aPersonSignedIn(sql, 'usr_a');
    const forged = { ...ada, membership: [{ company: 'c2', seat: 'member' as const, kinds: [] }] };
    expect(Object.isFrozen(ada) && Object.isFrozen(ada.membership)).toBe(true);
    // @ts-expect-error a copy is not a sign-in the check made
    expect(() => companyAccessIn(forged, 'c2')).toThrow(/not a sign-in the sign-in check made/);
    const reading = {
      person: ada.person,
      user: ada.user,
      membership: [{ company: 'c2', seat: 'reader' as const, kinds: ['run'] }]
    };
    // @ts-expect-error a literal is not a sign-in the check made
    expect(() => readerScopeOf(reading, 'c2')).toThrow(/not a sign-in the sign-in check made/);
  });

  it('a member is let in to read and write their company, and to no other', async () => {
    // RED WHEN: the members' rows stop admitting a member, or a member's rows admit them to another company.
    const { sql } = await opened(account('c1'), account('c2', { memberUserIds: ['usr_b'] }));
    const ada = await aPersonSignedIn(sql, 'usr_a');
    const access = companyAccessIn(ada, 'c1');
    expect(access.seat).toBe('member');
    if (access.seat !== 'member') return;
    expect([access.scope.company, access.scope.writes]).toEqual(['c1', true]);
    expect(companyAccessIn(ada, 'c2').seat).toBe('none');
    expect(companyAccessIn(await aPersonSignedIn(sql, 'usr_z'), 'c1').seat).toBe('none');
  });

  it("a reader is let in only to a read its grant's kinds allow, and is offered no write", async () => {
    // RED WHEN: a reader is given a scope for a kind its grant does not read, or a read beyond its kinds runs.
    const { store, sql, scopes } = await opened(account('c1'));
    const c1 = store.at(scopes[0]!);
    const read = partVersionsOf((await c1.read((r) => r.getAccount()))!).readers;
    await c1.write((ops) => ops.writeReaders({ sequence: 1, userIds: ['usr_r'], kinds: { usr_r: ['run'] } }, read));
    const rhea = await aPersonSignedIn(sql, 'usr_r');
    expect(companyAccessIn(rhea, 'c1')).toEqual({ seat: 'reader', kinds: ['run'] });
    const runs = readerScopeOf(rhea, 'c1')!;
    expect(runs.kinds).toEqual(['run']);
    expect(await store.at(runs).read((r) => r.listRuns())).toEqual([]);
    await expect(store.at(runs).read((r) => r.listProposals())).rejects.toThrow(/not granted its proposals/);
    const records = (await PostgresCompanyRecords.open(sql)).readsUnder(runs);
    expect(await records.get('run', 'r1')).toBeNull();
    for (const asked of [
      () => records.get('policy', 'p1'),
      () => records.versions('policy', 'p1'),
      () => records.at('policy', 'p1', 1),
      () =>
        records.readEach([
          { kind: 'run', id: 'r1', every: false },
          { kind: 'policy', id: 'p1', every: false }
        ])
    ])
      await expect(asked()).rejects.toThrow(/not granted its policy records/);
    expect((await store.at(runs).read((r) => r.getAccount()))?.id).toBe('c1');
    expect('write' in store.at(runs)).toBe(false);
    expect('put' in records).toBe(false);
    expect(readerScopeOf(await aPersonSignedIn(sql, 'usr_a'), 'c1')).toBeNull();
    const writes = (s: CompanyWriteScopeOf) => s;
    // @ts-expect-error a reader's scope is not a scope that writes
    expect(() => writes(runs)).not.toThrow();
    // @ts-expect-error a reader's scope offers no write
    expect(store.at(runs).write).toBeUndefined();
  });

  it('a pending signer is served the account and its roster, and handed no company scope', async () => {
    // RED WHEN: a pending signer is handed a company scope, or a member is served as one waiting.
    const { store, sql } = await opened(account('c1', { pendingSigners: [waiting('sgn_1', 'usr_p')] }));
    const pat = await aPersonSignedIn(sql, 'usr_p');
    expect(companyAccessIn(pat, 'c1')).toEqual({ seat: 'pending' });
    const awaited = await store.accountAwaited(pat, 'c1');
    expect([awaited?.account.id, awaited?.roster]).toEqual(['c1', null]);
    expect(await store.accountAwaited(await aPersonSignedIn(sql, 'usr_a'), 'c1')).toBeNull();
  });

  it('a write in one company refuses a row naming another, before anything is written', async () => {
    // RED WHEN: a scope's write files a row whose own company is another's.
    const { store } = await opened(account('c2'));
    const scope = await aCompanyMade(store, account('c1'));
    const run: SealedRun = {
      id: 'run_1',
      accountId: 'c2',
      period: '2026-11',
      status: 'draft',
      payslips: [],
      keyEpoch: 0,
      sealed: SEALED
    };
    await expect(store.at(scope).write((ops) => ops.putRun(run, 0))).rejects.toThrow(/company c2/);
    expect(await store.at(scope).read((r) => r.listRuns())).toEqual([]);
  });

  it('a look-alike of a scope is refused at every door, whatever its type says', async () => {
    // RED WHEN: a door of the store takes an object that no check made, because it carries the right fields.
    const { store, sql } = await opened(account('c1'));
    const lookups = await CompanyStore.open(sql);
    await expect(
      // @ts-expect-error a lookup names only a person a check made a scope for
      lookups.lookupBy('app.label', 'x', (s) => s.asPerson({ person: 'usr_a' }))
    ).rejects.toThrow(NOT_MADE);
    // @ts-expect-error a literal is not an invitation's scope
    await expect(lookups.readInvitation({ token: 't' }, async () => 1)).rejects.toThrow(NOT_MADE);
    // @ts-expect-error a literal is not a company scope that writes
    await expect(lookups.writeIn({ company: 'c1', writes: true }, async () => 1)).rejects.toThrow(NOT_MADE);
    // @ts-expect-error a literal is not a company scope
    await expect(lookups.readIn({ company: 'c1', writes: false }, async () => 1)).rejects.toThrow(NOT_MADE);
    // @ts-expect-error a literal is not a company scope
    await expect(store.at({ company: 'c1', writes: true }).write(async () => 1)).rejects.toThrow(NOT_MADE);
    // @ts-expect-error a literal is not a company scope
    await expect(store.at({ company: 'c1', writes: false }).read(async () => 1)).rejects.toThrow(NOT_MADE);
    // @ts-expect-error a literal is not an invitation's scope
    await expect(store.invitation({ token: 't' }).invite()).rejects.toThrow(NOT_MADE);
  });
});

describe('a super admin is let in by the chain, or by a change kept at its counter', () => {
  const ADDRESS = 'c0'.repeat(32);
  const holder = () => {
    const secret = L.sampleSigningKey();
    return { secret, key: L.signatureVerifyingKey(secret) };
  };
  const ADMIN = holder();
  const JOINING = holder();
  const RAISED = holder();
  const asks = (who: ReturnType<typeof holder>, company = 'c1') => ({
    key: who.key,
    signature: L.signData(who.secret, superAdminRequestBytes(company, 'sam', ADDRESS)).value
  });
  const heldAt = (counter: bigint): AuthorityRead => ({
    state: 'read',
    address: ADDRESS,
    authority: { committee: [ADMIN.key], threshold: 1, counter, shape: 'one-key', hasDuplicateMembers: false }
  });
  const chainAt = (counter: bigint): SuperAdminChain => ({
    addressOf: async () => ADDRESS,
    authorityOf: async () => heldAt(counter),
    signatureCheck: async () => ({ verifySignature: (k, d, s) => L.verifySignature(k, d, s) })
  });

  it('a key on the committee holding the account is let in to write, and a stranger is not', async () => {
    // RED WHEN: a key the chain names is refused, or one it does not name is let in with nothing kept.
    const { store, sql } = await opened(account('c1'));
    const sam = (await aPersonSignedIn(sql, 'sam')).person;
    const admin = await store.superAdminScopeOf(sam, 'c1', asks(ADMIN), chainAt(4n));
    expect(admin).toEqual({ scope: expect.objectContaining({ company: 'c1', writes: true }) });
    expect(await store.superAdminScopeOf(sam, 'c1', asks(JOINING), chainAt(4n))).toEqual({
      refused: 'not-a-super-admin'
    });
  });

  it("a key a change kept at the chain's counter names joining is let in, and not once the chain moves past it", async () => {
    // RED WHEN: a kept change is not read, or one kept at a counter the chain has moved past still lets a key in.
    const { store, sql, scopes } = await opened(account('c1'));
    const c1 = store.at(scopes[0]!);
    await c1.write((ops) =>
      ops.putCommitteeSignatures(
        {
          accountId: 'c1',
          address: ADDRESS,
          counter: '4',
          proposed: [{ to: { committee: [ADMIN.key, JOINING.key], threshold: 1 }, signatures: [] }],
          sentAt: null
        },
        0
      )
    );
    const at = { contract: 'account' as const, address: ADDRESS, counter: '4' };
    const committee = { committee: [RAISED.key], threshold: 1 };
    await c1.write((ops) =>
      ops.setSuperAdminChanges(
        [
          {
            accountId: 'c1',
            chainId: 'x1',
            company: 'c1',
            salt: 's',
            change: {
              kind: 'super-admins',
              from: { committee: [ADMIN.key], threshold: 1 },
              ...committee,
              contracts: [at]
            },
            raisedBy: { key: RAISED.key, signature: 's' },
            joined: []
          }
        ],
        new Map()
      )
    );
    const sam = (await aPersonSignedIn(sql, 'sam')).person;
    for (const who of [JOINING, RAISED]) {
      expect('scope' in (await store.superAdminScopeOf(sam, 'c1', asks(who), chainAt(4n)))).toBe(true);
      expect(await store.superAdminScopeOf(sam, 'c1', asks(who), chainAt(5n))).toEqual({
        refused: 'not-a-super-admin'
      });
    }
  });

  it('a company not kept, a signature over another company, and an unread chain are each refused by name', async () => {
    // RED WHEN: any of these is let in, or refused under another name.
    const { store, sql } = await opened(account('c1'));
    const sam = (await aPersonSignedIn(sql, 'sam')).person;
    expect(await store.superAdminScopeOf(sam, 'c9', asks(ADMIN, 'c9'), chainAt(4n))).toEqual({ refused: 'not-found' });
    expect(await store.superAdminScopeOf(sam, 'c1', asks(ADMIN, 'c2'), chainAt(4n))).toEqual({ refused: 'not-signed' });
    const unread = {
      ...chainAt(4n),
      authorityOf: async (): Promise<AuthorityRead> => ({ state: 'unreachable', address: ADDRESS, why: 'down' })
    };
    expect(await store.superAdminScopeOf(sam, 'c1', asks(ADMIN), unread)).toEqual({
      refused: 'chain-unread',
      why: 'down'
    });
    const none = { ...chainAt(4n), addressOf: async () => null };
    expect(await store.superAdminScopeOf(sam, 'c1', asks(ADMIN), none)).toEqual({ refused: 'no-company' });
  });
});

describe('a company is made once', () => {
  it('a company already kept is refused by name, and nothing of it is written again', async () => {
    // RED WHEN: making a company opens one that is already kept.
    const { store } = await opened(account('c1'));
    let ran = false;
    await expect(
      store.makeCompany('c1', async () => {
        ran = true;
      })
    ).rejects.toThrow(CompanyAlreadyKept);
    expect(ran).toBe(false);
    const made = await store.makeCompany('c2', (ops) => ops.createAccount(account('c2')));
    expect([made.scope.company, made.scope.writes]).toEqual(['c2', true]);
  });
});

describe('a person is made once', () => {
  it("a person's scope is made only by the insert of their user row", async () => {
    // RED WHEN: making a person hands back a scope for a person already kept, or for a wallet key another holds.
    const { store } = await opened();
    const ada = await store.makePerson(user('usr_ada'));
    expect(await store.userOf(ada)).toMatchObject({ id: 'usr_ada', name: 'usr_ada' });
    await expect(store.makePerson(user('usr_ada'))).rejects.toThrow(VersionMoved);
    await expect(store.makePerson({ ...user('usr_ada'), name: 'Eve' })).rejects.toThrow(VersionMoved);
    await expect(store.makePerson(user('usr_eve', 'wk_usr_ada'))).rejects.toThrow(RowTaken);
    expect(await store.userOf(ada)).toMatchObject({ name: 'usr_ada' });
  });
});

describe('an invitation is read and written under its token alone', () => {
  it("an invitation's transactions name its token, and never a company", async () => {
    // RED WHEN: an invitation's transaction sets the company, or is not keyed on its token.
    const { store, url, scopes } = await opened(account('c1'));
    await store.at(scopes[0]!).write((ops) => ops.putInvite(invite('tok-1'), 0));
    const { store: seen, seen: queries } = await watched(url);
    const opened1 = await seen.openInvitation(inviteKeyOf('tok-1'));
    expect(opened1?.invite.accountId).toBe('c1');
    await seen.invitation(opened1!.scope).companyNamed();
    expect(settingsIn(queries)).toEqual(['app.invitation', 'app.invitation']);
    expect(await store.openInvitation(inviteKeyOf('tok-none'))).toBeNull();
  });

  it('a seat is not requested by someone already on the company, nor held once its invitation is taken back', async () => {
    // RED WHEN: a member's seat request is filed, or a revoked invitation's seat is held.
    const { store, scopes } = await opened(account('c1'));
    const c1 = store.at(scopes[0]!);
    await c1.write((ops) => ops.putInvite(invite('tok-1'), 0));
    const { scope, invite: read } = (await store.openInvitation(inviteKeyOf('tok-1')))!;
    const at = store.invitation(scope);
    expect(await at.fileSeatRequest(waiting('sgn_9', 'usr_a'), read, read)).toBe('already-on-this-account');
    expect(await at.fileSeatRequest(waiting('sgn_1', 'usr_n'), read, { ...read, subjectId: 'sgn_1' })).toBe('filed');
    expect(await at.waitsFor('sgn_1', 'usr_n')).toBe(true);
    expect(typeof (await at.holdSeat(60_000))).toBe('number');
    const now = (await at.invite())!;
    await c1.write((ops) => ops.putInvite({ ...now, revokedAt: 'x' }, versionOf(now)));
    expect(await at.holdSeat(60_000)).toBe('taken-back');
  });

  it('a link writes only its own invitation, never another of the same company', async () => {
    // RED WHEN: an invitation's write takes an Invite whose token is not the one its link opened.
    const { store, scopes } = await opened(account('c1'));
    const c1 = store.at(scopes[0]!);
    await c1.write((ops) => ops.putInvite(invite('tok-1'), 0));
    await c1.write((ops) => ops.putInvite(invite('tok-2'), 0));
    const { scope } = (await store.openInvitation(inviteKeyOf('tok-1')))!;
    const other = (await store.openInvitation(inviteKeyOf('tok-2')))!.invite;
    const at = store.invitation(scope);
    await expect(at.acceptAsPayee(other, 'x', null)).rejects.toThrow(/another invitation/);
    await expect(at.fileSeatRequest(waiting('sgn_1', 'usr_n'), other, other)).rejects.toThrow(/another invitation/);
    expect((await store.openInvitation(inviteKeyOf('tok-2')))!.invite.acceptedAt).toBeUndefined();
  });
});

describe('a sign-in reads only the row its key names', () => {
  it('a signed-in request reads its sign-in, its person and their companies in one transaction', async () => {
    // RED WHEN: a signed-in request takes more than one transaction, or misses the person's rows.
    const { store, sql, url } = await opened(account('c1'));
    const ada = await store.makePerson(user('usr_a'));
    const { token } = await new PostgresSessionStore(sql).issue(ada);
    const { store: seen, seen: queries } = await watched(url);
    queries.length = 0;
    const signed = await seen.signedIn(token);
    expect(queries.filter((q) => /^\s*begin\b/iu.test(q.text))).toHaveLength(1);
    expect('user' in signed && [signed.person.person, signed.user.id, signed.membership]).toEqual([
      'usr_a',
      'usr_a',
      [{ company: 'c1', seat: 'member', kinds: [] }]
    ]);
    expect(settingsIn(queries)).toEqual(['app.session', 'app.person']);
    if (!('user' in signed)) return;
    expect(companyAccessIn(signed, 'c1').seat).toBe('member');
    expect(companyAccessIn(signed, 'c2').seat).toBe('none');
    await store.putUserOf(signed.person, { ...signed.user, name: 'renamed' }, versionOf(signed.user));
    expect((await store.userOf(signed.person))?.name).toBe('renamed');
    await expect(store.putUserOf(signed.person, user('usr_b'), 0)).rejects.toThrow(/only in their own scope/);
  });

  it("a person's companies come oldest first, whatever their names", async () => {
    // RED WHEN: a person's companies are listed in any order but the one they were made in.
    const { store, sql } = await opened(account('cb'), account('ca'), account('cc'));
    const ada = await store.makePerson(user('usr_a'));
    const { token } = await new PostgresSessionStore(sql).issue(ada);
    const signed = await store.signedIn(token);
    expect('user' in signed && signed.membership.map((m) => m.company)).toEqual(['cb', 'ca', 'cc']);
  });

  it('a revoked sign-in, an unknown token and a sign-in of no user sign nobody in, each saying why', async () => {
    // RED WHEN: any of these signs somebody in, or the reason given is another's.
    const { store, sql, owner } = await opened();
    const sessions = new PostgresSessionStore(sql);
    const revoked = await sessions.issue(await store.makePerson(user('usr_a')));
    await sessions.revoke(revoked.token);
    expect(await store.signedIn(revoked.token)).toEqual({ refused: 'revoked' });
    expect(await store.signedIn('never-issued')).toEqual({ refused: 'unknown-or-expired' });
    const gone = await sessions.issue(await store.makePerson(user('usr_gone')));
    await owner`DELETE FROM users WHERE id = 'usr_gone'`;
    expect(await store.signedIn(gone.token)).toEqual({
      refused: 'no-such-user',
      person: 'usr_gone'
    });
  });

  it('a sign-in is issued only to a person a check made', async () => {
    // RED WHEN: a sign-in is issued to a bare person id that no check made a scope for.
    const { sql, owner } = await opened();
    // @ts-expect-error a person's id is not a scope a check made
    await expect(new PostgresSessionStore(sql).issue('usr_a')).rejects.toThrow(NOT_MADE);
    expect(await owner`SELECT user_id FROM sessions`).toEqual([]);
  });

  it('a wallet key reads only the one user row it names', async () => {
    // RED WHEN: the lookup by wallet key is not keyed on that key, or answers another user.
    const { store, url } = await opened();
    await store.makePerson(user('usr_a'));
    await store.makePerson(user('usr_b'));
    const { store: seen, seen: queries } = await watched(url);
    const found = await seen.personOfWalletKey('  wk_usr_b ');
    expect(found?.user.id).toBe('usr_b');
    expect(found !== null && isPersonScope(found.person) && found.person.person).toBe('usr_b');
    expect(await seen.personOfWalletKey('wk_none')).toBeNull();
    expect(queries.filter((q) => q.text.includes('set_config')).map((q) => q.values.slice(0, 2))).toEqual([
      ['app.wallet_key', 'wk_usr_b'],
      ['app.wallet_key', 'wk_none']
    ]);
  });
});

describe('a label reads only what payslips need of its one company', () => {
  it("a label reads its company's runs of a period and its account address, and nothing of another", async () => {
    // RED WHEN: a label reads another company, or more than the runs and the address.
    const label = readCompanyLabel(`co_${'ab'.repeat(32)}`)!;
    const { store, scopes } = await opened(account('c1', { companyLabel: label }), account('c2'));
    const c1 = store.at(scopes[0]!);
    const c2 = store.at(scopes[1]!);
    const read = partVersionsOf((await c1.read((r) => r.getAccount()))!).deploy;
    await c1.write((ops) => ops.writeDeploy({ contractAddress: ADDRESS_OF_C1, addressSource: 'chain' }, read));
    expect(await store.accountUnderLabel(label)).toEqual({ contractAddress: ADDRESS_OF_C1, addressSource: 'chain' });
    const run = (id: string, accountId: string): SealedRun => ({
      id,
      accountId,
      period: '2026-11',
      status: 'draft',
      payslips: [],
      keyEpoch: 0,
      sealed: SEALED
    });
    await c1.write((ops) => ops.putRun(run('run_c1', 'c1'), 0));
    await c2.write((ops) => ops.putRun(run('run_c2', 'c2'), 0));
    expect((await store.runsUnderLabel(label, '2026-11')).map((r) => r.id)).toEqual(['run_c1']);
    expect(await store.accountUnderLabel('co_' + 'cd'.repeat(32))).toBeNull();
  });
});

const methodsOf = (proto: object): string[] =>
  Object.getOwnPropertyNames(proto)
    .filter((name) => name !== 'constructor')
    .sort();
const THE_CHECKS = [
  'signedIn',
  'accountAwaited',
  'superAdminScopeOf',
  'openInvitation',
  'makeCompany',
  'makePerson',
  'personOfWalletKey'
];
const THE_SCOPED_DOORS = ['at', 'invitation', 'userOf', 'putUserOf'];
const THE_LOOKUPS_BEFORE_ANY_SCOPE = ['ownerOfAddress', 'runsUnderLabel', 'accountUnderLabel', 'companyOfLabel'];
const THE_COMPANY_STORE_S_DOORS = {
  checks: ['inNewCompany', 'lookupBy'],
  scoped: ['readIn', 'writeIn', 'asPersonIn', 'inInvitation', 'readInvitation'],
  lookups: ['ownerOfAddress', 'companyOfLabel']
};

describe('the store reads or writes a company only through a scope a check made', () => {
  it('every method of the store is a check, a door taking its scope, or a lookup made before any scope', () => {
    // RED WHEN: the store keeps or gains a method that reads or writes a company by its id rather than a check's scope.
    const allowed = new Set([...THE_CHECKS, ...THE_SCOPED_DOORS, ...THE_LOOKUPS_BEFORE_ANY_SCOPE]);
    expect(methodsOf(PostgresStore.prototype).filter((name) => !allowed.has(name))).toStrictEqual([]);
  });

  it("every public method of the company store is a check's door, a scoped door, or a lookup", () => {
    // RED WHEN: the company store keeps or gains a public method that opens a company by its id rather than a check's scope.
    const allowed = new Set([
      ...THE_COMPANY_STORE_S_DOORS.checks,
      ...THE_COMPANY_STORE_S_DOORS.scoped,
      ...THE_COMPANY_STORE_S_DOORS.lookups
    ]);
    expect(methodsOf(CompanyStore.prototype).filter((name) => !allowed.has(name))).toStrictEqual([]);
  });

  it("a company's records are read and filed only under a check's scope", () => {
    // RED WHEN: the company records keep or gain a read or filing that takes a company id rather than a scope.
    expect(methodsOf(PostgresCompanyRecords.prototype)).toStrictEqual(['readsUnder', 'under']);
  });
});
