/** Proposals and runs on the real database: the signed filing kept as the record, the service's fields beside it. */
import type { SealedAccount, SealedProposal, SealedRun } from 'vaults-core/core/types.js';
import { companyLabelFrom } from 'vaults-core/testing/branded-ids.js';
import { describe, expect, it } from 'vitest';

import { freshDatabase } from '../../testing/fresh-store.js';
import { aCompanyMade } from '../../testing/scopes-through-their-checks.js';
import { PostgresStore, VersionMoved, versionOf } from '../postgres-store.js';
import { writtenBy } from '../store-network.js';
import { PostgresCompanyRecords } from '../vault-records.js';

const SEALED = { iv: '00', tag: '11', body: '22' };
const ACME = companyLabelFrom(`co_${'ac'.repeat(32)}`);
const account = (id: string, label: SealedAccount['companyLabel'] = null): SealedAccount => ({
  id,
  createdAt: '2026-11-01T00:00:00.000Z',
  keyEpoch: 0,
  signerCount: 1,
  memberUserIds: ['usr_a'],
  pendingSigners: [],
  wrappedKeys: [],
  inboxPublicKey: 'aa',
  sealedPolicy: SEALED,
  wiring: 'simulated',
  companyLabel: label
});
const proposal = (id: string, extra: Partial<SealedProposal> = {}): SealedProposal => ({
  id,
  accountId: 'c1',
  status: 'open',
  createdAt: '2026-11-02T00:00:00.000Z',
  digest: 'd1'.repeat(32),
  chainId: 'c4'.repeat(32),
  approvalCount: 0,
  keyEpoch: 0,
  sealed: SEALED,
  filedBy: { publicKey: 'f0', signature: 'f1' },
  ...extra
});
const run = (extra: Partial<SealedRun> = {}): SealedRun => ({
  id: 'run_abcdefghijkl',
  accountId: 'c1',
  period: '2026-11',
  status: 'draft',
  payslips: [],
  keyEpoch: 0,
  sealed: SEALED,
  ...extra
});

const opened = async () => {
  const { sql, owner } = await freshDatabase();
  const store = await PostgresStore.open(sql);
  const scope = await aCompanyMade(store, account('c1', ACME));
  return { sql, owner, store, scope, at: store.at(scope) };
};

