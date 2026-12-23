/** The store's other operations on the real database. */
import { drawCompanyLabel, readCompanyLabel } from 'midnight-identity/profile/company-label';
import postgres from 'postgres';
import type { CollectedCommitteeSignatures, KeptSuperAdminChange } from 'vaults-core/core/committee-kept.js';
import { newSigningKeypair } from 'vaults-core/core/crypto.js';
import { SimulatedCommitments, SimulatedLedger } from 'vaults-core/core/ledger.js';
import { ROSTER_ID } from 'vaults-core/core/roster-record.js';
import { inviteKeyOf } from 'vaults-core/core/stored-keys.js';
import type { AccountDeploy, CompanyVault, Invite, SealedAccount, SealedRun, User } from 'vaults-core/core/types.js';
import type { VaultKeysOffer } from 'vaults-core/core/vault-keys.js';
import type { ManifestEntry } from 'vaults-core/midnight/record-manifest.js';
import { companyRecordEntry, recordKeyOf, signManifestEntry } from 'vaults-core/midnight/record-manifest.js';
import type { TreeHeader } from 'vaults-core/midnight/record-tree.js';
import { EMPTY_ROOT } from 'vaults-core/midnight/record-tree.js';
import { checkedAfter, nextTreeHeader, proofsOf, TreeKept, treeKeyOf } from 'vaults-core/midnight/record-tree.js';
import type { SealedCompanyRecord } from 'vaults-core/midnight/sealed-record-wire.js';
import type { DirectoryFiling } from 'vaults-core/midnight/seat-directory.js';
import { firstBatchOf, holdersOf, tagInATest } from 'vaults-web-shared/testing/record-tree-double.js';
import { describe, expect, it } from 'vitest';

import { AccountService } from '../core/account-service.js';
import { freshDatabase } from '../testing/fresh-store.js';
import { aCompanyMade } from '../testing/scopes-through-their-checks.js';
import { RowTaken } from './company-store/row-taken.js';
import { partVersionsOf, PostgresStore, profileOf, VersionMoved, versionOf } from './postgres-store.js';
import { writtenBy } from './store-network.js';
import { userIdsKept } from './system-views.js';
import { PostgresCompanyRecords } from './vault-records.js';

const SEALED = { iv: '00', tag: '11', body: '22' };
const account = (id: string): SealedAccount => ({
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
  companyLabel: null
});
const withNoAccount = async () => {
  const { sql, owner } = await freshDatabase();
  return { sql, owner, store: await PostgresStore.open(sql) };
};
const withAccounts = async (first: string, second?: string) => {
  const { sql, owner, store } = await withNoAccount();
  const scope = await aCompanyMade(store, account(first));
  const scope2 = second === undefined ? scope : await aCompanyMade(store, account(second));
  return { sql, owner, store, scope, scope2, at: store.at(scope), at2: store.at(scope2) };
};
const offer = (seat: string, person: string): VaultKeysOffer => ({
  person,
  seat,
  signingKey: 's',
  recordsKey: 'r',
  sealed: SEALED
});
const change = (chainId: string): KeptSuperAdminChange => ({
  accountId: 'c1',
  chainId,
  company: 'c1',
  salt: 's',
  change: { kind: 'super-admins', from: { committee: [], threshold: 1 }, committee: [], threshold: 1, contracts: [] },
  raisedBy: { key: { tag: 't', value: 'v' }, signature: 's' },
  joined: []
});
/** A directory filing; the store keeps its change as it is given. */
const filingAt = (version: number): DirectoryFiling => ({
  company: 'c1',
  version,
  change: { kind: 'retire', seat: 's', threshold: 1 }
});
const user: User = { id: 'usr_a', email: null, name: 'a', keyBundle: null, walletKey: 'wk', createdAt: 'x' };
const invite = (token: string, extra: Partial<Invite> = {}): Invite => ({
  token: inviteKeyOf(token),
  accountId: 'c1',
  kind: 'employee',
  createdAt: '2026-11-03T00:00:00.000Z',
  subjectId: 'emp_1',
  ...extra
});

