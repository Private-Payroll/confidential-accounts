/** Proposals and runs on the real database: the signed filing kept as the record, the service's fields beside it. */
import { describe, expect, it } from 'vitest';

import type { SealedAccount, SealedProposal, SealedRun } from '../../core/types.js';
import { companyLabelFrom } from '../../testing/branded-ids.js';
import { freshDatabase } from '../../testing/fresh-store.js';
import { PostgresStore, VersionMoved, versionOf } from '../postgres-store.js';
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
  const { sql } = await freshDatabase();
  const store = await PostgresStore.open(sql);
  await store.createAccount(account('c1', ACME));
  return { sql, store };
};

describe('a proposal', () => {
  it('READS BACK AS IT WAS WRITTEN, ITS ROW HOLDING ONLY WHAT THE SIGNED FILING CANNOT', async () => {
    // RED WHEN: a proposal's row keeps a field its signed filing holds, or the proposal read back differs.
    const { sql, store } = await opened();
    const both = [proposal('prp_1'), proposal('prp_2', { digest: 'd2'.repeat(32), pays: 'ab', wiring: 'simulated' })];
    for (const p of both) await store.putProposal(p, 0);
    expect(await store.getProposal('prp_2')).toEqual(both[1]);
    expect(await store.listProposals('c1')).toEqual(both);
    expect(await store.getProposal('prp_none')).toBeNull();
    const [row] = await sql<{ body: object }[]>`SELECT body FROM proposals WHERE id = 'prp_2'`;
    expect(Object.keys(row!.body).sort()).toEqual(['approvalCount', 'record', 'status', 'wiring']);
    const [rec] = await sql<{ body: string }[]>`SELECT body FROM proposal_filings WHERE id = 'prp_2'`;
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
    expect(await store.writtenBy()).toEqual(['simulated', 'unknown']);
  });

  it('TAKES A NEW STATUS ON THE VERSION READ, REFUSES A STALE ONE, AND NEVER CHANGES THE FILING', async () => {
    // RED WHEN: a stale status write is kept, or a write changes a proposal's signed filing.
    const { store } = await opened();
    await store.putProposal(proposal('prp_1'), 0);
    const read = (await store.getProposal('prp_1'))!;
    expect(await store.putProposal({ ...read, status: 'approved', approvalCount: 1 }, versionOf(read))).toBe(2);
    await expect(store.putProposal({ ...read, status: 'cancelled' }, versionOf(read))).rejects.toBeInstanceOf(
      VersionMoved
    );
    await expect(store.putProposal({ ...read, chainId: 'ee'.repeat(32) }, 2)).rejects.toThrow(/never changes/);
    expect(await store.getProposal('prp_1')).toEqual({ ...proposal('prp_1'), status: 'approved', approvalCount: 1 });
  });

  it('REFUSES A SECOND LIVE PROPOSAL FOR THE SAME CHANGE, AND AN ID ANOTHER COMPANY HOLDS, EACH BY NAME', async () => {
    // RED WHEN: two live proposals of one company carry the same digest, or a refused create is answered as a version moved.
    const { store } = await opened();
    await store.createAccount(account('c2'));
    await store.putProposal(proposal('prp_1'), 0);
    await expect(store.putProposal(proposal('prp_2'), 0)).rejects.toThrow(/another live proposal of this company/);
    await expect(store.putProposal(proposal('prp_1', { accountId: 'c2' }), 0)).rejects.toThrow(/id is already taken/);
  });

  it('NAMES THE LIVE PROPOSAL OF A CHANGE, WHATEVER CASE ITS DIGEST IS WRITTEN IN, AND NONE ONCE IT IS CLOSED', async () => {
    const { store } = await opened();
    await store.putProposal(proposal('prp_1'), 0);
    const live = (digest: string) => store.inCompany('c1', (ops) => ops.liveProposalForChange(digest));
    // RED WHEN: the live proposal of a change is missed for its digest's case, or a closed one is still named live.
    expect(await live('d1'.repeat(32).toUpperCase())).toBe('prp_1');
    expect(await live('d2'.repeat(32))).toBeNull();
    const read = (await store.getProposal('prp_1'))!;
    await store.putProposal({ ...read, status: 'cancelled' }, versionOf(read));
    expect(await live('d1'.repeat(32))).toBeNull();
  });

  it('KEEPS THE FILING APART FROM THE RECORDS A SEAT FILES, SO NONE OF THEM CAN BLOCK IT', async () => {
    // RED WHEN: a proposal's or a run's filing is kept among the sealed records a seat files.
    const { sql, store } = await opened();
    const records = await PostgresCompanyRecords.open(sql);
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
    await store.putProposal(proposal('prp_1'), 0);
    await store.putRun(run(), 0);
    expect(await store.getProposal('prp_1')).toEqual(proposal('prp_1'));
    expect(await records.get('c1', 'run', 'run_abcdefghijkl')).toBeNull();
  });
});

