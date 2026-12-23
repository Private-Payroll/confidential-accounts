/** The account kept as six parts on the real database, read back whole. */
import type { PendingSigner, SealedAccount } from 'vaults-core/core/types.js';
import { companyLabelFrom } from 'vaults-core/testing/branded-ids.js';
import { describe, expect, it } from 'vitest';

import { freshDatabase } from '../../testing/fresh-store.js';
import { aCompanyMade, theCompaniesAPersonIsOn } from '../../testing/scopes-through-their-checks.js';
import { CompanyAlreadyKept, CompanyStore } from '../company-store.js';
import { partVersionsOf, PostgresStore, VersionMoved, versionOf } from '../postgres-store.js';
import { contractOf, contractsKept } from '../system-views.js';

const SEALED = { iv: '00', tag: '11', body: '22' };
const ACME = companyLabelFrom(`co_${'ac'.repeat(32)}`);
const RENAMED = companyLabelFrom(`co_${'ae'.repeat(32)}`);
const PENDING: PendingSigner = {
  id: 'ps1',
  userId: 'usr_p',
  createdAt: '2026-11-01T00:00:00.000Z',
  sealed: { ...SEALED, ephemeral: 'ee' }
};
const account = (id: string, extra: Partial<SealedAccount> & { readers?: object } = {}): SealedAccount => ({
  id,
  createdAt: '2026-11-01T00:00:00.000Z',
  keyEpoch: 0,
  signerCount: 2,
  memberUserIds: ['usr_a'],
  pendingSigners: [],
  wrappedKeys: [{ ...SEALED, signerId: 'usr_a', ephemeral: 'ee' }],
  inboxPublicKey: 'aa',
  sealedPolicy: SEALED,
  companyLabel: null,
  ...extra
});

const aStoreHere = async () => {
  const { sql, owner } = await freshDatabase();
  return { sql, owner, store: await PostgresStore.open(sql), companies: await CompanyStore.open(sql) };
};