describe('invitations', () => {
  it('KEEPS, FINDS AND HANDS OVER AN INVITATION, AN OVERWRITE KEEPING THE HANDOVER HELD', async () => {
    // RED WHEN: an invitation read by its id or its person differs from what was written, or an overwrite drops its handover.
    const { store, at } = await withAccounts('c1');
    const first = invite('tok-1');
    const later = invite('tok-2', { createdAt: '2026-11-04T00:00:00.000Z', acceptanceHash: 'ah' });
    for (const i of [first, later]) {
      await at.write((ops) => ops.putInvite(i, 0));
    }
    const handover = { ephemeral: 'e1', ...SEALED };
    const hand = (key: string, h: Invite['handover'], builtOn: number) =>
      at.write((ops) => ops.setHandover(key, h, builtOn));
    expect(await hand(later.token, handover, 1)).toEqual(true);
    expect(await hand(inviteKeyOf('none'), handover, 1)).toBe(false);
    const older = { ...handover, ephemeral: 'e0' };
    expect(await hand(first.token, older, 1)).toEqual(true);
    const invited = async (token: Invite['token']) => (await store.openInvitation(token))?.invite ?? null;
    const read = (await invited(later.token))!;
    await at.write((ops) => ops.putInvite({ ...later, name: 'n', handover: null }, versionOf(read)));
    const kept = { ...later, name: 'n', handover };
    expect(await invited(later.token)).toEqual(kept);
    expect(await invited(first.token)).toBeNull();
    const listed = [{ ...first, handover: older }, kept];
    expect(await at.read((reads) => reads.listInvites())).toEqual(listed);
    expect(await at.read((reads) => reads.handoversFor(['emp_1'], 'employee'))).toEqual([handover]);
    await expect(at.write((ops) => ops.putInvite({ ...later, name: 'm' }, versionOf(read)))).rejects.toBeInstanceOf(
      VersionMoved
    );
  });

  it("READS A PERSON'S HANDOVER ONLY FROM THEIR OWN COMPANY'S INVITATIONS", async () => {
    // RED WHEN: another company's newer invitation naming this company's person answers this company's handover read.
    const { at, at2 } = await withAccounts('c1', 'c2');
    const ours = invite('tok-b');
    const theirs = { ...invite('tok-a'), accountId: 'c2', createdAt: '2026-11-05T00:00:00.000Z' };
    await at.write((ops) => ops.putInvite(ours, 0));
    await at2.write((ops) => ops.putInvite(theirs, 0));
    const shadow = { ephemeral: 'ea', ...SEALED };
    await at2.write((ops) => ops.setHandover(theirs.token, shadow, 1));
    expect(await at.read((reads) => reads.handoversFor(['emp_1', 'emp_2'], 'employee'))).toEqual([null, null]);
    const handed = { ephemeral: 'eb', ...SEALED };
    await at.write((ops) => ops.setHandover(ours.token, handed, 1));
    expect(await at.read((reads) => reads.handoversFor(['emp_2', 'emp_1', 'emp_1'], 'employee'))).toEqual([
      null,
      handed,
      handed
    ]);
    expect(await at2.read((reads) => reads.handoversFor(['emp_1'], 'employee'))).toEqual([shadow]);
  });

  it('SETS A HANDOVER ONLY INSIDE A COMPANY TRANSACTION, ON THE VERSION READ', async () => {
    // RED WHEN: a handover is set outside a company transaction, or on an invitation that moved since it was read.
    const { store, at } = await withAccounts('c1');
    await at.write((ops) => ops.putInvite(invite('tok-1'), 0));
    const handover = { ephemeral: 'e1', ...SEALED };
    expect('setHandover' in store).toBe(false);
    expect(await at.write((ops) => ops.setHandover(inviteKeyOf('tok-1'), handover, 1))).toBe(true);
    await expect(at.write((ops) => ops.setHandover(inviteKeyOf('tok-1'), null, 1))).rejects.toBeInstanceOf(
      VersionMoved
    );
    expect(
      (await at.read((reads) => reads.listInvites())).find((i) => i.token === inviteKeyOf('tok-1'))?.handover
    ).toEqual(handover);
  });
});

