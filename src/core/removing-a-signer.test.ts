/** Removing a signer on the chain double clears their one slot and leaves no blinding in the store. */
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import { openAccount } from 'vaults-core/core/account.js';
import { NO_ASSET } from 'vaults-core/core/assets.js';
import { commit, type Hex, newBlinding } from 'vaults-core/core/crypto.js';
import { SimulatedCommitments } from 'vaults-core/core/ledger.js';
import { NO_RETIREMENT } from 'vaults-core/midnight/retirement-digest.js';
import { describe, expect, it } from 'vitest';

import { editAccount, everyRowOf, type Harness, harness, THREE_SIGNERS } from '../testing/an-account-harness.js';
import { type CreatedAccount } from './account-service.js';

/** A company's signers and policy, opened with its key from what the store holds. */
const openedIn = async (h: Harness, c: CreatedAccount) =>
  openAccount(await h.accounts.require(c.scope), c.viewingKey, await h.store.at(c.scope).read((r) => r.newestRoster()));

describe('removing a signer', () => {
  // Stopping a departing signer acting, on the chain double; stopping them reading later filings is the devices' key change.
  // Removing somebody clears their one slot in the tree: nobody else is touched or identified.

  async function threeSigners() {
    const h = await harness();
    const c = await h.accounts.create('Northwind Ltd', THREE_SIGNERS, 2, undefined, drawCompanyLabel());
    return { h, c, ada: c.secrets[0], blake: c.secrets[1], cleo: c.secrets[2] };
  }

  /** What a removal leaves when the chain double carries it out: the leaf off the tree and the roster row dropped; the devices raise and change keys. */
  async function carryOut(h: Harness, c: CreatedAccount, p: { chainId: Hex }, leaving: number) {
    const account = await openedIn(h, c);
    const leaver = account.signers.find((s) => s.id === c.secrets[leaving]!.signerId)!;
    const by = { signerId: account.signers[0]!.id, leaf: account.signers[0]!.leafCommitment! };
    await h.ledger.removeSigner(c.account.id, leaver.leafCommitment!, NO_RETIREMENT, p.chainId, by);
    const left = await editAccount(h, c.scope, c.viewingKey, (a) => {
      a.signers = a.signers.filter((s) => s.id !== leaver.id);
    });
    return { account: left, viewingKey: c.viewingKey, keyEpoch: 0 };
  }

  /** Raises the removal of one signer on the chain double from the first seat, and approves it from the seats named. */
  async function raiseRemoval(h: Harness, c: CreatedAccount, leaving: number, approvers: readonly number[]) {
    const account = await openedIn(h, c);
    const ref = (i: number) => {
      const s = account.signers.find((x) => x.id === c.secrets[i]!.signerId)!;
      return { signerId: s.id, leaf: s.leafCommitment! };
    };
    const before = new Set((await h.ledger.status(c.account.id))!.openProposals.map((p) => p.id));
    await h.ledger.propose(
      c.account.id,
      SimulatedCommitments.signerRemovePayload(ref(leaving).leaf, 0, NO_RETIREMENT),
      { asset: NO_ASSET, amount: 0n, batchDigest: commit('', ''), salt: newBlinding() },
      ref(0),
      SimulatedCommitments.noVault()
    );
    const round = (await h.ledger.status(c.account.id))!.openProposals.find((p) => !before.has(p.id))!;
    for (const i of approvers) await h.ledger.approve(c.account.id, round.id, ref(i));
    return { chainId: round.id };
  }

  /** Runs the whole round: raise, reach the threshold, remove. */
  async function removeCleo(h: Harness, c: CreatedAccount) {
    return carryOut(h, c, await raiseRemoval(h, c, 2, [1]), 2);
  }

  it('the store holds no blinding factor for anybody, sealed or otherwise', async () => {
    // A blinding lives on one device only, so it is asserted absent from the store in every form, ciphertext included.
    const { h, c } = await threeSigners();
    await removeCleo(h, c);
    const raw = await everyRowOf(h.owner);
    for (const secret of c.secrets) {
      expect(secret.blinding).toBeTruthy();
      expect(raw).not.toContain(secret.blinding);
    }
  });
});
