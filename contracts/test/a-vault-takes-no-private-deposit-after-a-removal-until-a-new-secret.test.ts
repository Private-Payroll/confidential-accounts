/** A signer removed after a vault's secret was made can open no later deposit: the vault refuses private deposits until
 * the signers set a new secret. */
import { describe, expect, it } from 'vitest';

import { A, ACCOUNT_KEYS_ON_DISK, B, C, NEXT_SECRET, SECRET, TOKEN_BYTES, World } from './a-vault-with-its-account.js';
import { change, removalPayloadFor } from './simulator.js';

const MONEY = { color: TOKEN_BYTES, value: 500n };

describe.skipIf(!ACCOUNT_KEYS_ON_DISK)(
  'a private deposit after a removal [needs contracts/managed/keys; `npm run compact` builds them]',
  () => {
    it('IS REFUSED UNDER THE SECRET MADE BEFORE THE REMOVAL, AND TAKEN ONCE A NEW SECRET IS SET', async () => {
      const w = await World.make([A, B, C], 2n);
      await w.setSecret(SECRET);
      await w.deposit(MONEY, 0x31n);
      const r = change(0n, 911);
      const removal = removalPayloadFor(w.sim.leafOf(C));
      await w.sim.as(w.sim.applying(A, r)).propose(removal);
      const id = w.sim.proposalId(removal, r.salt);
      await w.sim.as(B).approve(id);
      await w.sim.as(w.sim.applying(A, r)).removeSignerAndSetThreshold(w.sim.leafOf(C), 0n, id);
      const notes = w.ledger.notes.size();
      /* RED WHEN the vault takes a deposit under a secret the removed signer holds, so they can open its record. */
      await expect(w.deposit(MONEY, 0x32n)).rejects.toThrow(/a signer has left since this vault's secret was made/);
      expect(w.ledger.notes.size()).toBe(notes);
      await w.setSecret(NEXT_SECRET, undefined, 912);
      /* RED WHEN a new secret, made after the removal, does not reopen deposits. */
      await w.deposit(MONEY, 0x33n);
      expect(w.ledger.notes.size()).toBe(notes + 1n);
    });
  }
);