describe('vaults, the deploy, the opening and the vault keys', () => {
  it('ANSWERS EACH READ, AND EACH ONCE-ONLY WRITE ONCE', async () => {
    // RED WHEN: a vault, deploy, opening, key index or offer read differs from what was written, or a once-only write is kept twice.
    const { at, at2 } = await withAccounts('c1', 'c2');
    const vault: CompanyVault = {
      accountId: 'c1',
      vault: 'ab'.repeat(32),
      deployedAt: '2026-11-05',
      deployRef: 'r',
      intended: { committee: [], threshold: 1 }
    };
    await at.write((ops) => ops.putCompanyVault(vault, 0));
    expect(await at.read((reads) => reads.getCompanyVault('AB'.repeat(32)))).toEqual(vault);
    expect(await at.read((reads) => reads.listCompanyVaults())).toEqual([vault]);
    await expect(at2.write((ops) => ops.putCompanyVault({ ...vault, accountId: 'c2' }, 0))).rejects.toThrow(
      /another company's/
    );
    const deploy: AccountDeploy = {
      accountId: 'c1',
      address: 'cd'.repeat(32),
      foundingKey: { tag: 't', value: 'v' },
      deploy: 'ZA==',
      inserts: ['ZB=='],
      recordedAt: 'x'
    };
    for (const [d, kept] of [
      [deploy, true],
      [deploy, false],
      [{ ...deploy, accountId: 'c2' }, false]
    ] as const)
      expect(await (d.accountId === 'c2' ? at2 : at).write((ops) => ops.recordAccountDeploy(d))).toEqual(kept);
    const held = async () => versionOf((await at.read((reads) => reads.getAccountDeploy()))!);
    const first = await held();
    expect(await at.write((ops) => ops.keepOnlyAccountDeployDigests(first))).toEqual(true);
    expect(await at2.write((ops) => ops.keepOnlyAccountDeployDigests(0))).toEqual(false);
    for (const [d, kept] of [
      [{ ...deploy, recordedAt: 'y' }, true],
      [{ ...deploy, foundingKey: { tag: 't', value: 'w' } }, false]
    ] as const) {
      const read = await held();
      expect(await at.write((ops) => ops.replaceAccountDeploy(d, read))).toEqual(kept);
    }
    // RED WHEN: a deploy is replaced or trimmed over a write made since the version its caller read.
    await expect(
      at.write((ops) => ops.replaceAccountDeploy({ ...deploy, recordedAt: 'z' }, first))
    ).rejects.toBeInstanceOf(VersionMoved);
    await expect(at.write((ops) => ops.keepOnlyAccountDeployDigests(first))).rejects.toBeInstanceOf(VersionMoved);
    const replaced = { ...deploy, recordedAt: 'y' };
    expect(await at.read((reads) => reads.getAccountDeploy())).toEqual(replaced);
    const opening = {
      accountId: 'c1',
      foundingKey: { tag: 't', value: 'v' },
      foundingLeaf: 'l',
      companyLabel: 'acme',
      payKeyCommitment: 'p'
    };
    for (const kept of [true, false]) expect(await at.write((ops) => ops.recordAccountOpening(opening))).toEqual(kept);
    expect(await at.read((reads) => reads.getAccountOpening())).toEqual(opening);
    const index = { accountId: 'c1', signerCount: 1, readers: [], filers: [] };
    await at.write((ops) => ops.putVaultKeyIndex(index, 0));
    expect(await at.read((reads) => reads.getVaultKeyIndex())).toEqual(index);
    for (const [o, builtOn] of [
      [offer('AA', 'p1'), 0],
      [offer('bb', 'p2'), 0],
      [offer('aa', 'p1'), 1]
    ] as const) {
      await at.write((ops) => ops.putVaultKeysOffer(o, builtOn));
    }
    const offered = [offer('aa', 'p1'), offer('bb', 'p2')];
    expect(await at.read((reads) => reads.vaultKeysOffersOf())).toEqual(offered);
    await at.write((ops) => ops.dropVaultKeysOffers([{ ...offer('AA', 'p1'), builtOn: 2 }]));
    expect(await at.read((reads) => reads.vaultKeysOffersOf())).toEqual([offer('bb', 'p2')]);
  });

  it('KEEPS AND DROPS AN OFFER ONLY ON THE VERSION READ', async () => {
    // RED WHEN: an offer is replaced or dropped after it moved since it was read.
    const { at } = await withAccounts('c1');
    const o = offer('aa', 'p1');
    expect(await at.write((ops) => ops.putVaultKeysOffer(o, 0))).toBe(1);
    expect(await at.write((ops) => ops.putVaultKeysOffer({ ...o, signingKey: 's2' }, 1))).toBe(2);
    await expect(at.write((ops) => ops.putVaultKeysOffer({ ...o, signingKey: 's3' }, 1))).rejects.toBeInstanceOf(
      VersionMoved
    );
    await expect(at.write((ops) => ops.dropVaultKeysOffers([{ ...o, builtOn: 1 }]))).rejects.toBeInstanceOf(
      VersionMoved
    );
    await at.write((ops) => ops.dropVaultKeysOffers([{ ...o, builtOn: 2 }]));
    await at.write((ops) => ops.dropVaultKeysOffers([{ ...o, builtOn: 2 }]));
    expect(await at.read((reads) => reads.vaultKeysOffersOf())).toEqual([]);
  });
});