describe('a proposal', () => {
  it('READS BACK AS IT WAS WRITTEN, ITS ROW HOLDING ONLY WHAT THE SIGNED FILING CANNOT', async () => {
    // RED WHEN: a proposal's row keeps a field its signed filing holds, or the proposal read back differs.
    const { sql, owner, at } = await opened();
    const both = [proposal('prp_1'), proposal('prp_2', { digest: 'd2'.repeat(32), pays: 'ab', wiring: 'simulated' })];
    for (const p of both) await at.write((ops) => ops.putProposal(p, 0));
    expect(await at.read((reads) => reads.getProposal('prp_2'))).toEqual(both[1]);
    expect(await at.read((reads) => reads.listProposals())).toEqual(both);
    expect(await at.read((reads) => reads.getProposal('prp_none'))).toBeNull();
    const [row] = await owner<{ body: object }[]>`SELECT body FROM proposals WHERE id = 'prp_2'`;
    expect(Object.keys(row!.body).sort()).toEqual(['approvalCount', 'record', 'status', 'wiring']);
    const [rec] = await owner<{ body: string }[]>`SELECT body FROM proposal_filings WHERE id = 'prp_2'`;
    const kept: unknown = JSON.parse(rec!.body);
    if (typeof kept !== 'object' || kept === null) throw new Error('the filing kept is not an object');
    expect(Object.keys(kept).sort()).toEqual([
      'chainId',
      'createdAt',
      'digest',
      'filedBy',
      'id',
      'keyEpoch',
      'pays',
      'sealed'
    ]);
    expect(await writtenBy(sql)).toEqual(['simulated', 'unknown']);
  });

  it('TAKES A NEW STATUS ON THE VERSION READ, REFUSES A STALE ONE, AND NEVER CHANGES THE FILING', async () => {
    // RED WHEN: a stale status write is kept, or a write changes a proposal's signed filing.
    const { at } = await opened();
    await at.write((ops) => ops.putProposal(proposal('prp_1'), 0));
    const read = (await at.read((reads) => reads.getProposal('prp_1')))!;
    expect(
      await at.write((ops) => ops.putProposal({ ...read, status: 'approved', approvalCount: 1 }, versionOf(read)))
    ).toBe(2);
    await expect(
      at.write((ops) => ops.putProposal({ ...read, status: 'cancelled' }, versionOf(read)))
    ).rejects.toBeInstanceOf(VersionMoved);
    await expect(at.write((ops) => ops.putProposal({ ...read, chainId: 'ee'.repeat(32) }, 2))).rejects.toThrow(
      /never changes/
    );
    expect(await at.read((reads) => reads.getProposal('prp_1'))).toEqual({
      ...proposal('prp_1'),
      status: 'approved',
      approvalCount: 1
    });
  });

  it('REFUSES A SECOND LIVE PROPOSAL FOR THE SAME CHANGE BY NAME, AND TAKES THE ID IN ANOTHER COMPANY', async () => {
    // RED WHEN: two live proposals of one company carry the same digest, or an id is held apart from its company.
    const { store, at } = await opened();
    const at2 = store.at(await aCompanyMade(store, account('c2')));
    await at.write((ops) => ops.putProposal(proposal('prp_1'), 0));
    await expect(at.write((ops) => ops.putProposal(proposal('prp_2'), 0))).rejects.toThrow(
      /another live proposal of this company/
    );
    expect(await at2.write((ops) => ops.putProposal(proposal('prp_1', { accountId: 'c2' }), 0))).toBe(1);
  });

  it('NAMES THE LIVE PROPOSAL OF A CHANGE, WHATEVER CASE ITS DIGEST IS WRITTEN IN, AND NONE ONCE IT IS CLOSED', async () => {
    const { at } = await opened();
    await at.write((ops) => ops.putProposal(proposal('prp_1'), 0));
    const live = (digest: string) => at.write((ops) => ops.liveProposalForChange(digest));
    // RED WHEN: the live proposal of a change is missed for its digest's case, or a closed one is still named live.
    expect(await live('d1'.repeat(32).toUpperCase())).toBe('prp_1');
    expect(await live('d2'.repeat(32))).toBeNull();
    const read = (await at.read((reads) => reads.getProposal('prp_1')))!;
    await at.write((ops) => ops.putProposal({ ...read, status: 'cancelled' }, versionOf(read)));
    expect(await live('d1'.repeat(32))).toBeNull();
  });

  it('KEEPS THE FILING APART FROM THE RECORDS A SEAT FILES, SO NONE OF THEM CAN BLOCK IT', async () => {
    // RED WHEN: a proposal's or a run's filing is kept among the sealed records a seat files.
    const { sql, scope, at } = await opened();
    const records = (await PostgresCompanyRecords.open(sql)).under(scope);
    const wrapped = [{ signerId: 'usr_a', wrapped: { ephemeral: 'ee', ...SEALED } }];
    await records.put({
      company: 'c1',
      kind: 'proposal',
      id: 'prp_1',
      version: 1,
      keyEpoch: 0,
      sealed: SEALED,
      wrapped
    });
    await at.write((ops) => ops.putProposal(proposal('prp_1'), 0));
    await at.write((ops) => ops.putRun(run(), 0));
    expect(await at.read((reads) => reads.getProposal('prp_1'))).toEqual(proposal('prp_1'));
    expect(await records.get('run', 'run_abcdefghijkl')).toBeNull();
  });
});

describe('a run', () => {
  it("READS BACK AS IT WAS WRITTEN, EACH CHANGED FILING KEPT AS THE RECORD'S NEXT VERSION", async () => {
    // RED WHEN: a run read back differs, or a changed filing overwrites the one kept before it.
    const { owner, store, at } = await opened();
    await at.write((ops) => ops.putRun(run(), 0));
    await at.write((ops) => ops.putRun(run({ status: 'proposed', proposalIds: ['prp_1'], wiring: 'chain' }), 1));
    const proposed = run({ status: 'proposed', proposalIds: ['prp_1'], wiring: 'chain' });
    expect(await at.read((reads) => reads.getRun('run_abcdefghijkl'))).toEqual(proposed);
    expect(await at.read((reads) => reads.listRuns())).toEqual([proposed]);
    expect(await store.runsUnderLabel(ACME, '2026-11')).toEqual([proposed]);
    expect(await store.runsUnderLabel(ACME, '2026-10')).toEqual([]);
    const versions = await owner<{ version: number }[]>`SELECT version FROM run_filings ORDER BY version`;
    expect(versions.map((v) => v.version)).toEqual([1, 2]);
    const [row] = await owner<{ body: object; proposal_ids: string[] }[]>`SELECT body, proposal_ids FROM runs`;
    expect(Object.keys(row!.body).sort()).toEqual(['record', 'wiring']);
    expect(row!.proposal_ids).toEqual(['prp_1']);
  });

  it('WRITES A RAISE ONCE, ANSWERS ITS RETRY THE SAME, AND REFUSES A RAISE ON A RUN THAT MOVED', async () => {
    // RED WHEN: a raise on a moved run is written, or a retried raise is refused or written twice.
    const { at } = await opened();
    await at.write((ops) => ops.putRun(run(), 0));
    const drawn = versionOf((await at.read((reads) => reads.getRun('run_abcdefghijkl')))!);
    const raised = run({ status: 'proposed', proposalIds: ['prp_1'] });
    expect(await at.write((ops) => ops.putRaisedRunAndProposal(raised, drawn, proposal('prp_1')))).toBe(true);
    expect(await at.write((ops) => ops.putRaisedRunAndProposal(raised, drawn, proposal('prp_1')))).toBe(true);
    expect(
      await at.write((ops) =>
        ops.putRaisedRunAndProposal(
          run({ status: 'proposed', proposalIds: ['prp_2'] }),
          drawn,
          proposal('prp_2', { digest: 'd3'.repeat(32) })
        )
      )
    ).toBe(false);
    expect(await at.read((reads) => reads.getProposal('prp_2'))).toBeNull();
    expect(await at.read((reads) => reads.getRun('run_abcdefghijkl'))).toEqual(raised);
    const now = versionOf((await at.read((reads) => reads.getRun('run_abcdefghijkl')))!);
    expect(
      await at.write((ops) =>
        ops.putRaisedRunAndProposal(
          run({ status: 'proposed', proposalIds: ['prp_1'], settledAt: 'x' }),
          now,
          proposal('prp_1')
        )
      )
    ).toBe(false);
  });
});

