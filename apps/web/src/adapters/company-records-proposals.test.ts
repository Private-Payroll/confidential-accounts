// @vitest-environment jsdom
import { canonical, type Hex, newSigningKeypair, seal, signingPublicKeyOf } from 'vaults-core/core/crypto.js';
import { newProposalId, signProposalFiling } from 'vaults-core/core/proposal-filing.js';
import { inboxPublicKey, sealRecord, sealToInbox } from 'vaults-core/core/sealed-records.js';
import { newOneOffId } from 'vaults-core/midnight/one-off-record.js';
import { signCompanyFiling, toCompanyWire } from 'vaults-core/midnight/sealed-record-wire.js';
import { publicAmount } from 'vaults-ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { VendorRow } from './company-records.js';
import {
  bya,
  chain,
  chainSeats,
  everything,
  formatTokenAmount,
  heldAsRecord,
  info,
  kr,
  load,
  NIGHT,
  NIGHT_PUBLICLY,
  oneOffs,
  PRIVATE_ADDRESS,
  PUBLIC_ADDRESS,
  putTheStandInsBack,
  REAL_ADDRESSES,
  ROUTE,
  rowsServed,
  sealedProposal,
  sealedRun,
  SEAT,
  VK
} from './company-records.test-support.js';
import { PAID_STATE, type ProposalRow } from './company-rows.js';
import { aViewOf } from './page-view.test-support.js';

