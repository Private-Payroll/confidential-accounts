/** The account kept as six parts on the real database, read back whole. */
import { describe, expect, it } from 'vitest';

import type { PendingSigner, SealedAccount } from '../../core/types.js';
import { companyLabelFrom } from '../../testing/branded-ids.js';
import { freshStore } from '../../testing/fresh-store.js';
import { partVersionsOf, VersionMoved, versionOf } from '../postgres-store.js';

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

describe('an account in six parts', () => {
  it('READS BACK EVERY ACCOUNT AS IT WAS WRITTEN, READERS AND DEPLOY INCLUDED', async () => {
    // RED WHEN: an account read from its parts differs from the account written.
    const store = await freshStore();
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
    for (const a of all) await store.createAccount(a);
    for (const a of all) expect(await store.getAccount(a.id)).toEqual(a);
    expect(await store.getAccount('nobody')).toBeNull();
    expect(await store.listAccounts()).toEqual(all);
    expect(await store.accountsForUser('usr_p')).toEqual([all[2]]);
    expect(await store.accountsForUser('usr_a')).toEqual(all);
    expect(await store.accountsCarrying(ACME)).toEqual(['c2']);
    expect(await store.accountsCarrying(ACME.toUpperCase())).toEqual(['c2']);
  });

  it('WRITES ONE PART ON THE VERSION READ, LEAVES THE OTHERS AS THEY WERE, AND REFUSES A STALE PART', async () => {
    // RED WHEN: a part's write moves another part, or a write on a part's old version is kept.
    const store = await freshStore();
    await store.createAccount(account('c1'));
    const read = (await store.getAccount('c1'))!;
    expect(partVersionsOf(read)).toEqual({ members: 1, pendingSigners: 1, readers: 1, deploy: 1, keys: 1, profile: 1 });
    expect(await store.writeMembers('c1', ['usr_a', 'usr_b'], partVersionsOf(read).members)).toBe(2);
    await store.writeKeys('c1', { wrappedKeys: [], inboxPublicKey: 'bb', keyEpoch: 1 }, partVersionsOf(read).keys);
    await expect(
      store.writeKeys('c1', { wrappedKeys: [], inboxPublicKey: 'cc', keyEpoch: 2 }, partVersionsOf(read).keys)
    ).rejects.toBeInstanceOf(VersionMoved);
    await store.writeMembers('c1', ['usr_a', 'usr_b'], 2);
    const now = (await store.getAccount('c1'))!;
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
    const store = await freshStore();
    await store.createAccount(account('c1'));
    const pending = [PENDING];
    const readers = { sequence: 1, userIds: ['usr_b'] };
    const deploy = { contractAddress: 'cd'.repeat(32), addressSource: 'chain' as const };
    expect(await store.writeDeploy('c1', deploy, 1)).toBe(2);
    expect(await store.writePendingSigners('c1', pending, 1)).toBe(2);
    expect(await store.writeReaders('c1', readers, 1)).toBe(2);
    await expect(store.writeReaders('c1', { ...readers, sequence: 2 }, 1)).rejects.toBeInstanceOf(VersionMoved);
    const now = (await store.getAccount('c1'))!;
    expect(partVersionsOf(now)).toEqual({ members: 1, pendingSigners: 2, readers: 2, deploy: 2, keys: 1, profile: 1 });
    expect(now).toEqual({ ...account('c1'), ...deploy, pendingSigners: pending, readers });
  });

  it('WRITES A WHOLE ACCOUNT PART BY PART ON THE VERSIONS READ, ITS READERS IN THEIR OWN PART AND NEVER IN ITS PROFILE', async () => {
    const store = await freshStore();
    await store.createAccount(account('c1'));
    const readers = { sequence: 1, userIds: ['usr_b'] };
    expect(await store.writeReaders('c1', readers, 1)).toBe(2);
    const read = (await store.getAccount('c1'))!;
    await store.inCompany('c1', (ops) => ops.writeEveryPart({ ...read, signerCount: 3 }, partVersionsOf(read)));
    const now = (await store.getAccount('c1'))!;
    // RED WHEN: a whole account is written into the wrong parts, so its readers land in its profile or are lost.
    expect(now).toEqual({ ...account('c1'), signerCount: 3, readers });
    expect(partVersionsOf(now)).toEqual({ members: 2, pendingSigners: 2, readers: 3, deploy: 2, keys: 2, profile: 2 });
    await store.inCompany('c1', (ops) => ops.writeEveryPart({ ...account('c1'), signerCount: 3 }, partVersionsOf(now)));
    expect(await store.getAccount('c1')).toMatchObject({ readers });
    await expect(store.inCompany('c1', (ops) => ops.writeEveryPart(now, partVersionsOf(read)))).rejects.toBeInstanceOf(
      VersionMoved
    );
  });

  it('ANSWERS A RETRIED FOUNDING AS THE FIRST, AND KEEPS A LABEL TO ONE COMPANY', async () => {
    // RED WHEN: a retried founding is refused or applied twice, or two companies hold one label.
    const store = await freshStore();
    await store.createAccount(account('c1', { companyLabel: ACME }));
    await store.createAccount(account('c1', { companyLabel: ACME }));
    await expect(store.createAccount(account('c1', { signerCount: 3 }))).rejects.toBeInstanceOf(VersionMoved);
    await expect(store.createAccount(account('c2', { companyLabel: ACME }))).rejects.toThrow(/another company's/);
    const read = (await store.getAccount('c1'))!;
    const {
      memberUserIds: _m,
      pendingSigners: _p,
      wrappedKeys: _w,
      inboxPublicKey: _i,
      keyEpoch: _k,
      ...profile
    } = account('c1');
    await store.writeProfile('c1', { ...profile, companyLabel: RENAMED }, partVersionsOf(read).profile);
    expect(await store.getAccount('c1')).toEqual({ ...account('c1'), companyLabel: RENAMED });
    expect(await store.accountsCarrying(ACME)).toEqual([]);
    expect(await store.accountsCarrying(RENAMED)).toEqual(['c1']);
  });
});
