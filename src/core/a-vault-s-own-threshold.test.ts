/**
 * A vault's own threshold decides its rounds and the account's threshold decides every governance round, on `SimulatedLedger` in this process (not a chain).
 */
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import { openAccount } from 'vaults-core/core/account.js';
import { NO_ASSET } from 'vaults-core/core/assets.js';
import type { Hex } from 'vaults-core/core/crypto.js';
import { commit, newBlinding } from 'vaults-core/core/crypto.js';
import { SimulatedCommitments, SimulatedLedger } from 'vaults-core/core/ledger.js';
import { NO_RETIREMENT } from 'vaults-core/midnight/retirement-digest.js';
import { TEST_TOKEN } from 'vaults-core/testing/assets.js';
import { describe, expect, it } from 'vitest';

import { freshStore } from '../testing/fresh-store.js';
import { AccountService, type CreatedAccount } from './account-service.js';
/** The `i`th of `xs`, refusing an index the list does not have. */
const at = <T>(xs: readonly T[], i: number): T => {
  const x = xs[i];
  if (x === undefined) throw new Error(`no entry ${i} in a list of ${xs.length}`);
  return x;
};

/** Ada, Blake and Cleo. Threshold 3 of 3, so the account's number is not 2. */
const THREE = [
  { name: 'Ada', role: 'admin' as const },
  { name: 'Blake', role: 'approver' as const },
  { name: 'Cleo', role: 'approver' as const }
];

/** A vault that exists only as an address: neither the thresholds map nor a proposal's identity asks whether anything is deployed there. */
const FAST: Hex = 'a1'.repeat(32);

async function harness() {
  const store = await freshStore();
  const ledger = new SimulatedLedger(SimulatedCommitments);
  const accounts = new AccountService(store, ledger, SimulatedCommitments);
  return { store, ledger, accounts };
}

/** A run, the only round that may name a vault, with a fresh root per call so two runs in one test do not collide on an id. */
let runNonce = 0;

const aRunAt = (vault: Hex) => ({
  root: (runNonce = (runNonce % 254) + 1).toString(16).padStart(2, '0').repeat(32),
  payees: 1n,
  opensAt: 1_800_000_000n,
  closesAt: 1_800_003_600n,
  vault
});

/** A 3-of-N account. */
async function openAccountAt3(h: Awaited<ReturnType<typeof harness>>) {
  return h.accounts.create('Acme', THREE, 3, undefined, drawCompanyLabel());
}

/** Gives `FAST` a threshold of 2 on an account whose own threshold is 3, through a governed round all three signers approve. */
async function giveFastItsOwnThreshold(
  h: Awaited<ReturnType<typeof harness>>,
  { account, viewingKey, scope }: CreatedAccount
) {
  const opened = openAccount(await h.accounts.require(scope), viewingKey);
  const refs = opened.signers.map((s) => ({ signerId: s.id, leaf: s.leafCommitment! }));
  const payloadHash = SimulatedCommitments.vaultThresholdPayload(FAST, 2);
  const change = { asset: NO_ASSET, amount: 0n, batchDigest: commit('', ''), salt: newBlinding() };
  const noVault = SimulatedCommitments.noVault();
  await h.ledger.propose(account.id, payloadHash, change, at(refs, 0), noVault);
  const id = SimulatedCommitments.proposalId(payloadHash, change.salt, noVault);
  for (const i of [1, 2]) await h.ledger.approve(account.id, id, at(refs, i));
  await h.ledger.setVaultThreshold(account.id, FAST, 2, id, at(refs, 0));
}

describe("the bar is the vault's own, and absence inherits the account's", () => {
  it('publishes the exception on the boundary, and only the exception', async () => {
    // RED WHEN the boundary publishes a row per vault rather than the one exception set: a copied account number goes stale when it moves.
    const h = await harness();
    const c = await openAccountAt3(h);
    const { account } = c;

    const before = (await h.accounts.ledgerStatus(account.id))!;
    expect(before.vaultThresholds).toEqual([]);
    expect(before.threshold).toBe(3);

    await giveFastItsOwnThreshold(h, c);

    const after = (await h.accounts.ledgerStatus(account.id))!;
    expect(after.vaultThresholds).toEqual([{ vault: FAST, threshold: 2 }]);
    // The account's own number is untouched by a vault's. Two rules, one state.
    expect(after.threshold).toBe(3);
  });
});