beforeEach(putTheStandInsBack);
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('proposals, vaults and invitations', () => {
  /* RED WHEN: a proposal's standing, count or bar is the service's rather than the chain's, a run's payment is not tied to its run, token and form, or an unsigned filing is put on the signer its body names. */
  it('reads each proposal from its opened record, where the chain holds it', async () => {
    const { readCompany } = await load();
    const c = await readCompany('u1', aViewOf('c1'));
    if (c.of !== 'open' || c.proposals.of !== 'read') throw new Error('not read');
    expect(c.proposals.value.map((p) => [p.id, p.kind, p.status, p.raisedBy, p.approvals, p.needed, p.pays])).toEqual([
      /* RED WHEN a payroll round is not tied to the token and the form its leg pays, or names its token to a screen by anything but its symbol. */
      [
        'p1',
        'payroll',
        'open',
        null,
        1,
        2,
        { run: 'run_0000000000r1', period: '2026-10', asset: NIGHT.code, symbol: 'NIGHT', paid: 'publicly' }
      ],
      ['p2', 'add-signer', 'open', null, 1, 2, null]
    ]);
    /* RED WHEN: the chain is read at any account or indexer but the company's own and the one the person's wallet names, or with a seat's secret. */
    expect(chain.asked).toEqual([{ account: 'c0'.repeat(32), indexer: kr.indexer, chainIds: ['cc'] }]);
  });

  /* The company with its founding signer alone at one approval, and the three proposals that set it up, filed signed by that signer's seat; each is withdrawn by the service's word. */
  it("READS THE 21 OCT COMPANY'S THREE PROPOSALS AS THE CHAIN HOLDS THEM, 1 OF 1, RAISED BY ITS FOUNDER, EACH SAID FOR WHAT IT DOES", async () => {
    const { readCompany } = await load();
    const founder = newSigningKeypair().secret;
    const was = kr.account;
    kr.account = {
      id: 'c1',
      name: 'Northwind',
      signers: [{ id: 'sgn_founder01', name: 'Priya', signingPublicKey: signingPublicKeyOf(founder).toUpperCase() }]
    };
    const filed = (n: number, kind: string) => ({
      ...signProposalFiling(
        'c1',
        {
          id: newProposalId(),
          digest: `${n}d`.repeat(32) as Hex,
          chainId: `${n}c`.repeat(32) as Hex,
          keyEpoch: 1,
          createdAt: '2026-10-21T09:00:00.000Z',
          sealed: sealRecord('proposals', 'c1', { kind, summary: '', proposedBy: 'sgn_notonroster', approvals: [] }, VK)
        },
        founder
      ),
      accountId: 'c1',
      status: 'cancelled',
      approvalCount: 0
    });
    const [payKey, adopt, secret] = [filed(1, 'pay-key'), filed(2, 'adopt-vault'), filed(3, 'vault-secret')];
    kr.answers[ROUTE('/proposals')] = [payKey, adopt, secret];
    kr.named = { proposal: [payKey.id, adopt.id, secret.id] };
    const at = Date.parse('2026-10-21T09:00:30.000Z');
    chain.rounds = {
      [payKey.chainId]: { held: 'closed', approvals: 1, needed: 1, raisedAt: at, closedBy: ['rotateCompanyKeys'] },
      [adopt.chainId]: { held: 'closed', approvals: 1, needed: 1, raisedAt: at, closedBy: ['adopt'] },
      [secret.chainId]: { held: 'open', approvals: 1, needed: 1, raisedAt: at }
    };
    try {
      const c = await readCompany('u1', aViewOf('c1'));
      if (c.of !== 'open' || c.proposals.of !== 'read') throw new Error('not read');
      /* RED WHEN: a proposal's status is the service's, its count the sealed list's, its bar not the chain's, its raiser matched by the sealed signer id, or any of the three kinds said as a change to the company. */
      expect(c.proposals.value.map((p) => [p.kind, p.status, p.approvals, p.needed, p.raisedBy, p.raisedAt])).toEqual([
        ['pay-key', 'executed', 1, 1, 'Priya', new Date(at).toISOString()],
        ['adopt-vault', 'executed', 1, 1, 'Priya', new Date(at).toISOString()],
        ['vault-secret', 'approved', 1, 1, 'Priya', new Date(at).toISOString()]
      ]);
    } finally {
      kr.account = was;
    }
  });

  /* RED WHEN: a run the chain holds charged to its period, or a proposal at the bar it was raised needing, reads as waiting; or one short of it, or with no bar read, reads approved. */
  it('reads a proposal held cleared, or held at its bar, as approved, and one short of it, or with no bar read, as waiting', async () => {
    const { readCompany } = await load();
    const statusWhen = async (round: unknown) => {
      chain.rounds = { cc: round };
      const c = await readCompany('u1', aViewOf('c1'));
      if (c.of !== 'open' || c.proposals.of !== 'read') throw new Error('not read');
      return c.proposals.value[0]!.status;
    };
    expect(await statusWhen({ held: 'cleared', approvals: 1, needed: 2 })).toBe('approved');
    expect(await statusWhen({ held: 'open', approvals: 2, needed: 2 })).toBe('approved');
    expect(await statusWhen({ held: 'open', approvals: 1, needed: 2 })).toBe('open');
    expect(await statusWhen({ held: 'open', approvals: 5 })).toBe('open');
    expect(await statusWhen({ held: 'closed', approvals: 2, needed: 2, closedBy: ['cancel'] })).toBe('cancelled');
    /* RED WHEN: a run the chain closed as nothing could carry it, or by calls not read, is said as withdrawn when nobody withdrew it. */
    expect(await statusWhen({ held: 'closed', approvals: 2, needed: 2, closedBy: ['closeDeadProposal'] })).toBe(
      'expired'
    );
    expect(await statusWhen({ held: 'closed', approvals: 2, needed: 2, closedBy: [] })).toBe('closed');
    expect(await statusWhen({ held: 'closed', approvals: 2, needed: 2 })).toBe('closed');
    expect(
      await statusWhen({ held: 'closed', approvals: 2, needed: 2, closedBy: ['cancel', 'closeDeadProposal'] })
    ).toBe('closed');
    expect(await statusWhen({ held: 'closed', approvals: 2, needed: 2, closedBy: ['recordBatchFromVault'] })).toBe(
      'executed'
    );
  });

  /* RED WHEN: a status the service lists, and not the chain's, decides whether Pay or Retry is offered. */
  it("offers Pay only on the chain's approval, whatever the service lists, and Retry on a run closed past its window or closed unread", async () => {
    const m = await load();
    const listing = (status: string) => {
      kr.answers[ROUTE('/proposals')] = [
        sealedProposal('p1', status, { approvalRound: { state: 'short', approvals: 2, threshold: 2 } })
      ];
      kr.named = { proposal: ['p1'] };
    };
    const read = async () => {
      const c = await m.readCompany('u1', aViewOf('c1'));
      if (c.of !== 'open' || c.proposals.of !== 'read') throw new Error('not read');
      return c.proposals;
    };
    const leg = { proposal: 'p1', form: 'shielded', paidOnChain: PAID_STATE.none } as const;
    listing('approved');
    chain.rounds = { cc: { held: 'open', approvals: 1, needed: 2 } };
    const short = await read();
    expect(short.of === 'read' && short.value[0]!.status).toBe('open');
    expect(m.canPay(leg, short)).toBe(false);
    chain.rounds = { cc: { held: 'open', approvals: 2, needed: 2 } };
    expect(m.canPay(leg, await read())).toBe(true);
    const unpaid = {
      ...leg,
      unpaid: [0],
      amounts: [1n],
      leaves: ['01'],
      closesAt: BigInt(Math.floor(Date.now() / 1000) + 3600)
    };
    for (const closedBy of [['closeDeadProposal'], [], ['cancel']]) {
      listing('cancelled');
      chain.rounds = { cc: { held: 'closed', approvals: 2, needed: 2, closedBy } };
      /* RED WHEN: a leg whose run closed unpaid, however it closed, is not offered Retry before its window would have closed. */
      expect(m.canRetry(unpaid, await read(), Date.now()), JSON.stringify(closedBy)).toBe(true);
    }
  });

  /* RED WHEN: a proposal the records do not name, one under an older key, or one whose filing is not believed is read as the service gave it or takes the others down; or a named one the service did not give is not listed. */
  it("LISTS A PROPOSAL THE COMPANY'S RECORDS NAME AND THE SERVICE WITHHELD, OR LEAVE OUT, OR WHOSE FILING IS NOT BELIEVED, AS UNREADABLE BY ITS ID, AND READS THE REST", async () => {
    const { readCompany } = await load();
    const founder = newSigningKeypair().secret;
    const was = kr.account;
    kr.account = {
      id: 'c1',
      name: 'Northwind',
      signers: [{ id: 'sgn_founder01', name: 'Priya', signingPublicKey: signingPublicKeyOf(founder) }]
    };
    const filed = (n: number) => ({
      ...signProposalFiling(
        'c1',
        {
          id: newProposalId(),
          digest: `${n}d`.repeat(32) as Hex,
          chainId: `${n}c`.repeat(32) as Hex,
          keyEpoch: 1,
          createdAt: new Date(Date.UTC(2026, 9, 20 + n)).toISOString(),
          sealed: sealRecord(
            'proposals',
            'c1',
            { kind: 'set-threshold', summary: '', proposedBy: 'x', approvals: [] },
            VK
          )
        },
        founder
      ),
      accountId: 'c1',
      status: 'open',
      approvalCount: 0
    });
    const [kept, unnamed, older, unbelieved] = [filed(1), filed(2), filed(3), filed(4)];
    kr.answers[ROUTE('/proposals')] = [kept, unnamed, older, unbelieved];
    /* `prp_withheld01` the records name and the service does not give. */
    kr.named = { proposal: [kept.id, older.id, unbelieved.id, 'prp_withheld01'] };
    kr.leftOut = [older.id];
    kr.unbelieved = [unbelieved.id];
    try {
      const c = await readCompany('u1', aViewOf('c1'));
      if (c.of !== 'open' || c.proposals.of !== 'read') throw new Error('not read');
      expect(c.proposals.value.map((p) => [p.id, p.kind, p.status, p.raisedBy])).toEqual([
        [kept.id, 'set-threshold', 'open', 'Priya'],
        ['prp_withheld01', 'unreadable', 'unreadable', null],
        [older.id, 'unreadable', 'unreadable', null],
        [unnamed.id, 'unreadable', 'unreadable', null],
        [unbelieved.id, 'unreadable', 'unreadable', null]
      ]);
      /* RED WHEN: a proposal the records name and the service withheld is left off the list, or takes the proposals it did give down with it. */
      expect(kr.listedFrom).not.toContain('proposal:proposal:prp_withheld01');
      expect(kr.listedFrom).toContain(`proposal:proposal:${kept.id}`);
    } finally {
      kr.account = was;
    }
  });

  /*
   * RED WHEN: a proposal raised by a signer whose roster entry this device does not believe is said to be raised by a
   * signer no longer listed, so the screen hides why; or a raiser the roster truly does not name is given a reason.
   */
  it('names a raiser whose entry this device does not believe, and why, apart from one the roster does not name', async () => {
    const { readCompany } = await load();
    const was = kr.account;
    kr.account = {
      id: 'c1',
      name: 'Northwind',
      signers: [{ id: 's1', name: 'Priya' }],
      refused: [{ signerId: 's2', name: 'Sam', why: 'seat-not-on-the-chain' }]
    };
    try {
      const c = await readCompany('u1', aViewOf('c1'));
      if (c.of !== 'open' || c.proposals.of !== 'read') throw new Error('not read');
      expect(c.proposals.value.map((p) => [p.id, p.raisedBy, p.raiserNotBelieved])).toEqual([
        ['p1', 'Sam', 'seat-not-on-the-chain'],
        ['p2', null, null]
      ]);
      kr.account = {
        ...heldAsRecord(kr.account),
        refused: [{ signerId: 's2', name: 'Sam', why: 'no-entry-of-their-own' }]
      };
      const opened = await readCompany('u1', aViewOf('c1'));
      if (opened.of !== 'open' || opened.proposals.of !== 'read') throw new Error('not read');
      expect(opened.proposals.value[0]!.raiserNotBelieved).toBe('no-entry-of-their-own');
      kr.account = {
        ...heldAsRecord(kr.account),
        refused: [{ signerId: 's2', name: 'Sam', why: 'not-their-signing-key' }]
      };
      const signed = await readCompany('u1', aViewOf('c1'));
      if (signed.of !== 'open' || signed.proposals.of !== 'read') throw new Error('not read');
      expect(signed.proposals.value[0]!.raiserNotBelieved).toBe('not-their-signing-key');
      /* RED WHEN: the name in a roster entry this device refused as not what its wallet signed is shown as who raised it. */
      expect(signed.proposals.value[0]!.raisedBy).toBeNull();
    } finally {
      kr.account = was;
    }
  });

  /* RED WHEN: a vault's name that could not be read is told apart from none filed only when asked, or not at all. */
  it('tells a vault name that could not be read apart from none filed, when asked to', async () => {
    const m = await load();
    const readVaultName = m.readVaultName;
    info.answer = { state: 'none' };
    expect(await readVaultName('u1', aViewOf('c1'), 'v', m.NAME_NOT_READ)).toBeNull();
    info.answer = { state: 'unread', why: 'the record could not be opened', version: 1 };
    expect(await readVaultName('u1', aViewOf('c1'), 'v', m.NAME_NOT_READ)).toBe(m.NAME_NOT_READ);
    expect(await readVaultName('u1', aViewOf('c1'), 'v')).toBeNull();
    info.fails = true;
    expect(await readVaultName('u1', aViewOf('c1'), 'v', m.NAME_NOT_READ)).toBe(m.NAME_NOT_READ);
    info.fails = false;
    info.answer = { state: 'named', name: 'Payroll', description: '', version: 1 };
    expect(await readVaultName('u1', aViewOf('c1'), 'v', m.NAME_NOT_READ)).toBe('Payroll');
    info.answer = { state: 'none' };
  });

  /* RED WHEN: where a vault stands is the service's word rather than this device's read of it, one the chain shows not started is said as set up, or one that could not be read is said as anything but unknown. */
  it("says where each vault stands from this device's own read of it, and one it could not read as unknown", async () => {
    const { readCompany } = await load();
    const [ab, cd] = ['ab'.repeat(32), 'cd'.repeat(32)];
    kr.answers[ROUTE('/vaults')] = {
      rows: [
        { vault: ab, recordedAt: '2026-09-01T00:00:00.000Z', state: 'start-owed', why: 'a sentence the service wrote' },
        { vault: cd, recordedAt: '2026-09-02T00:00:00.000Z', state: 'held-by-committee' }
      ]
    };
    const listed = async () => {
      const c = await readCompany('u1', aViewOf('c1'));
      if (c.of !== 'open' || c.vaults.of !== 'read') throw new Error('not read');
      return c.vaults.value;
    };
    kr.vaults = { [ab]: { onChain: true, started: true }, [cd]: { onChain: true, started: false } };
    expect(await listed()).toEqual([
      {
        vault: ab,
        recordedAt: '2026-09-01T00:00:00.000Z',
        standing: 'held-by-committee',
        adopted: true,
        approvals: 2
      },
      { vault: cd, recordedAt: '2026-09-02T00:00:00.000Z', standing: 'start-owed', adopted: true, approvals: 2 }
    ]);
    kr.vaults = { [ab]: { onChain: true, started: true }, [cd]: { onChain: false } };
    expect((await listed()).map((v) => v.standing)).toEqual(['held-by-committee', 'unknown']);
    kr.vaults = { [ab]: { onChain: true, started: true } };
    expect((await listed()).map((v) => v.standing)).toEqual(['held-by-committee', 'unknown']);
    kr.indexer = null;
    expect((await listed()).map((v) => v.standing)).toEqual(['unknown', 'unknown']);
  });

  /* RED WHEN: a vault's row does not carry the approvals the chain holds for that vault (its own number where it has one, whatever the case of its address, else the company's), or carries a number the chain did not give (a vault number below one, or no company number to fall back on). */
  it("reads the approvals each vault asks for: its own number, else the company's, and none where the chain gave none", async () => {
    const { readCompany } = await load();
    const numbers = async () => {
      const c = await readCompany('u1', aViewOf('c1'));
      if (c.of !== 'open' || c.vaults.of !== 'read') throw new Error('not read');
      return c.vaults.value.map((v) => [v.vault.slice(0, 2), v.approvals]);
    };
    kr.approvals = 2;
    kr.vaultThresholds = [{ vault: 'AB'.repeat(32), threshold: 3 }];
    expect(await numbers()).toEqual([
      ['ab', 3],
      ['cd', 2]
    ]);
    kr.vaultThresholds = [{ vault: 'ab'.repeat(32), threshold: 0 }];
    expect(await numbers()).toEqual([
      ['ab', undefined],
      ['cd', 2]
    ]);
    kr.approvals = undefined;
    kr.vaultThresholds = [{ vault: 'ab'.repeat(32), threshold: 3 }];
    expect(await numbers()).toEqual([
      ['ab', 3],
      ['cd', undefined]
    ]);
  });

  /* RED WHEN: a vault the service lists and the account never adopted is shown as the company's, whatever this device reads of it. */
  it('lists a vault the account never adopted only as one whose set-up is not finished', async () => {
    const { readCompany } = await load();
    const rows = rowsServed(kr.answers[ROUTE('/vaults')]);
    kr.vaults = Object.fromEntries(
      ['ab', 'cd', 'ef'].map((v) => [v.repeat(32), { onChain: true, started: true }] as const)
    );
    kr.answers[ROUTE('/vaults')] = {
      rows: [...rows, { vault: 'ef'.repeat(32), recordedAt: '2026-09-04T00:00:00.000Z', state: 'held-by-committee' }]
    };
    const listed = await readCompany('u1', aViewOf('c1'));
    if (listed.of !== 'open' || listed.vaults.of !== 'read') throw new Error('not read');
    expect(listed.vaults.value.map((v) => [v.vault.slice(0, 2), v.standing])).toEqual([
      ['ab', 'held-by-committee'],
      ['cd', 'held-by-committee'],
      ['ef', 'start-owed']
    ]);
    /* Only a vault the account adopted is marked so: the one waiting to be set up is listed, not marked. */
    expect(listed.vaults.value.map((v) => v.adopted === true)).toEqual([true, true, false]);
  });

  it('lists an adopted vault, and a retired one, the service leaves out as vaults it sent no record of, and the others as they are', async () => {
    const { readCompany } = await load();
    kr.adopted = ['ab'.repeat(32), 'cd'.repeat(32), 'aa'.repeat(32)];
    kr.retired = ['bb'.repeat(32)];
    kr.vaults = { ['ab'.repeat(32)]: { onChain: true, started: true } };
    const listed = async () => {
      const c = await readCompany('u1', aViewOf('c1'));
      if (c.of !== 'open' || c.vaults.of !== 'read') throw new Error('not read');
      return c.vaults.value;
    };
    const rows = await listed();
    /* RED WHEN: a vault the service hides empties the whole list, or is left out of it with no word. */
    expect(rows.map((v) => [v.vault.slice(0, 2), v.standing])).toEqual([
      ['ab', 'held-by-committee'],
      ['cd', 'unknown'],
      ['aa', 'no-record'],
      ['bb', 'no-record']
    ]);
    /* RED WHEN: a retired vault, which may still hold money, is taken for one the company holds, or a date is made up for a vault with none. */
    expect(rows.slice(2)).toEqual([
      { vault: 'aa'.repeat(32), recordedAt: null, standing: 'no-record', adopted: true, approvals: 2 },
      { vault: 'bb'.repeat(32), recordedAt: null, standing: 'no-record', retired: true }
    ]);
    kr.vaults = { ...kr.vaults, ['aa'.repeat(32)]: { onChain: true, started: false } };
    /* RED WHEN: a vault the service sent no record of, and this device reads as not set up, is not said as that. */
    expect((await listed())[2]).toMatchObject({ vault: 'aa'.repeat(32), standing: 'start-owed' });
    kr.vaults = { ['ab'.repeat(32)]: { onChain: true, started: true } };
    kr.adopted = ['aa'.repeat(32), 'cd'.repeat(32), 'ab'.repeat(32)];
    /* RED WHEN: the page numbers vaults in another order than the account's, so "vault 1" is one here and another in the wallet. */
    expect((await listed()).map((v) => v.vault.slice(0, 2))).toEqual(['aa', 'cd', 'ab', 'bb']);
    kr.adopted = ['ab'.repeat(32), 'cd'.repeat(32), 'aa'.repeat(32)];
    /* RED WHEN: a service whose list fails hides the vaults the chain shows. */
    kr.answers[ROUTE('/vaults')] = null;
    expect((await listed()).map((v) => [v.vault.slice(0, 2), v.standing])).toEqual([
      ['ab', 'no-record'],
      ['cd', 'no-record'],
      ['aa', 'no-record'],
      ['bb', 'no-record']
    ]);
    /* RED WHEN: a service that says the page's own word for a vault without a record is believed on it. */
    kr.answers[ROUTE('/vaults')] = {
      rows: [{ vault: 'ab'.repeat(32), recordedAt: '2026-09-01T00:00:00.000Z', state: 'no-record' }]
    };
    expect((await listed())[0]).toMatchObject({ vault: 'ab'.repeat(32), standing: 'held-by-committee' });
  });

  it('leaves the list unread where the wallet did not say which vaults were retired, since one may hold money', async () => {
    const { readCompany } = await load();
    kr.retired = undefined;
    const c = await readCompany('u1', aViewOf('c1'));
    /* RED WHEN: a wallet that says nothing of retired vaults is taken as saying there are none. */
    expect(c.of === 'open' && c.vaults.of).toBe('unreadable');
  });

  /* RED WHEN: a vault's name is read from anywhere but the company's own filed record of it; a missing, unreadable or blank name is handed on; a failed read is thrown at the page; or a name is read for nobody signed in. */
  it("reads a vault's name from its filed record on this device, and gives none when there is none to give", async () => {
    const { readVaultName } = await load();
    const vault = 'ab'.repeat(32);
    info.answer = { state: 'named', name: 'Treasury', description: 'The reserve', version: 2 };
    expect(await readVaultName('u1', aViewOf('c1'), vault)).toBe('Treasury');
    /* RED WHEN: the name is read through the judge that may open the wallet's window (`companyKeysFor`): the second count is its uses. */
    expect([info.asked, kr.asking]).toEqual([
      [{ vault, keys: expect.objectContaining({ key: VK }), account: 'c1' }],
      0
    ]);
    for (const answer of [
      { state: 'none' },
      { state: 'unread', why: 'not believed', version: 3 },
      { state: 'named', name: '  ', description: '', version: 1 }
    ]) {
      info.answer = answer;
      expect(await readVaultName('u1', aViewOf('c1'), vault), JSON.stringify(answer)).toBeNull();
    }
    info.fails = true;
    expect(await readVaultName('u1', aViewOf('c1'), vault)).toBeNull();
    info.fails = false;
    info.answer = { state: 'named', name: 'Treasury', description: '', version: 1 };
    info.asked = [];
    expect(await readVaultName('u2', aViewOf('c1'), vault)).toBeNull();
    expect(info.asked).toEqual([]);
  });

  /* RED WHEN: a link used, withdrawn or expired is listed as waiting to be used, one that names nobody is given a name, a link for a vendor is left out, or one for a kind the page cannot send is listed. */
  it("lists only the links still waiting to be used, a vendor's among them", async () => {
    const { readCompany } = await load();
    const c = await readCompany('u1', aViewOf('c1'));
    if (c.of !== 'open' || c.invitations.of !== 'read') throw new Error('not read');
    expect(c.invitations.value.map((i) => [i.kind, i.name])).toEqual([
      ['signer', 'Tom'],
      ['employee', null],
      ['vendor', 'Vik']
    ]);
  });

  /* RED WHEN: a vendor's link is dropped or listed as an employee's, a vendor's link used, withdrawn or expired is listed, or a link of a kind the page cannot send is listed. */
  it("keeps a waiting vendor link as a vendor's, and drops a used, withdrawn or expired one and every other kind", async () => {
    const { invitationRows } = await load();
    const at = '2026-09-12T00:00:00.000Z';
    expect(
      invitationRows(
        [
          { kind: 'vendor', name: 'Vik', createdAt: at },
          { kind: 'vendor', createdAt: at, expiresAt: '2999-01-01T00:00:00.000Z' },
          { kind: 'vendor', name: 'Spent', createdAt: at, acceptedAt: at },
          { kind: 'vendor', name: 'Gone', createdAt: at, revokedAt: at },
          { kind: 'vendor', name: 'Old', createdAt: at, expiresAt: '2020-10-11T00:00:00.000Z' },
          { kind: 'super-admin', name: 'Root', createdAt: at }
        ],
        Date.parse('2026-10-29T00:00:00.000Z')
      )
    ).toEqual([
      { kind: 'vendor', name: 'Vik', sentAt: at, expiresAt: null },
      { kind: 'vendor', name: null, sentAt: at, expiresAt: '2999-01-01T00:00:00.000Z' }
    ]);
  });

  /*
   * RED WHEN: a vault's public money is read from anywhere but this device's own read of that vault, at the indexer the
   * person's own wallet names; or a failure, or a wallet naming no indexer, is handed on as nothing held.
   */
  it("reads a vault's public money on this device, at the wallet's indexer, when asked", async () => {
    const { readVaultPublicMoney } = await load();
    const token = NIGHT.ledger.unshielded!;
    kr.indexer = {
      indexerUri: 'https://indexer.wallet.example/api/v3/graphql',
      indexerWsUri: 'wss://indexer.wallet.example/api/v3/graphql/ws'
    };
    kr.vaults['ab'.repeat(32)] = { onChain: true, publicBalances: [{ token, amount: '4000000' }] };
    const held = await readVaultPublicMoney('u1', aViewOf('c1'), 'ab'.repeat(32));
    expect([held?.amounts.map((a) => formatTokenAmount(a, 'en')), held?.unrecognised]).toEqual([['4'], 0]);
    /* Read with every vault the account adopted in one ask; the chain holds nothing for 'cd', so each is then read alone. */
    const at = (vault: string) => `${vault.repeat(32)} at https://indexer.wallet.example/api/v3/graphql`;
    expect(kr.readHere).toEqual([at('ab'), at('cd'), at('ab'), at('cd')]);
    expect(kr.asked.filter((p) => p.endsWith('/chain'))).toEqual([]);
    expect(await readVaultPublicMoney('u1', aViewOf('c1'), 'cd'.repeat(32))).toBeNull();
    kr.indexer = null;
    kr.readHere = [];
    expect(await readVaultPublicMoney('u1', aViewOf('c1'), 'ab'.repeat(32))).toBeNull();
    expect(kr.readHere).toEqual([]);
  });
});