describe('a raise refused after its run is written', () => {
  it('LEAVES THE RUN AS DRAWN AND THE REST OF THE COMMAND ABLE TO COMMIT', async () => {
    // RED WHEN: a raise whose proposal is refused keeps its run written, or takes the command's transaction with it.
    const { at } = await opened();
    await at.write((ops) => ops.putProposal(proposal('prp_9'), 0));
    await at.write((ops) => ops.putRun(run(), 0));
    const raised = run({ status: 'proposed', proposalIds: ['prp_1'] });
    const said = await at.write(async (ops) => {
      const why = await ops.putRaisedRunAndProposal(raised, 1, proposal('prp_1')).then(String, (e: Error) => e.message);
      await ops.putProposal(proposal('prp_8', { digest: 'd8'.repeat(32) }), 0);
      return why;
    });
    expect(said).toMatch(/another live proposal of this company/);
    expect(await at.read((reads) => reads.getRun('run_abcdefghijkl'))).toEqual(run());
    expect(await at.read((reads) => reads.getProposal('prp_1'))).toBeNull();
    expect(await at.read((reads) => reads.getProposal('prp_8'))).not.toBeNull();
  });

  it("READS THE RAISE'S PROPOSAL IN ITS OWN COMPANY, WHERE AN ID ANOTHER COMPANY HOLDS IS ITS OWN TO USE", async () => {
    // RED WHEN: the raise looks its proposal up across companies, or a proposal id is held apart from its company.
    const { store, at } = await opened();
    const at2 = store.at(await aCompanyMade(store, account('c2')));
    await at2.write((ops) => ops.putProposal(proposal('prp_1', { accountId: 'c2' }), 0));
    await at.write((ops) => ops.putRun(run(), 0));
    expect(
      await at.write((ops) =>
        ops.putRaisedRunAndProposal(run({ status: 'proposed', proposalIds: ['prp_1'] }), 1, proposal('prp_1'))
      )
    ).toBe(true);
    expect(await at.read((reads) => reads.getProposal('prp_1'))).toEqual(proposal('prp_1'));
    expect(await at2.read((reads) => reads.getProposal('prp_1'))).toEqual(proposal('prp_1', { accountId: 'c2' }));
  });
});

describe('an id a company already keeps', () => {
  it('REFUSES A NEW PROPOSAL OR RUN UNDER IT BY ITS OWN KEY, AND KEEPS WHAT WAS THERE', async () => {
    // RED WHEN: a new proposal or run under a kept id is written over it, or refused by anything but its own key.
    const { at } = await opened();
    await at.write((ops) => ops.putProposal(proposal('prp_1'), 0));
    const other = proposal('prp_1', { digest: 'd2'.repeat(32), chainId: 'c5'.repeat(32) });
    await expect(at.write((ops) => ops.putProposal(other, 0))).rejects.toBeInstanceOf(VersionMoved);
    expect(await at.read((reads) => reads.getProposal('prp_1'))).toEqual(proposal('prp_1'));
    await at.write((ops) => ops.putRun(run(), 0));
    await expect(at.write((ops) => ops.putRun(run({ period: '2026-12' }), 0))).rejects.toBeInstanceOf(VersionMoved);
    expect(await at.read((reads) => reads.getRun('run_abcdefghijkl'))).toEqual(run());
  });
});