describe('the directory, the manifest and the tree', () => {
  it('FILES AND READS THEM, EACH FILING ONCE', async () => {
    // RED WHEN: a directory filing, a manifest read or a tree header filed or read answers otherwise than written here.
    const { at } = await withAccounts('c1');
    const filing = filingAt;
    for (const [f, kept] of [
      [filing(1), true],
      [filing(1), false],
      [filing(3), false],
      [filing(2), true]
    ] as const)
      expect(await at.write((ops) => ops.fileDirectory(f))).toEqual(kept);
    const filed = [filing(1), filing(2)];
    expect(await at.read((reads) => reads.directoryFilingsOf())).toEqual(filed);
    const founder = newSigningKeypair();
    const person: SealedCompanyRecord = {
      company: 'c1',
      kind: 'person',
      id: 'emp_1',
      version: 1,
      keyEpoch: 0,
      sealed: SEALED,
      wrapped: []
    };
    const first = firstBatchOf('c1', { seat: 'ab'.repeat(32), signingSecret: founder.secret, records: [person] });
    expect(await at.write((ops) => ops.fileTreeHeader(first.header, first.entries))).toBeNull();
    expect(await at.read((reads) => reads.entriesPendingAt(EMPTY_ROOT))).toEqual(first.entries);
    for (let i = 0; i < 2; i += 1)
      expect(await at.write((ops) => ops.fileTreeHeader(first.header, first.entries))).toEqual(null);
    expect(await at.write((ops) => ops.enterInManifest(first.entries.slice(0, 1)))).toEqual(null);
    expect(await at.read((reads) => reads.entriesPendingAt(EMPTY_ROOT))).toEqual(first.entries);
    const page = { headers: [first.header], entries: first.entries, leaves: [] };
    expect(await at.read((reads) => reads.headersPage(-1, 64))).toEqual(page);
    expect(await at.read((reads) => reads.entriesPendingAt(first.header.root))).toEqual([]);
    expect(await at.read((reads) => reads.entriesPendingAt('ee'.repeat(32)))).toBeNull();
    expect(await at.read((reads) => reads.directoryPassedOver())).toEqual(new Set());
    const e = first.entries[0]!;
    expect(await at.read((reads) => reads.newestEnteredOf([recordKeyOf(e)]))).toEqual([1]);
  });

  it('FILES A LATER HEADER ON THE OLDER LEAVES IT NAMES, AND ANSWERS WHAT EACH ROOT LEAVES OPEN', async () => {
    // RED WHEN: a later header is judged without the leaves it replaces, or a root's open entries differ from those written here.
    const { at } = await withAccounts('c1');
    const founder = newSigningKeypair();
    const seat = 'ab'.repeat(32);
    const person = (version: number, body = `2${version}`): SealedCompanyRecord => ({
      company: 'c1',
      kind: 'person',
      id: 'emp_1',
      version,
      keyEpoch: 0,
      sealed: { ...SEALED, body },
      wrapped: []
    });
    const first = firstBatchOf('c1', { seat, signingSecret: founder.secret, records: [person(1)] });
    const kept = new TreeKept([first.header]);
    const batches: (readonly [TreeHeader, readonly ManifestEntry[]])[] = [[first.header, first.entries]];
    for (const [version, body, late] of [
      [2, '22', 0],
      [3, '23', 0],
      [2, '22', 1]
    ] as const) {
      const [before] = batches[version - 2]!;
      const entry = signManifestEntry('c1', companyRecordEntry(person(version, body)), founder.secret);
      const given = proofsOf(kept, { root: before.root, records: [entry], kinds: [] })!;
      const made = nextTreeHeader(
        {
          company: 'c1',
          before: checkedAfter(before, version === 2 ? first.head : 'cd'.repeat(32)),
          entries: [entry],
          current: new Map([[treeKeyOf(entry), given.records[0]!]]),
          proof: given.proof,
          priorChain: (h) => kept.leaf(h),
          held: holdersOf({ approvals: 1, seats: [seat] }),
          at: new Date(Date.UTC(2026, 9, version, 0, 0, late * 10)).toISOString(),
          tag: tagInATest(founder.secret)
        },
        founder.secret
      )!.header;
      kept.keep(made);
      batches.push([made, [entry]]);
    }
    for (const [h, es] of batches) {
      expect(await at.write((ops) => ops.fileTreeHeader(h, es))).toEqual(null);
      expect(await at.write((ops) => ops.fileTreeHeader(h, es))).toBeNull();
    }
    const [next, [second]] = batches[1]!;
    expect(await at.write((ops) => ops.fileTreeHeader(next, [second!]))).toBeNull();
    const entered = batches.slice(1, 3).map(([, [x]]) => x!);
    const open = [entered, entered.slice(1), [], entered.slice(1)];
    for (const [index, [{ root }, es]] of batches.entries()) {
      expect(await at.read((reads) => reads.entriesPendingAt(root))).toEqual(open[index]);
      const ask = { root, records: es, kinds: [{ store: 'company' as const, kind: 'person' }] };
      // RED WHEN: a proof read from the nodes kept differs from one built again from every header.
      expect(proofsOf(await at.read((reads) => reads.treeForProofs(ask)), ask)).toEqual(proofsOf(kept, ask));
    }
    expect(await at.read((reads) => reads.directoryPassedOver())).toEqual(new Set());
    const all = {
      headers: [0, 1, 3, 2].map((i) => batches[i]![0]),
      entries: [...first.entries, ...entered],
      leaves: [first.header.changes[0]!.leaf]
    };
    expect(await at.read((reads) => reads.headersPage(-1, 64))).toEqual(all);
  });

  it('NAMES THE DIRECTORY VERSIONS THE TREE PASSED OVER BELOW ITS NEWEST ANCHORED ONE', async () => {
    // RED WHEN: a passed-over directory version is missed, or the newest anchored one is named.
    const { owner, at } = await withAccounts('c1');
    for (const version of [1, 3, 5])
      await owner`
        INSERT INTO tree_changes (company, seq, tree_key, store, version, position)
        VALUES ('c1', ${version}, 'k', 'directory', ${version}, 1)`;
    expect(await at.read((reads) => reads.directoryPassedOver())).toEqual(new Set([2, 4]));
  });

  it('FILES AND READS THE TREE BY INDEXED QUESTIONS, NEVER BY THE WHOLE LOG', async () => {
    // RED WHEN: a filing, or a page, proof or pending read of the tree, reads every header, node, leaf or entry of the company.
    const { url } = await freshDatabase();
    const asked: string[] = [];
    const sql = postgres(url, { max: 2, onnotice: () => undefined, debug: (_c, q) => asked.push(q) });
    try {
      const store = await PostgresStore.open(sql);
      const at = store.at(await aCompanyMade(store, account('c1')));
      const filing = filingAt(1);
      expect(await at.write((ops) => ops.fileDirectory(filing))).toBe(true);
      const founder = newSigningKeypair();
      const person: SealedCompanyRecord = {
        company: 'c1',
        kind: 'person',
        id: 'emp_1',
        version: 1,
        keyEpoch: 0,
        sealed: SEALED,
        wrapped: []
      };
      const first = firstBatchOf('c1', { seat: 'ab'.repeat(32), signingSecret: founder.secret, records: [person] });
      expect(await at.write((ops) => ops.fileTreeHeader(first.header, first.entries))).toBeNull();
      expect(await at.read((reads) => reads.entriesPendingAt(first.header.root))).toEqual([]);
      expect((await at.read((reads) => reads.headersPage(-1, 64))).headers).toEqual([first.header]);
      const ask = {
        root: first.header.root,
        records: first.entries,
        kinds: [{ store: 'company' as const, kind: 'person' }]
      };
      expect(proofsOf(await at.read((reads) => reads.treeForProofs(ask)), ask)?.records).toHaveLength(1);
      expect(await at.read((reads) => reads.directoryPassedOver())).toEqual(new Set());
      const whole = asked
        .map((q) => q.replace(/\s+/g, ' ').trim())
        .filter(
          (q) =>
            /count\(\*\)|max\(/i.test(q) ||
            (!/ LIMIT 1$/.test(q) &&
              /FROM (tree_headers|tree_nodes|tree_leaves|manifest_entries|directories) WHERE company = \$\d+( ORDER BY [^$]*)?$/i.test(
                q
              ))
        );
      expect(whole).toEqual([]);
    } finally {
      await sql.end();
    }
  });

  it('FILES A HEADER IN THE SAME STATEMENTS WHETHER IT NAMES ONE RECORD OR FIFTY', async () => {
    // RED WHEN: a filing writes its entries, changes, leaves or nodes a statement per row.
    const { url } = await freshDatabase();
    let said = 0;
    const sql = postgres(url, { max: 1, onnotice: () => undefined, debug: () => (said += 1) });
    try {
      const store = await PostgresStore.open(sql);
      const statementsOf = async (company: string, people: number): Promise<number> => {
        const at = store.at(await aCompanyMade(store, account(company)));
        expect(await at.write((ops) => ops.fileDirectory({ ...filingAt(1), company }))).toBe(true);
        const records = Array.from({ length: people }, (_, i): SealedCompanyRecord => ({
          company,
          kind: 'person',
          id: `emp_${i}`,
          version: 1,
          keyEpoch: 0,
          sealed: SEALED,
          wrapped: []
        }));
        const first = firstBatchOf(company, {
          seat: 'ab'.repeat(32),
          signingSecret: newSigningKeypair().secret,
          records
        });
        said = 0;
        expect(await at.write((ops) => ops.fileTreeHeader(first.header, first.entries))).toBeNull();
        return said;
      };
      const one = await statementsOf('c1', 1);
      expect(await statementsOf('c2', 50)).toBe(one);
      expect(one).toBe(17);
    } finally {
      await sql.end();
    }
  });
});

describe('committee signatures, super admin changes, users and rosters', () => {
  it('KEEPS AND READS THEM, EACH OVERWRITE NAMING WHAT IT READ', async () => {
    // RED WHEN: one of these reads differs from what was written, or a write on what moved is kept.
    const { sql, owner, store, scope, at } = await withAccounts('c1');
    const sigs: CollectedCommitteeSignatures = {
      accountId: 'c1',
      address: 'AB'.repeat(32),
      counter: '1',
      proposed: [],
      sentAt: null
    };
    await at.write((ops) => ops.putCommitteeSignatures(sigs, 0));
    expect(await at.read((reads) => reads.getCommitteeSignatures('ab'.repeat(32)))).toEqual(sigs);
    expect(await at.read((reads) => reads.listCommitteeSignatures())).toEqual([sigs]);
    await at.write((ops) => ops.setSuperAdminChanges([change('x1'), change('x2')], new Map()));
    const read = new Map(
      (await at.read((reads) => reads.listSuperAdminChanges())).map((c) => [c.chainId, versionOf(c)])
    );
    await at.write((ops) => ops.setSuperAdminChanges([change('x2'), change('x3')], read));
    const changes = [change('x2'), change('x3')];
    expect(await at.read((reads) => reads.listSuperAdminChanges())).toEqual(changes);
    await at.write((ops) => ops.setSuperAdminChanges([change('x2'), change('x3')], read));
    await expect(at.write((ops) => ops.setSuperAdminChanges([change('x4')], read))).rejects.toBeInstanceOf(
      VersionMoved
    );
    const person = await store.makePerson(user);
    expect(await store.userOf(person)).toEqual(user);
    expect((await store.personOfWalletKey(' wk '))?.user).toEqual(user);
    const gone = await store.makePerson({ ...user, id: 'usr_none', walletKey: 'wk-none' });
    await owner`DELETE FROM users WHERE id = 'usr_none'`;
    expect(await store.userOf(gone)).toBeNull();
    const roster: SealedCompanyRecord = {
      company: 'c1',
      kind: 'roster',
      id: 'signers',
      version: 1,
      keyEpoch: 0,
      sealed: SEALED,
      wrapped: []
    };
    await (await PostgresCompanyRecords.open(sql)).under(scope).put(roster);
    expect(await at.read((reads) => reads.newestRoster())).toEqual(roster);
    expect(await at.read((reads) => reads.rosterVersions())).toEqual([roster]);
  });

  it('A ROSTER FILED AS A RECORD TAKES THE ROSTER THE ACCOUNT WAS FOUNDED WITH OFF IT, BY EITHER DOOR', async () => {
    // RED WHEN: filing a roster leaves the account's own sealed roster readable beside the record.
    const { sql } = await freshDatabase();
    const store = await PostgresStore.open(sql);
    const accounts = new AccountService(store, new SimulatedLedger(SimulatedCommitments), SimulatedCommitments);
    const founded = async () => {
      const made = await accounts.create('Acme', [{ name: 'Ada', role: 'admin' }], 1, undefined, drawCompanyLabel());
      const at = store.at(made.scope);
      expect((await at.read((reads) => reads.getAccount()))?.sealedRoster).toBeDefined();
      return { id: made.account.id, scope: made.scope, at };
    };
    const rosterOf = (company: string): SealedCompanyRecord => ({
      company,
      kind: 'roster',
      id: ROSTER_ID,
      version: 1,
      keyEpoch: 0,
      sealed: SEALED,
      wrapped: []
    });
    const bySeats = await founded();
    await bySeats.at.write((ops) => ops.putCompanyRecord(rosterOf(bySeats.id)));
    expect((await bySeats.at.read((reads) => reads.getAccount()))?.sealedRoster).toBeUndefined();
    const byRecords = await founded();
    await (await PostgresCompanyRecords.open(sql)).under(byRecords.scope).put(rosterOf(byRecords.id));
    expect((await byRecords.at.read((reads) => reads.getAccount()))?.sealedRoster).toBeUndefined();
    expect(await byRecords.at.read((reads) => reads.newestRoster())).toEqual(rosterOf(byRecords.id));
  });

  it("NEVER STARTS A SUPER ADMIN CHANGE'S VERSION AGAIN", async () => {
    // RED WHEN: a change removed and added again passes a write built on the version read before it went.
    const { at } = await withAccounts('c1');
    await at.write((ops) => ops.setSuperAdminChanges([change('x1')], new Map()));
    const before = new Map([['x1', 1]]);
    await at.write((ops) => ops.setSuperAdminChanges([], before));
    await at.write((ops) => ops.setSuperAdminChanges([change('x1')], new Map()));
    await expect(
      at.write((ops) => ops.setSuperAdminChanges([change('x1'), change('x9')], before))
    ).rejects.toBeInstanceOf(VersionMoved);
    expect((await at.read((reads) => reads.listSuperAdminChanges())).map((c) => versionOf(c))).toEqual([3]);
  });

  it('REFUSES THE SECOND OF TWO KEY BUNDLE WRITES MADE ON ONE READ', async () => {
    // RED WHEN: two writes of a person's row built on one read are both kept, and the first is erased.
    const { store } = await withNoAccount();
    const person = await store.makePerson(user);
    const a = (await store.userOf(person))!;
    const b = (await store.userOf(person))!;
    expect(await store.putUserOf(person, { ...a, name: 'one' }, versionOf(a))).toBe(2);
    await expect(store.putUserOf(person, { ...b, name: 'two' }, versionOf(b))).rejects.toBeInstanceOf(VersionMoved);
    expect((await store.userOf(person))?.name).toBe('one');
  });

  it('REFUSES A SECOND PERSON CARRYING A WALLET KEY ANOTHER PERSON HOLDS', async () => {
    // RED WHEN: one wallet key is kept on two people, so a sign-in finds one and a saved bundle sits on the other.
    const { sql, owner, store } = await withNoAccount();
    await store.makePerson(user);
    await expect(store.makePerson({ ...user, id: 'usr_b' })).rejects.toBeInstanceOf(RowTaken);
    expect(await owner`SELECT id FROM users WHERE id = 'usr_b'`).toEqual([]);
    expect((await store.personOfWalletKey('wk'))?.user.id).toBe('usr_a');
    await store.makePerson({ ...user, id: 'usr_0', walletKey: 'wk0' });
    expect(await userIdsKept(sql)).toEqual(['usr_0', 'usr_a']);
  });

  it('A REFUSED CREATE LEAVES NO COMPANY BEHIND', async () => {
    // RED WHEN: the head row is made apart from the account, so a refused create leaves a company with no account.
    const { owner, store } = await withNoAccount();
    const label = readCompanyLabel(`co_${'c1'.repeat(32)}`);
    await aCompanyMade(store, { ...account('c1'), companyLabel: label });
    await expect(aCompanyMade(store, { ...account('c2'), companyLabel: label })).rejects.toThrow(/another company's/);
    expect(await owner`SELECT company FROM companies ORDER BY company`).toEqual([{ company: 'c1' }]);
  });

  it('REFUSES A KEPT BODY THAT IS NOT IN THE SHAPE THE SERVICE WRITES', async () => {
    // RED WHEN: a malformed row is handed to the service as a well-typed one.
    const { owner, at } = await withAccounts('c1');
    await at.write((ops) => ops.putInvite(invite('tok-1'), 0));
    await owner`UPDATE invites SET body = '{"kind": 1}'::jsonb`;
    await expect(at.read((reads) => reads.listInvites())).rejects.toThrow(/not in the shape the service writes/);
    await owner`UPDATE company_keys SET body = '{"keyEpoch": "one"}'::jsonb`;
    await expect(at.read((reads) => reads.getAccount())).rejects.toThrow(/not in the shape the service writes/);
  });
});

describe('a command transaction', () => {
  it('OFFERS EVERY COMPANY OPERATION THE STORE OFFERS, EACH WRITE NOTING ITS WRITER', async () => {
    // RED WHEN: an operation of the store is missing from a command's transaction, or a write there leaves its writer unnoted.
    const { sql, at } = await withAccounts('c1');
    const outside = new Set([
      'constructor',
      'personOfWalletKey',
      'ownerOfAddress',
      'signedIn',
      'accountAwaited',
      'superAdminScopeOf',
      'openInvitation',
      'makeCompany',
      'makePerson',
      'at',
      'invitation',
      'userOf',
      'putUserOf',
      'runsUnderLabel',
      'accountUnderLabel',
      'companyOfLabel'
    ]);
    const offered = await at.write(async (ops) => Object.keys(ops));
    const missing = Object.getOwnPropertyNames(PostgresStore.prototype).filter(
      (n) => !outside.has(n) && !offered.includes(n)
    );
    expect(missing).toEqual([]);
    const run: SealedRun = {
      id: 'run_abcdefghijkl',
      accountId: 'c1',
      period: '2026-11',
      status: 'draft',
      payslips: [],
      keyEpoch: 0,
      sealed: SEALED,
      wiring: 'chain'
    };
    await at.write((ops) => ops.putRun(run, 0));
    expect(await writtenBy(sql)).toEqual(['chain']);
    await at.write(async (ops) => {
      const kept = (await ops.getAccount())!;
      await ops.writeProfile({ ...profileOf(kept), wiring: 'simulated' }, partVersionsOf(kept).profile);
    });
    expect(await writtenBy(sql)).toEqual(['chain', 'simulated']);
  });
});