describe('what an open proposal carries for the wallet to approve it', () => {
  const V = 'ab'.repeat(32);
  const W = 'cd'.repeat(32);
  const LEAF = '4e'.repeat(32);
  /* A proposal raised on the chain as 'cc', its body sealed under the company's key as a device seals it. */
  const proposal = (id: string, kind: string, body: Record<string, unknown>) =>
    sealedProposal(id, 'open', {
      kind,
      vault: V,
      sealedPayload: seal(canonical({ ...body, __change: { salt: '5a'.repeat(32) } }), VK)
    });
  const ONE = newOneOffId();
  /* Written out, as the payees above are: the address encoder in this page's window reads another window's bytes. */
  const PAYEE = REAL_ADDRESSES['2 unshielded']!.bech32;
  const oneOffAt = ROUTE(`/records/transfer/${ONE}/versions`);
  const fileTheOneOff = (proposalId: string) => {
    oneOffs.opened = {
      [ONE]: {
        vault: V,
        asset: NIGHT.code,
        token: NIGHT.ledger.unshielded,
        amount: '250',
        payee: { ref: null, name: 'Northwind Paper', address: PAYEE },
        reason: 'Invoice 118, office paper',
        proposal: { id: proposalId, chainId: 'cc' }
      }
    };
    const rec = {
      company: 'c1',
      kind: 'transfer' as const,
      id: ONE,
      version: 1,
      keyEpoch: 1,
      sealed: seal('{}', VK),
      wrapped: []
    };
    kr.answers[oneOffAt] = { kind: 'transfer', id: ONE, versions: [toCompanyWire(signCompanyFiling(rec, SEAT))] };
  };
  /* An invitation by address, as its sealed body carries it: signed terms naming the address it seats. */
  const BY_ADDRESS = { invited: { terms: { invite: { address: 'a7'.repeat(32) } } } };
  const invited = (coinPublicKey: string | null) => ({
    chainId: 'cc',
    summary: '',
    proposalSalt: 'aa',
    coinPublicKey,
    invited: {
      terms: {
        name: 'Sam',
        role: 'approver',
        invite: { address: 'a7'.repeat(32), salt: 'cd'.repeat(32), scope: 'ef'.repeat(32), threshold: '2' }
      }
    }
  });
  /* The run the payroll proposal pays one leg of: two people paid publicly in NIGHT, and one privately the proposal does not pay. */
  const theRun = () =>
    sealedRun(
      'run_0000000000r9',
      '2026-11',
      'proposed',
      [
        { id: 'e1', name: 'Ana', asset: NIGHT.code, amount: 5n, paidTo: PUBLIC_ADDRESS, form: 'unshielded' },
        { id: 'e2', name: 'Bo', asset: NIGHT.code, amount: 7n, paidTo: PUBLIC_ADDRESS, form: 'unshielded' },
        { id: 'e3', name: 'Cy', asset: NIGHT.code, amount: 11n, paidTo: PRIVATE_ADDRESS }
      ],
      { payout: { [NIGHT_PUBLICLY]: { vault: 'ee'.repeat(32), payees: 9n, leaves: [] } } }
    );
  const rowsOf = async (proposals: { id: string }[]) => {
    kr.answers[ROUTE('/proposals')] = proposals;
    kr.named = { proposal: proposals.map((p) => p.id) };
    const { readCompany } = await load();
    const { canApprove } = await import('./proposal-acts.js');
    const c = await readCompany('u1', aViewOf('c1'));
    if (c.of !== 'open' || c.proposals.of !== 'read') throw new Error('not read');
    return Object.fromEntries(
      c.proposals.value.map((r) => [
        r.id,
        {
          kind: r.kind,
          asks: r.asks,
          approvable: canApprove(r),
          ...(r.asksUnread === undefined ? {} : { unread: r.asksUnread })
        }
      ])
    );
  };
  beforeEach(() => {
    bya.bodies = {};
    bya.asked = [];
    bya.throws = false;
    oneOffs.opened = {};
  });

  /* RED WHEN: a kind's row lacks a field its approval checks, a field is read from anything but the sealed records, a policy proposal shows under its sealed kind, or a fully read kind is not offered Approve. */
  it("carries, for every kind, what the wallet checks before it approves, read from the company's sealed records", async () => {
    kr.answers[ROUTE('/runs')] = [theRun()];
    fileTheOneOff('q-one');
    bya.bodies['q-add'] = invited('0c'.repeat(32));
    const rows = await rowsOf([
      proposal('p1', 'payroll', { runId: 'run_0000000000r9' }),
      proposal('q-one', 'transfer', { oneOff: { id: ONE, version: 1 } }),
      proposal('q-add', 'add-signer', BY_ADDRESS),
      proposal('q-out', 'remove-signer', { leaf: LEAF, newThreshold: 1 }),
      proposal('q-out0', 'remove-signer', { leaf: LEAF }),
      proposal('q-bar', 'set-threshold', { newThreshold: 2 }),
      proposal('q-vbar', 'set-vault-threshold', { vault: W, newThreshold: 3 }),
      proposal('q-pbar', 'set-policy-bar', { newPolicyBar: 2 }),
      proposal('q-pol', 'set-spending-policy', { vault: W, assetKey: '11'.repeat(32), commitment: '22'.repeat(32) }),
      proposal('q-adopt', 'adopt-vault', { vault: W }),
      proposal('q-secret', 'vault-secret', {
        vault: W,
        root: '00'.repeat(32),
        payees: '0',
        opensAt: '1',
        closesAt: '2'
      }),
      proposal('q-key', 'pay-key', { commitment: '77'.repeat(32) })
    ]);
    expect(rows).toEqual({
      /* The vault is the one the sealed proposal names, never the run's served payout. */
      p1: {
        kind: 'payroll',
        approvable: true,
        asks: {
          run: 'run_0000000000r9',
          period: '2026-11',
          list: 'employees',
          vault: V,
          token: NIGHT.code,
          form: 'public',
          payees: 2,
          total: 12n
        }
      },
      'q-one': {
        kind: 'transfer',
        approvable: true,
        asks: {
          vault: V,
          token: NIGHT.code,
          amount: '250',
          payee: PAYEE,
          reason: 'Invoice 118, office paper',
          payeeName: 'Northwind Paper'
        }
      },
      'q-add': {
        kind: 'add-signer',
        approvable: true,
        asks: {
          personName: 'Sam',
          role: 'approver',
          address: 'a7'.repeat(32),
          scope: 'ef'.repeat(32),
          coinKey: '0c'.repeat(32),
          threshold: '2'
        }
      },
      'q-out': { kind: 'remove-signer', approvable: true, asks: { leaf: LEAF, threshold: 1 } },
      'q-out0': { kind: 'remove-signer', approvable: true, asks: { leaf: LEAF } },
      'q-bar': { kind: 'set-threshold', approvable: true, asks: { threshold: 2 } },
      'q-vbar': { kind: 'set-vault-threshold', approvable: true, asks: { threshold: 3, vault: W } },
      'q-pbar': { kind: 'set-policy-bar', approvable: true, asks: { kind: 'policy-bar', bar: 2 } },
      /* RED WHEN: a spending policy is not offered Approve, or its row names anything of the policy but its vault: the terms open only in the signer's wallet. */
      'q-pol': { kind: 'set-spending-policy', approvable: true, asks: { kind: 'spending-policy', vault: W } },
      'q-adopt': { kind: 'adopt-vault', approvable: true, asks: { vault: W } },
      'q-secret': { kind: 'vault-secret', approvable: true, asks: { vault: W } },
      'q-key': { kind: 'pay-key', approvable: true, asks: {} }
    });
    /* RED WHEN: reading what a proposal asks sends the service anything but the one-off's own record name, or a person, amount, payee or name. */
    expect(kr.asked.filter((p) => p.includes('/records/'))).toEqual([oneOffAt]);
    /* Read by whole parts of each path, so a random one-off id that happens to hold the same letters is not taken for a leak. */
    const parts = (p: string): readonly string[] => decodeURIComponent(p).split(/[/?&=]/u);
    const told = ['250', 'e1', 'Sam', 'Ana', 'Northwind Paper', 'Invoice 118, office paper'];
    expect(
      kr.asked.filter((p) => parts(p).some((x) => told.includes(x) || /Northwind|Invoice|Sam|Ana/u.test(x)))
    ).toEqual([]);
  });

  /* RED WHEN: a row missing a field its approval checks is offered Approve, or a proposal no longer waiting is. */
  it('offers no Approve on a row missing a field its approval needs, and reads nothing for one not waiting', async () => {
    bya.bodies['q-add'] = invited(null);
    chain.rounds = { ...chain.rounds, dd: { held: 'closed', approvals: 2, needed: 2, closedBy: ['setThreshold'] } };
    const rows = await rowsOf([
      proposal('q-add', 'add-signer', BY_ADDRESS),
      proposal('q-one', 'transfer', { oneOff: { id: ONE, version: 1 } }),
      proposal('q-run', 'payroll', { runId: 'r-none' }),
      proposal('q-out', 'remove-signer', { newThreshold: 1 }),
      proposal('q-pol', 'set-spending-policy', { assetKey: '11'.repeat(32), commitment: '22'.repeat(32) }),
      /* Carried out: the chain holds its round closed. */
      { ...proposal('q-done', 'set-threshold', { newThreshold: 2 }), chainId: 'dd' }
    ]);
    expect(Object.values(rows).map((r) => r.approvable)).toEqual([false, false, false, false, false, false]);
    expect(rows['q-done']!.kind).toBe('set-threshold');
    expect(rows['q-pol']).toEqual({
      kind: 'set-spending-policy',
      approvable: false,
      asks: undefined,
      unread: 'not-read'
    });
    expect([
      rows['q-add']!.asks,
      rows['q-one']!.asks,
      rows['q-run']!.asks,
      rows['q-out']!.asks,
      rows['q-done']!.asks
    ]).toEqual([undefined, undefined, undefined, undefined, undefined]);
    /* RED WHEN: a waiting proposal whose record, run or one-off was not read here is not marked so, or a kind this page does not approve, or one no longer waiting, is marked as not read. */
    expect(Object.fromEntries(Object.entries(rows).map(([id, r]) => [id, r.unread ?? null]))).toEqual({
      'q-add': 'not-read',
      'q-one': 'not-read',
      'q-run': 'not-read',
      'q-out': 'not-read',
      'q-pol': 'not-read',
      'q-done': null
    });
    /* RED WHEN: a one-off raised by another proposal is carried as this one's. */
    fileTheOneOff('q-other');
    expect((await rowsOf([proposal('q-one', 'transfer', { oneOff: { id: ONE, version: 1 } })]))['q-one']).toEqual({
      kind: 'transfer',
      approvable: false,
      asks: undefined,
      unread: 'not-read'
    });
  });

  /* A one-off the chain holds approved stays on the chain once paid, so its press is offered by reading the payment leaf the worker built from its record through the paid-leaves read. */
  describe('a one-off payment the chain holds approved', () => {
    const PAID_LEAF = '6d'.repeat(32);
    const OTHER_LEAF = '7e'.repeat(32);
    const ASKS = {
      vault: V,
      token: NIGHT.code,
      amount: '250',
      payee: PAYEE,
      reason: 'Invoice 118, office paper',
      payeeName: 'Northwind Paper'
    };
    const approvedOneOff = async (leaf: string | null) => {
      fileTheOneOff('q-one');
      oneOffs.opened[ONE]!.leaf = leaf;
      chain.rounds = { cc: { held: 'open', approvals: 2, needed: 2 } };
      kr.answers[ROUTE('/proposals')] = [proposal('q-one', 'transfer', { oneOff: { id: ONE, version: 1 } })];
      kr.named = { proposal: ['q-one'] };
      const { readCompany, openOneOffsOf } = await load();
      const { canApprove } = await import('./proposal-acts.js');
      const c = await readCompany('u1', aViewOf('c1'));
      if (c.of !== 'open' || c.proposals.of !== 'read') throw new Error('not read');
      const row = c.proposals.value.find((r) => r.id === 'q-one')!;
      return {
        status: row.status,
        paidOnChain: row.paidOnChain,
        asks: row.asks,
        press: canApprove(row),
        listed: openOneOffsOf(c.proposals.value, V).map((o) => o.id)
      };
    };

    /* RED WHEN: a one-off the chain holds approved and shows not paid is not offered its press on the vault's page, or is offered it without what the wallet checks. */
    it('offers its press while the chain shows its payment not made', async () => {
      chain.paid = {};
      expect(await approvedOneOff(PAID_LEAF)).toEqual({
        status: 'approved',
        paidOnChain: false,
        asks: ASKS,
        press: true,
        listed: ['q-one']
      });
      /* RED WHEN: the payment is asked about by anything but the leaf the worker built from the one-off's record. */
      expect(chain.paidAsked.map((a) => a.leaves)).toContainEqual([PAID_LEAF]);
    });

    /* RED WHEN: a one-off the chain shows paid is offered a press, which would send a signer to pay it again. */
    it('offers no press once the chain shows it paid', async () => {
      chain.paid = { [PAID_LEAF]: true };
      expect(await approvedOneOff(PAID_LEAF)).toEqual({
        status: 'approved',
        paidOnChain: true,
        asks: ASKS,
        press: false,
        listed: []
      });
    });

    /*
     * RED WHEN: a payment leaf the chain shows paid is taken as this one-off's when the worker built this one-off another
     * leaf, or an answer that does not name this one-off's leaf is read as paid or as unpaid.
     */
    it("does not take another payment the chain shows paid as this one's", async () => {
      chain.paidAnswer = { [OTHER_LEAF]: true, [PAID_LEAF]: false };
      expect(await approvedOneOff(PAID_LEAF)).toMatchObject({ paidOnChain: false, press: true });
      chain.paidAnswer = { [OTHER_LEAF]: true };
      expect(await approvedOneOff(PAID_LEAF)).toMatchObject({ paidOnChain: undefined, press: false });
    });

    /* RED WHEN: a one-off whose payment was not read, for the worker built no leaf or the chain could not be read, is offered a press or said to be paid or unpaid. */
    it('offers no press and says nothing of its payment when that was not read', async () => {
      expect(await approvedOneOff(null)).toEqual({
        status: 'approved',
        paidOnChain: undefined,
        asks: ASKS,
        press: false,
        listed: []
      });
      chain.paidFails = true;
      expect(await approvedOneOff(PAID_LEAF)).toEqual({
        status: 'approved',
        paidOnChain: undefined,
        asks: ASKS,
        press: false,
        listed: []
      });
    });

    /* RED WHEN: a one-off the chain no longer holds, withdrawn or closed, is offered a press or has its payment asked about. */
    it('offers no press on one the chain holds closed', async () => {
      fileTheOneOff('q-one');
      oneOffs.opened[ONE]!.leaf = PAID_LEAF;
      chain.rounds = { cc: { held: 'closed', approvals: 2, needed: 2, closedBy: ['cancel'] } };
      const rows = await rowsOf([proposal('q-one', 'transfer', { oneOff: { id: ONE, version: 1 } })]);
      expect(rows['q-one']).toEqual({ kind: 'transfer', approvable: false, asks: undefined });
      expect(chain.paidAsked.flatMap((a) => a.leaves)).not.toContain(PAID_LEAF);
    });
  });

  /*
   * RED WHEN: a retry of some of a leg's people carries no asks, or asks other than the people at the positions it names
   * on that leg, as the run's seal holds them; or a retry the seal does not hold, served beside it, is read as one.
   */
  it("carries a retry's people from the run's seal, at the positions the retry names on its leg, and no retry served beside the seal", async () => {
    const retry = {
      originalIndices: [1],
      root: '9a'.repeat(32),
      payees: 1n,
      opensAt: 1n,
      closesAt: 2n,
      vault: V,
      proposalId: 'q-retry'
    };
    const run = sealedRun(
      'run_0000000000r9',
      '2026-11',
      'proposed',
      [
        { id: 'e1', name: 'Ana', asset: NIGHT.code, amount: 5n, paidTo: PUBLIC_ADDRESS, form: 'unshielded' },
        { id: 'e2', name: 'Bo', asset: NIGHT.code, amount: 7n, paidTo: PUBLIC_ADDRESS, form: 'unshielded' }
      ],
      { payout: { [NIGHT_PUBLICLY]: { vault: V, payees: 2n, leaves: [], retries: [retry] } } }
    );
    kr.answers[ROUTE('/runs')] = [run];
    expect((await rowsOf([proposal('q-retry', 'payroll', { runId: 'run_0000000000r9' })]))['q-retry']).toEqual({
      kind: 'payroll',
      approvable: true,
      asks: {
        run: 'run_0000000000r9',
        period: '2026-11',
        list: 'employees',
        vault: V,
        token: NIGHT.code,
        form: 'public',
        payees: 1,
        total: 7n
      }
    });
    /* The same retry served beside a seal that holds none. */
    const bare = sealedRun('run_0000000000r9', '2026-11', 'proposed', [
      { id: 'e1', name: 'Ana', asset: NIGHT.code, amount: 5n, paidTo: PUBLIC_ADDRESS, form: 'unshielded' },
      { id: 'e2', name: 'Bo', asset: NIGHT.code, amount: 7n, paidTo: PUBLIC_ADDRESS, form: 'unshielded' }
    ]);
    kr.answers[ROUTE('/runs')] = [
      { ...bare, payout: { [NIGHT_PUBLICLY]: { vault: V, payees: 2n, leaves: [], retries: [retry] } } }
    ];
    expect((await rowsOf([proposal('q-retry', 'payroll', { runId: 'run_0000000000r9' })]))['q-retry']).toEqual({
      kind: 'payroll',
      approvable: false,
      asks: undefined,
      unread: 'not-read'
    });
  });

  /* RED WHEN: Approve is offered on a proposal the network has never held raised, or it is not marked as not raised. */
  it('offers no Approve on a proposal the network has never held, and says it is not raised yet', async () => {
    chain.rounds = { cc: { held: 'never', approvals: 0 } };
    expect((await rowsOf([proposal('q-bar', 'set-threshold', { newThreshold: 2 })]))['q-bar']).toEqual({
      kind: 'set-threshold',
      approvable: false,
      asks: undefined,
      unread: 'not-raised'
    });
    /* RED WHEN: an invitation naming no address, which this page does not approve, is marked as one whose record was not read. */
    chain.rounds = { cc: { held: 'open', approvals: 1, needed: 2 } };
    expect((await rowsOf([proposal('q-seat', 'add-signer', {})]))['q-seat']).toEqual({
      kind: 'add-signer',
      approvable: false,
      asks: undefined
    });
  });
});

