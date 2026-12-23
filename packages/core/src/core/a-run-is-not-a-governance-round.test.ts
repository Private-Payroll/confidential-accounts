/** The ledger the product runs on raises a payroll run apart from a governance round, and refuses runs nobody could pay. */
import { describe, expect, it } from 'vitest';

import { type Hex, randomBytes, toHex } from './crypto.js';
import { type RunProposal, type SignerRef, SimulatedCommitments, SimulatedLedger, type StateChange } from './ledger.js';

const ROOT: Hex = 'ab'.repeat(32);
const VAULT: Hex = 'a1'.repeat(32);
const OPENS = 1_800_000_000n;
const CLOSES = 1_800_604_800n;

const run = (over: Partial<RunProposal> = {}): RunProposal => ({
  root: ROOT,
  payees: 3n,
  opensAt: OPENS,
  closesAt: CLOSES,
  vault: VAULT,
  ...over
});

const change = (): StateChange => ({
  asset: 'GBP',
  amount: 300_00n,
  batchDigest: toHex(randomBytes(32)),
  salt: toHex(randomBytes(32))
});

/** An account on the ledger, with one seat and a threshold of one. */
const anAccount = async () => {
  const ledger = new SimulatedLedger(SimulatedCommitments);
  const signingSecret = toHex(randomBytes(32));
  const blinding = toHex(randomBytes(32));
  const leaf = SimulatedCommitments.signerLeaf(SimulatedCommitments.signerPublicKey(signingSecret), blinding);
  const by: SignerRef = { signerId: 'sig_1', leaf };
  await ledger.open('acct', {
    signerLeaves: [leaf],
    threshold: 1,
    assetBlinding: toHex(randomBytes(32)),
    sealedState: { keyEpoch: 0, sealed: { iv: '', tag: '', body: '' } }
  });
  return { ledger, by };
};

describe('the boundary raises a run, and a run carries a window', () => {
  it('THE DISTINCTION: a run gets a window row, a governance round gets none', async () => {
    const { ledger, by } = await anAccount();

    const c = change();
    const raised = await ledger.proposeRun('acct', run(), c, by);
    expect(ledger.runWindowOf('acct', raised.proposalId)).toEqual({ opensAt: OPENS, closesAt: CLOSES });

    /* The governance door on the same account: on chain only the run branch writes a window. */
    const g = change();
    const payload = toHex(randomBytes(32));
    await ledger.propose('acct', payload, g, by, SimulatedCommitments.noVault());
    const governanceId = SimulatedCommitments.proposalId(payload, g.salt, SimulatedCommitments.noVault());
    expect(ledger.runWindowOf('acct', governanceId)).toBeUndefined();
  });

  it('the id is folded from the run payload, not from an opaque hash', async () => {
    const { ledger, by } = await anAccount();
    const c = change();
    const raised = await ledger.proposeRun('acct', run(), c, by);

    /* Derived from the scheme independently: `recordPayment` recomputes the id from the run's four parts. */
    expect(raised.proposalId).toBe(
      SimulatedCommitments.proposalId(SimulatedCommitments.runPayload(ROOT, 3n, OPENS, CLOSES), c.salt, VAULT)
    );
  });

  it('the window comes off with the proposal when it is cancelled', async () => {
    const { ledger, by } = await anAccount();
    const raised = await ledger.proposeRun('acct', run(), change(), by);
    await ledger.cancel('acct', raised.proposalId, by);
    /* A window outliving its proposal would call a closed id a run. */
    expect(ledger.runWindowOf('acct', raised.proposalId)).toBeUndefined();
  });

  /** Each would be a run approved and then never paid; two mirror the contract's own asserts. */
  it.each([
    ['a run with no payees', { payees: 0n }, /at least one payee/],
    ['a backwards window', { opensAt: CLOSES, closesAt: OPENS }, /no payment could ever fall inside it/],
    ['a window in milliseconds', { closesAt: CLOSES * 1000n }, /not a time in seconds/],
    ['the no-vault sentinel', { vault: SimulatedCommitments.noVault() }, /must name the vault/]
  ])('refuses %s before anything is raised', async (_what, over, message) => {
    const { ledger, by } = await anAccount();
    await expect(ledger.proposeRun('acct', run(over), change(), by)).rejects.toThrow(message);
  });

  it('refuses a governance round that names a vault', async () => {
    /* RED WHEN a governance round may name a vault, minting a run's id with no window. */
    const { ledger, by } = await anAccount();
    await expect(ledger.propose('acct', toHex(randomBytes(32)), change(), by, VAULT)).rejects.toThrow(
      /a governance round cannot name a vault/
    );
  });
});