describe('a run', () => {
  it("READS BACK AS IT WAS WRITTEN, EACH CHANGED FILING KEPT AS THE RECORD'S NEXT VERSION", async () => {
    // RED WHEN: a run read back differs, or a changed filing overwrites the one kept before it.
    const { sql, store } = await opened();
    await store.putRun(run(), 0);
    await store.putRun(run({ status: 'proposed', proposalIds: ['prp_1'], wiring: 'chain' }), 1);
    const proposed = run({ status: 'proposed', proposalIds: ['prp_1'], wiring: 'chain' });
    expect(await store.getRun('run_abcdefghijkl')).toEqual(proposed);
    expect(await store.listRuns('c1')).toEqual([proposed]);
    expect(await store.runsOfLabelFor(ACME, '2026-11')).toEqual([proposed]);
    expect(await store.runsOfLabelFor(ACME, '2026-10')).toEqual([]);
    const versions = await sql<{ version: number }[]>`SELECT version FROM run_filings ORDER BY version`;
    expect(versions.map((v) => v.version)).toEqual([1, 2]);
    const [row] = await sql<{ body: object; proposal_ids: string[] }[]>`SELECT body, proposal_ids FROM runs`;
    expect(Object.keys(row!.body).sort()).toEqual(['record', 'wiring']);
    expect(row!.proposal_ids).toEqual(['prp_1']);
  });

  it('WRITES A RAISE ONCE, ANSWERS ITS RETRY THE SAME, AND REFUSES A RAISE ON A RUN THAT MOVED', async () => {
    // RED WHEN: a raise on a moved run is written, or a retried raise is refused or written twice.
    const { store } = await opened();
    await store.putRun(run(), 0);
    const drawn = versionOf((await store.getRun('run_abcdefghijkl'))!);
    const raised = run({ status: 'proposed', proposalIds: ['prp_1'] });
    expect(await store.putRaisedRunAndProposal(raised, drawn, proposal('prp_1'))).toBe(true);
    expect(await store.putRaisedRunAndProposal(raised, drawn, proposal('prp_1'))).toBe(true);
    expect(
      await store.putRaisedRunAndProposal(
        run({ status: 'proposed', proposalIds: ['prp_2'] }),
        drawn,
        proposal('prp_2', { digest: 'd3'.repeat(32) })
      )
    ).toBe(false);
    expect(await store.getProposal('prp_2')).toBeNull();
    expect(await store.getRun('run_abcdefghijkl')).toEqual(raised);
    const now = versionOf((await store.getRun('run_abcdefghijkl'))!);
    expect(
      await store.putRaisedRunAndProposal(
        run({ status: 'proposed', proposalIds: ['prp_1'], settledAt: 'x' }),
        now,
        proposal('prp_1')
      )
    ).toBe(false);
  });
});

describe('a raise refused after its run is written', () => {
  it('LEAVES THE RUN AS DRAWN AND THE REST OF THE COMMAND ABLE TO COMMIT', async () => {
    // RED WHEN: a raise whose proposal is refused keeps its run written, or takes the command's transaction with it.
    const { store } = await opened();
    await store.putProposal(proposal('prp_9'), 0);
    await store.putRun(run(), 0);
    const raised = run({ status: 'proposed', proposalIds: ['prp_1'] });
    const said = await store.inCompany('c1', async (ops) => {
      const why = await ops.putRaisedRunAndProposal(raised, 1, proposal('prp_1')).then(String, (e: Error) => e.message);
      await ops.putProposal(proposal('prp_8', { digest: 'd8'.repeat(32) }), 0);
      return why;
    });
    expect(said).toMatch(/another live proposal of this company/);
    expect(await store.getRun('run_abcdefghijkl')).toEqual(run());
    expect(await store.getProposal('prp_1')).toBeNull();
    expect(await store.getProposal('prp_8')).not.toBeNull();
  });

  it("READS THE RAISE'S PROPOSAL IN ITS OWN COMPANY, AND NAMES AN ID ANOTHER COMPANY HOLDS", async () => {
    // RED WHEN: the raise looks its proposal up across companies, or answers another company's id as nothing written.
    const { store } = await opened();
    await store.createAccount(account('c2'));
    await store.putProposal(proposal('prp_1', { accountId: 'c2' }), 0);
    await store.putRun(run(), 0);
    await expect(
      store.putRaisedRunAndProposal(run({ status: 'proposed', proposalIds: ['prp_1'] }), 1, proposal('prp_1'))
    ).rejects.toThrow(/id is already taken/);
    expect(await store.getRun('run_abcdefghijkl')).toEqual(run());
  });
});