describe('who may withdraw a proposal, and its count', () => {
  /*
   * RED WHEN: a proposal is marked as raised by this device's seat because its raiser bears the person's name, or one
   * filed with this seat's own key is not; or a row's count is the service's, not the chain's round.
   */
  it("marks a proposal as raised here only when its believed filing is signed with this seat's key, never by a name, and counts as the chain does", async () => {
    const { readCompany } = await load();
    const mine = newSigningKeypair().secret;
    const namesake = newSigningKeypair().secret;
    const was = kr.account;
    kr.ownKey = signingPublicKeyOf(mine);
    kr.account = {
      id: 'c1',
      name: 'Northwind',
      signers: [
        { id: 's1', name: 'Priya', signingPublicKey: signingPublicKeyOf(mine) },
        { id: 's2', name: 'Priya', signingPublicKey: signingPublicKeyOf(namesake) }
      ]
    };
    const filed = (n: number, by: Hex) => ({
      ...signProposalFiling(
        'c1',
        {
          id: newProposalId(),
          digest: `${n}d`.repeat(32) as Hex,
          chainId: `${n}c`.repeat(32) as Hex,
          keyEpoch: 1,
          createdAt: '2026-10-21T09:00:00.000Z',
          sealed: sealRecord(
            'proposals',
            'c1',
            { kind: 'set-threshold', summary: '', proposedBy: 'x', approvals: [] },
            VK
          )
        },
        by
      ),
      accountId: 'c1',
      status: 'executed',
      approvalCount: 9
    });
    const [ours, theirs] = [filed(1, mine), filed(2, namesake)];
    kr.answers[ROUTE('/proposals')] = [ours, theirs];
    kr.named = { proposal: [ours.id, theirs.id] };
    chain.rounds = {
      [ours.chainId]: { held: 'open', approvals: 1, needed: 2, raisedAt: 1 },
      [theirs.chainId]: { held: 'open', approvals: 1, needed: 2, raisedAt: 1 }
    };
    try {
      const c = await readCompany('u1', aViewOf('c1'));
      if (c.of !== 'open' || c.proposals.of !== 'read') throw new Error('not read');
      expect(c.proposals.value.map((p) => [p.id, p.raisedBy, p.raisedByYou, p.status, p.approvals])).toEqual([
        [ours.id, 'Priya', true, 'open', 1],
        [theirs.id, 'Priya', false, 'open', 1]
      ]);
    } finally {
      kr.account = was;
    }
  });
});