/**
 * A governance round is judged by the account's threshold and never by a vault's, driven on the ledger directly since every service door names no vault; each case ends with its positive control.
 */
describe("a governance round is judged by the ACCOUNT's threshold, never a vault's", () => {
  /** Raises through the ledger a run round carrying a real vault, so `requireApproved` is handed a proposal whose vault has its own bar. */
  async function runRoundNaming(
    h: Awaited<ReturnType<typeof harness>>,
    { account, viewingKey, scope }: CreatedAccount,
    vault: Hex
  ) {
    const opened = openAccount(await h.accounts.require(scope), viewingKey);
    const refs = opened.signers.map((s) => ({ signerId: s.id, leaf: s.leafCommitment! }));
    const change = {
      asset: TEST_TOKEN,
      amount: 0n,
      batchDigest: 'cd'.repeat(32),
      salt: 'ef'.repeat(32)
    };
    const raised = await h.ledger.proposeRun(account.id, aRunAt(vault), change, at(refs, 0));
    return { id: raised.proposalId, refs };
  }

  /** The governance round the contract allows: `noVault()`, named out loud. */
  async function governanceRound(
    h: Awaited<ReturnType<typeof harness>>,
    { account, viewingKey, scope }: CreatedAccount,
    payloadHash: Hex
  ) {
    const opened = openAccount(await h.accounts.require(scope), viewingKey);
    const refs = opened.signers.map((s) => ({ signerId: s.id, leaf: s.leafCommitment! }));
    const change = {
      asset: TEST_TOKEN,
      amount: 0n,
      batchDigest: 'cd'.repeat(32),
      salt: 'ef'.repeat(32)
    };
    const noVault = SimulatedCommitments.noVault();
    await h.ledger.propose(account.id, payloadHash, change, at(refs, 0), noVault);
    return { id: SimulatedCommitments.proposalId(payloadHash, change.salt, noVault), refs };
  }

  it('refuses a setThreshold round that has only met the vault it names', async () => {
    // The recovery path: under a vault-aware bar two of three signatures would move the account's threshold. The third
    // approval proves the refusal moved from the threshold gate to the payload check (this proposal is a run).
    const h = await harness();
    const c = await openAccountAt3(h);
    const { account } = c;
    await giveFastItsOwnThreshold(h, c);

    const { id, refs } = await runRoundNaming(h, c, FAST);

    await h.ledger.approve(account.id, id, at(refs, 1));

    /* The vault's bar is met and the account's is not. The account's is the one. */
    await expect(h.ledger.setThreshold(account.id, 1, id, at(refs, 0))).rejects.toThrow(
      /not enough approvals yet: 2 of 3/
    );
    expect((await h.ledger.status(account.id))!.threshold).toBe(3);

    await h.ledger.approve(account.id, id, at(refs, 2));
    await expect(h.ledger.setThreshold(account.id, 1, id, at(refs, 0))).rejects.toThrow(
      /that proposal is not for this threshold/
    );
    expect((await h.ledger.status(account.id))!.threshold).toBe(3);
  });

  it("refuses to lower a vault's bar on the authority of that same lowered bar", async () => {
    // RED WHEN a vault's own lowered bar can lower it further: from 1, one signature would move it thereafter.
    const h = await harness();
    const c = await openAccountAt3(h);
    const { account } = c;
    await giveFastItsOwnThreshold(h, c);

    const { id, refs } = await runRoundNaming(h, c, FAST);

    await h.ledger.approve(account.id, id, at(refs, 1));

    await expect(h.ledger.setVaultThreshold(account.id, FAST, 1, id, at(refs, 0))).rejects.toThrow(
      /not enough approvals yet: 2 of 3/
    );
    expect((await h.ledger.status(account.id))!.vaultThresholds).toEqual([{ vault: FAST, threshold: 2 }]);

    // The positive control: at three the threshold gate is passed and the refusal becomes the payload's; `FAST` is untouched.
    await h.ledger.approve(account.id, id, at(refs, 2));
    await expect(h.ledger.setVaultThreshold(account.id, FAST, 1, id, at(refs, 0))).rejects.toThrow(
      /that proposal does not authorise this vault threshold/
    );
    expect((await h.ledger.status(account.id))!.vaultThresholds).toEqual([{ vault: FAST, threshold: 2 }]);
  });

  it("judges a round naming a vault whose bar is HIGHER by the account's lower one", async () => {
    // `FAST` above the account (5 against 3), so a bar that takes the stricter of the two is told apart from one that
    // does not look the vault up; the ledger puts no upper bound on a vault's threshold.
    const h = await harness();
    const c = await openAccountAt3(h);
    const { account } = c;

    const seat = SimulatedCommitments.vaultThresholdPayload(FAST, 5);
    const seatRound = await governanceRound(h, c, seat);
    for (const r of seatRound.refs.slice(1)) await h.ledger.approve(account.id, seatRound.id, r);
    await h.ledger.setVaultThreshold(account.id, FAST, 5, seatRound.id, at(seatRound.refs, 0));
    expect((await h.ledger.status(account.id))!.vaultThresholds).toEqual([{ vault: FAST, threshold: 5 }]);

    const { id, refs } = await runRoundNaming(h, c, FAST);
    await h.ledger.approve(account.id, id, at(refs, 1));

    // Two is short of the account's three, and the message names three, not five.
    await expect(h.ledger.setThreshold(account.id, 2, id, at(refs, 0))).rejects.toThrow(
      /not enough approvals yet: 2 of 3/
    );

    // Three passes the gate, which a stricter-of-the-two bar would not.
    await h.ledger.approve(account.id, id, at(refs, 2));
    await expect(h.ledger.setThreshold(account.id, 2, id, at(refs, 0))).rejects.toThrow(
      /that proposal is not for this threshold/
    );
    expect((await h.ledger.status(account.id))!.threshold).toBe(3);
  });

  it('judges a GOVERNANCE round by the account, with the SENTINEL seated in the map', async () => {
    // The sentinel `noVault()` can be a live key in the map: seated at 1 on an account of 3, a bar that looks a governance
    // round's vault up finds 1. The positive control here is a real success, the payload being the threshold's.
    const h = await harness();
    const c = await openAccountAt3(h);
    const { account } = c;
    const NONE = SimulatedCommitments.noVault();

    const seat = SimulatedCommitments.vaultThresholdPayload(NONE, 1);
    const seatRound = await governanceRound(h, c, seat);
    for (const r of seatRound.refs.slice(1)) await h.ledger.approve(account.id, seatRound.id, r);
    await h.ledger.setVaultThreshold(account.id, NONE, 1, seatRound.id, at(seatRound.refs, 0));
    expect((await h.ledger.status(account.id))!.vaultThresholds).toEqual([{ vault: NONE, threshold: 1 }]);

    const payload = SimulatedCommitments.signerThresholdPayload(2);
    const { id, refs } = await governanceRound(h, c, payload);

    // The raise's own approval meets the sentinel's bar of 1, not the account's three, and the account's is the one.
    await expect(h.ledger.setThreshold(account.id, 2, id, at(refs, 0))).rejects.toThrow(
      /not enough approvals yet: 1 of 3/
    );
    expect((await h.ledger.status(account.id))!.threshold).toBe(3);

    await h.ledger.approve(account.id, id, at(refs, 1));
    await h.ledger.approve(account.id, id, at(refs, 2));
    await h.ledger.setThreshold(account.id, 2, id, at(refs, 0));
    expect((await h.ledger.status(account.id))!.threshold).toBe(2);
  });

  it('refuses a removeSigner round that has only met the vault it names', async () => {
    // `removeSigner`, the recovery path with the worst consequence (a seat removed for good), shares the same bar; same shape as above.
    const h = await harness();
    const c = await openAccountAt3(h);
    const { account } = c;
    await giveFastItsOwnThreshold(h, c);

    const { id, refs } = await runRoundNaming(h, c, FAST);
    const doomed = at(refs, 2).leaf;
    const before = (await h.ledger.status(account.id))!.signerCount;

    await h.ledger.approve(account.id, id, at(refs, 1));

    /* `FAST`'s bar is met at 2. The account's is 3, and the account's is the one. */
    await expect(h.ledger.removeSigner(account.id, doomed, NO_RETIREMENT, id, at(refs, 0))).rejects.toThrow(
      /not enough approvals yet: 2 of 3/
    );
    expect((await h.ledger.status(account.id))!.signerCount).toBe(before);

    await h.ledger.approve(account.id, id, at(refs, 2));
    await expect(h.ledger.removeSigner(account.id, doomed, NO_RETIREMENT, id, at(refs, 0))).rejects.toThrow(
      /that proposal is not for this removal/
    );
    expect((await h.ledger.status(account.id))!.signerCount).toBe(before);
  });
});