describe('an account in six parts', () => {
  it('READS BACK EVERY ACCOUNT AS IT WAS WRITTEN, READERS AND DEPLOY INCLUDED', async () => {
    // RED WHEN: an account read from its parts differs from the account written.
    const { sql, owner, store, companies } = await aStoreHere();
    const all = [
      account('c1'),
      account('c2', {
        contractAddress: 'ab'.repeat(32),
        addressSource: 'chain' as const,
        companyLabel: ACME,
        readers: { sequence: 2, userIds: ['usr_b'] }
      }),
      account('c3', {
        pendingSigners: [PENDING],
        sealedRoster: SEALED
      })
    ];
    const scopes = new Map<string, Awaited<ReturnType<typeof aCompanyMade>>>();
    for (const a of all) scopes.set(a.id, await aCompanyMade(store, a));
    for (const a of all) expect(await store.at(scopes.get(a.id)!).read((reads) => reads.getAccount())).toEqual(a);
    const { scope: nobody } = await store.makeCompany('nobody', async () => undefined);
    await owner`DELETE FROM companies WHERE company = 'nobody'`;
    expect(await store.at(nobody).read((reads) => reads.getAccount())).toBeNull();
    expect((await contractsKept(sql)).map((c) => c.company)).toEqual(all.map((a) => a.id));
    expect(await theCompaniesAPersonIsOn(sql, 'usr_p', ['member', 'pending'])).toEqual(['c3']);
    expect(await theCompaniesAPersonIsOn(sql, 'usr_a', ['member', 'pending'])).toEqual(['c1', 'c2', 'c3']);
    expect(await companies.companyOfLabel(ACME)).toBe('c2');
    expect(await companies.companyOfLabel(ACME.toUpperCase())).toBe('c2');
  });

  it("READS EACH COMPANY'S RECORDED CONTRACT THROUGH THE VIEW, WITH THE TWO FACTS THAT VOUCH FOR IT, NULL WHERE NONE", async () => {
    // RED WHEN: a contract is read without its source and the ledger that vouch for it, or a missing one is invented.
    const { sql, store } = await aStoreHere();
    await aCompanyMade(store, account('c1'));
    const address = 'ab'.repeat(32);
    await aCompanyMade(store, account('c2', { contractAddress: address, addressSource: 'chain', wiring: 'chain' }));
    expect(await contractOf(sql, 'c1')).toStrictEqual({ address: null, source: null, wiring: null });
    expect(await contractOf(sql, 'c2')).toStrictEqual({ address, source: 'chain', wiring: 'chain' });
    expect(await contractOf(sql, 'nobody')).toBeNull();
  });

  it('WRITES ONE PART ON THE VERSION READ, LEAVES THE OTHERS AS THEY WERE, AND REFUSES A STALE PART', async () => {
    // RED WHEN: a part's write moves another part, or a write on a part's old version is kept.
    const { store } = await aStoreHere();
    const at = store.at(await aCompanyMade(store, account('c1')));
    const read = (await at.read((reads) => reads.getAccount()))!;
    expect(partVersionsOf(read)).toEqual({ members: 1, pendingSigners: 1, readers: 1, deploy: 1, keys: 1, profile: 1 });
    expect(await at.write((ops) => ops.writeMembers(['usr_a', 'usr_b'], partVersionsOf(read).members))).toBe(2);
    await at.write((ops) =>
      ops.writeKeys({ wrappedKeys: [], inboxPublicKey: 'bb', keyEpoch: 1 }, partVersionsOf(read).keys)
    );
    await expect(
      at.write((ops) =>
        ops.writeKeys({ wrappedKeys: [], inboxPublicKey: 'cc', keyEpoch: 2 }, partVersionsOf(read).keys)
      )
    ).rejects.toBeInstanceOf(VersionMoved);
    await at.write((ops) => ops.writeMembers(['usr_a', 'usr_b'], 2));
    const now = (await at.read((reads) => reads.getAccount()))!;
    expect(partVersionsOf(now)).toEqual({ members: 3, pendingSigners: 1, readers: 1, deploy: 1, keys: 2, profile: 1 });
    expect(now).toEqual({
      ...account('c1'),
      memberUserIds: ['usr_a', 'usr_b'],
      wrappedKeys: [],
      inboxPublicKey: 'bb',
      keyEpoch: 1
    });
    expect(() => versionOf(now)).toThrow(/not read from the store/);
  });

  it('WRITES THE DEPLOY, THE PENDING SIGNERS AND THE READERS EACH ON ITS OWN VERSION', async () => {
    // RED WHEN: one of these part writers writes another part, or keeps a write on its part's old version.
    const { store } = await aStoreHere();
    const at = store.at(await aCompanyMade(store, account('c1')));
    const pending = [PENDING];
    const readers = { sequence: 1, userIds: ['usr_b'] };
    const deploy = { contractAddress: 'cd'.repeat(32), addressSource: 'chain' as const };
    expect(await at.write((ops) => ops.writeDeploy(deploy, 1))).toBe(2);
    expect(await at.write((ops) => ops.writePendingSigners(pending, 1))).toBe(2);
    expect(await at.write((ops) => ops.writeReaders(readers, 1))).toBe(2);
    await expect(at.write((ops) => ops.writeReaders({ ...readers, sequence: 2 }, 1))).rejects.toBeInstanceOf(
      VersionMoved
    );
    const now = (await at.read((reads) => reads.getAccount()))!;
    expect(partVersionsOf(now)).toEqual({ members: 1, pendingSigners: 2, readers: 2, deploy: 2, keys: 1, profile: 1 });
    expect(now).toEqual({ ...account('c1'), ...deploy, pendingSigners: pending, readers });
  });

  it('WRITES A WHOLE ACCOUNT PART BY PART ON THE VERSIONS READ, ITS READERS IN THEIR OWN PART AND NEVER IN ITS PROFILE', async () => {
    const { store } = await aStoreHere();
    const at = store.at(await aCompanyMade(store, account('c1')));
    const readers = { sequence: 1, userIds: ['usr_b'] };
    expect(await at.write((ops) => ops.writeReaders(readers, 1))).toBe(2);
    const read = (await at.read((reads) => reads.getAccount()))!;
    await at.write((ops) => ops.writeEveryPart({ ...read, signerCount: 3 }, partVersionsOf(read)));
    const now = (await at.read((reads) => reads.getAccount()))!;
    // RED WHEN: a whole account is written into the wrong parts, so its readers land in its profile or are lost.
    expect(now).toEqual({ ...account('c1'), signerCount: 3, readers });
    expect(partVersionsOf(now)).toEqual({ members: 2, pendingSigners: 2, readers: 3, deploy: 2, keys: 2, profile: 2 });
    await at.write((ops) => ops.writeEveryPart({ ...account('c1'), signerCount: 3 }, partVersionsOf(now)));
    expect(await at.read((reads) => reads.getAccount())).toMatchObject({ readers });
    await expect(at.write((ops) => ops.writeEveryPart(now, partVersionsOf(read)))).rejects.toBeInstanceOf(VersionMoved);
  });

  it('REFUSES A SECOND FOUNDING OF A COMPANY BY NAME, AND KEEPS A LABEL TO ONE COMPANY', async () => {
    // RED WHEN: a second founding of a kept company is applied, or two companies hold one label.
    const { store, companies } = await aStoreHere();
    const at = store.at(await aCompanyMade(store, account('c1', { companyLabel: ACME })));
    await expect(aCompanyMade(store, account('c1', { companyLabel: ACME }))).rejects.toBeInstanceOf(CompanyAlreadyKept);
    await expect(aCompanyMade(store, account('c1', { signerCount: 3 }))).rejects.toBeInstanceOf(CompanyAlreadyKept);
    await expect(aCompanyMade(store, account('c2', { companyLabel: ACME }))).rejects.toThrow(/another company's/);
    const read = (await at.read((reads) => reads.getAccount()))!;
    const {
      memberUserIds: _m,
      pendingSigners: _p,
      wrappedKeys: _w,
      inboxPublicKey: _i,
      keyEpoch: _k,
      ...profile
    } = account('c1');
    await at.write((ops) => ops.writeProfile({ ...profile, companyLabel: RENAMED }, partVersionsOf(read).profile));
    expect(await at.read((reads) => reads.getAccount())).toEqual({ ...account('c1'), companyLabel: RENAMED });
    expect(await companies.companyOfLabel(ACME)).toBeNull();
    expect(await companies.companyOfLabel(RENAMED)).toBe('c1');
  });
});