describe('the signers invited by address', () => {
  const body = (name: string) => ({
    chainId: 'cc',
    summary: '',
    proposalSalt: 'aa',
    coinPublicKey: '0c'.repeat(32),
    invited: {
      terms: {
        name,
        role: 'approver',
        invite: { address: 'ab'.repeat(32), salt: 'cd'.repeat(32), scope: 'ef'.repeat(32) }
      }
    }
  });
  const open = async () => {
    const { readCompany } = await load();
    const c = await readCompany('u1', aViewOf('c1'));
    if (c.of !== 'open') throw new Error('not open');
    return c;
  };
  beforeEach(() => {
    bya.bodies = {};
    bya.asked = [];
    bya.throws = false;
  });

  /* RED WHEN: a proposal that invites a signer by address is not handed on with its record id, and its role, or is opened for another company or under a key other than the company's. */
  it("opens each proposal from the one list of proposals, under the company's own keys, and hands on those that invite by address", async () => {
    bya.bodies['p1'] = body('Sam');
    const c = await open();
    expect(c.signersInvited).toEqual({
      of: 'read',
      value: [
        {
          proposal: 'p1',
          name: 'Sam',
          role: 'approver',
          address: 'ab'.repeat(32),
          scope: 'ef'.repeat(32),
          coinKey: '0c'.repeat(32),
          status: 'open',
          approvals: 1,
          seat: null,
          threshold: null
        }
      ]
    });
    /* Each proposal is opened once, whether for this list or for what its row asks the wallet to check. */
    expect(bya.asked.map((a) => [a.id, a.account]).sort()).toEqual([
      ['p1', 'c1'],
      ['p2', 'c1']
    ]);
    expect(bya.asked[0]!.keys).toMatchObject({ key: VK });
    expect(kr.asked.filter((p) => p.endsWith('/proposals'))).toHaveLength(1);
  });

  /* RED WHEN: proposals that cannot be read are told as no signer invited, or a core that cannot open one takes the proposals' own list down with it. */
  /* RED WHEN: a seat request the chain does not show the proposal took, filed by the service or another invitee, hides Approve; or the seat the chain says it took does not reach the signers page, so Approve stays on an invitation carried out. */
  it('reads the seat each invitation took from the chain alone, with the entry waiting at that seat, and never from a request naming it', async () => {
    const SEAT_TAKEN = '5e'.repeat(32);
    /* Both proposals carry one identity on the chain of thirty-two bytes, the only kind the chain is asked about. */
    const CC = 'cc'.repeat(32);
    chain.rounds = { [CC]: chain.rounds['cc'] };
    bya.bodies['p1'] = { ...body('Sam'), chainId: CC };
    kr.answers[ROUTE('/proposals')] = rowsServed(kr.answers[ROUTE('/proposals')]).map((p) => ({
      ...heldAsRecord(p),
      chainId: CC
    }));
    const forged = {
      name: 'Sam',
      role: 'approver',
      signingPublicKey: 'b1'.repeat(32),
      wrappingPublicKey: 'b2'.repeat(32),
      leafCommitment: SEAT_TAKEN,
      invited: { terms: { proposal: CC.toUpperCase() } }
    };
    kr.answers[ROUTE()] = {
      ...heldAsRecord(kr.answers[ROUTE()]),
      pendingSigners: [
        { id: 'sX', userId: 'u8', createdAt: 'x', sealed: sealToInbox(forged, inboxPublicKey(VK, 'c1')) }
      ]
    };
    const was = kr.account;
    kr.account = {
      id: 'c1',
      name: 'Northwind',
      signers: [
        { id: 's1', name: 'Priya', status: 'active' },
        { id: 'sB', name: 'Sam', status: 'pending', leafCommitment: SEAT_TAKEN }
      ]
    };
    chainSeats.took = { [CC]: null };
    chainSeats.asked = [];
    chainSeats.fails = false;
    try {
      const asked = await open();
      expect(asked.signersInvited).toMatchObject({ of: 'read', value: [{ proposal: 'p1', seat: null }] });
      /* The seats taken are read once for the page, for both the standings and the invitations. */
      expect(chainSeats.asked).toEqual([[CC]]);
      chainSeats.took = { [CC]: SEAT_TAKEN.toUpperCase() };
      expect((await open()).signersInvited).toMatchObject({
        of: 'read',
        value: [{ proposal: 'p1', seat: { signer: 'sB' } }]
      });
      chainSeats.took = { [CC]: '6f'.repeat(32) };
      expect((await open()).signersInvited).toMatchObject({
        of: 'read',
        value: [{ proposal: 'p1', seat: { signer: null } }]
      });
      chainSeats.fails = true;
      const failed = await open();
      /* RED WHEN: a read of the seats taken that failed is shown as no seat taken, so one seat is listed twice: as an invitation with no seat and as a seat someone invited took. */
      expect([failed.signersInvited, failed.signerStandings]).toEqual([{ of: 'unreadable' }, { of: 'unreadable' }]);
      /* RED WHEN: an answer that leaves out a proposal asked about is read as no seat taken by it. */
      chainSeats.fails = false;
      chainSeats.took = {};
      expect((await open()).signersInvited).toEqual({ of: 'unreadable' });
      /* The seat the proposal took, which the roster read waits for and no roster entry names yet, is listed once, under its invitation. */
      chainSeats.took = { [CC]: SEAT_TAKEN };
      kr.seats = [SEAT_TAKEN];
      kr.account = {
        id: 'c1',
        name: 'Northwind',
        signers: [{ id: 's1', name: 'Priya', status: 'active' }],
        waited: [SEAT_TAKEN]
      };
      const once = await open();
      expect(once.signersInvited).toMatchObject({ of: 'read', value: [{ proposal: 'p1', seat: { signer: null } }] });
      /* RED WHEN: the page does not hand the seats invitations by address took to where each signer stands, so that seat is also listed as someone invited. */
      expect(
        once.signerStandings?.of === 'read' && once.signerStandings.value.filter((x) => x.waiting === true)
      ).toEqual([]);
      kr.account = {
        id: 'c1',
        name: 'Northwind',
        signers: [
          { id: 's1', name: 'Priya', status: 'active' },
          { id: 'sB', name: 'Sam', status: 'active', leafCommitment: SEAT_TAKEN.toUpperCase() }
        ]
      };
      /* RED WHEN: an invitation stays waiting after the chain shows its seat taken and the believed roster holds an active signer at that seat. */
      expect((await open()).signersInvited).toEqual({ of: 'read', value: [] });
      kr.account = {
        id: 'c1',
        name: 'Northwind',
        signers: [{ id: 's1', name: 'Priya', status: 'active', leafCommitment: SEAT_TAKEN }]
      };
      chainSeats.took = { [CC]: '6f'.repeat(32) };
      /* RED WHEN: an active signer at another seat than the one the chain says the proposal took ends the invitation's wait. */
      expect((await open()).signersInvited).toMatchObject({
        of: 'read',
        value: [{ proposal: 'p1', seat: { signer: null } }]
      });
    } finally {
      kr.account = was;
      chainSeats.took = {};
      chainSeats.fails = false;
    }
  });

  it('says unreadable, apart from the proposals, when they cannot be read or one cannot be opened', async () => {
    kr.answers[ROUTE('/proposals')] = new Error('the service could not be reached');
    const down = await open();
    expect([down.proposals.of, down.signersInvited?.of]).toEqual(['unreadable', 'unreadable']);
    everything();
    bya.throws = true;
    const broke = await open();
    expect([broke.proposals.of, broke.signersInvited?.of]).toEqual(['read', 'unreadable']);
  });
});

describe("the vendors and the one-off payments a vault's page offers", () => {
  const V1 = 'ab'.repeat(32);
  const row = (over: Partial<VendorRow>): VendorRow => ({
    id: 'ven_aa',
    name: 'Vee',
    address: PUBLIC_ADDRESS,
    standing: 'active',
    handedOver: false,
    termsKind: 'one-off',
    asset: null,
    monthly: null,
    paid: 'publicly',
    startedAt: '2026-02-01',
    endDate: null,
    admittedAt: null,
    admitBy: 'fingerprint',
    notPayable: null,
    ...over
  });

  /* RED WHEN: the payee list offers a vendor with no address, one who has left or has not joined, or one this device will not pay, or leaves out one who can be paid. */
  it('offers as payees only the active vendors with an address that this device would pay', async () => {
    const { payableVendors } = await load();
    expect(
      payableVendors([
        row({}),
        row({ id: 'ven_bb', name: 'Bo', standing: 'leaver' }),
        row({ id: 'ven_cc', name: 'Cy', address: null }),
        row({ id: 'ven_dd', name: 'Di', notPayable: 'no keys' }),
        row({ id: 'ven_ee', name: 'Ed', standing: 'waiting-for-check' }),
        row({ id: 'ven_ff', name: 'Fay', address: PRIVATE_ADDRESS })
      ])
    ).toEqual([
      { id: 'ven_aa', name: 'Vee', address: PUBLIC_ADDRESS },
      { id: 'ven_ff', name: 'Fay', address: PRIVATE_ADDRESS }
    ]);
  });

  const proposal = (over: Partial<ProposalRow> = {}, asks: Record<string, unknown> = {}): ProposalRow => ({
    id: 'prop_0001',
    kind: 'transfer',
    status: 'open',
    raisedBy: 'Sam',
    approvals: 1,
    needed: 2,
    raisedAt: '2026-10-21T00:00:00.000Z',
    pays: null,
    asks: { vault: V1, token: NIGHT.code, amount: '2500000', payee: PUBLIC_ADDRESS, reason: 'Invoice 118', ...asks },
    ...over
  });

  /* RED WHEN: a vault's list shows a payment of another vault, one the chain no longer holds open, another kind of proposal, or one that carries nothing to approve, or loses the figure, the name or the approvals. */
  it('lists the open one-off payments of one vault, each with its amount made from the units it pays, its payee by name else address, and its approvals', async () => {
    const { openOneOffsOf } = await load();
    const rows = openOneOffsOf(
      [
        proposal(),
        proposal({ id: 'prop_0002' }, { vault: 'cd'.repeat(32) }),
        proposal({ id: 'prop_0003', status: 'approved' }),
        proposal({ id: 'prop_0004', kind: 'payroll' }),
        proposal({ id: 'prop_0005', asks: undefined }),
        proposal({ id: 'prop_0006' }, { payeeName: 'Northwind Paper', amount: '1', token: 'ef'.repeat(32) }),
        proposal({ id: 'prop_0007' }, { amount: 'many', payee: PRIVATE_ADDRESS })
      ],
      V1.toUpperCase()
    );
    expect(rows.map((r) => [r.id, r.payee, r.leg?.pays[0]?.address ?? null, r.reason, r.approvals, r.needed])).toEqual([
      ['prop_0001', PUBLIC_ADDRESS, PUBLIC_ADDRESS, 'Invoice 118', 1, 2],
      ['prop_0006', 'Northwind Paper', PUBLIC_ADDRESS, 'Invoice 118', 1, 2],
      ['prop_0007', PRIVATE_ADDRESS, null, 'Invoice 118', 1, 2]
    ]);
    expect(rows.map((r) => r.amount)).toEqual([publicAmount(2_500_000n, NIGHT.decimals, NIGHT.symbol), null, null]);
    expect(rows[0]!.proposal.id).toBe('prop_0001');
    /* RED WHEN: the payment's facts are described for an address the page cannot place, or a public payment is described as private. */
    expect(rows.map((r) => r.leg?.form ?? null)).toEqual(['unshielded', 'unshielded', null]);
    expect(openOneOffsOf([proposal({}, { payee: PRIVATE_ADDRESS })], V1)[0]!.leg).toMatchObject({
      form: 'shielded',
      paid: 'privately'
    });
    expect(rows[0]!.leg).toMatchObject({
      people: 1,
      total: 2_500_000n,
      vault: V1,
      symbol: 'NIGHT',
      pays: [{ name: '', address: PUBLIC_ADDRESS, amount: publicAmount(2_500_000n, NIGHT.decimals, NIGHT.symbol) }]
    });
    expect(openOneOffsOf([proposal({}, { payee: 'not an address' })], V1)[0]!.leg).toBeNull();
  });
});
