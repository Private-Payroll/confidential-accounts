/** The vault's half of a converter change: what it refuses before it asks the account, and the converter it keeps. */
import { CompactTypeBytes, persistentHash } from '@midnight-ntwrk/compact-runtime';
import { fromHex } from 'vaults-core/core/crypto.js';
import { describe, expect, it } from 'vitest';

import { pureCircuits as P, VaultChange } from '../managed/contract/index.js';
import { A, ACCOUNT_KEYS_ON_DISK, B, bytes, World, ZERO } from './a-vault-with-its-account.js';
import { change, retirePayloadOf } from './simulator.js';

const CONVERTER = bytes(0xc7);
const ANOTHER = bytes(0xc8);
/* The subject a converter change names: the hash of the converter's 32 address bytes. */
const subjectOf = (address: Uint8Array) => persistentHash(new CompactTypeBytes(32), address);

/** A change over `payload`, raised by A and approved by B under `seed`. */
const approvedChange = async (w: World, payload: Uint8Array, seed: number) => {
  const c = change(0n, seed);
  await w.sim.as(w.sim.applying(A, c)).propose(payload);
  const id = w.sim.proposalId(payload, c.salt);
  await w.sim.as(w.sim.applying(B, c)).approve(id);
  return { id, salt: c.salt };
};
const setTo = async (w: World, address: Uint8Array, seed: number) => {
  const p = await approvedChange(w, P.vaultChangePayload(VaultChange.converter, w.self, subjectOf(address)), seed);
  return w.call('setConverter', p.id, { bytes: address }, p.salt);
};

describe.skipIf(!ACCOUNT_KEYS_ON_DISK)(
  "a converter change, the vault's half [needs contracts/managed/keys; `npm run compact` builds them]",
  () => {
    it('WRITES THE CONVERTER ITS SIGNERS APPROVED, AND REPLACES IT UNDER A NEW CHANGE', async () => {
      const w = await World.make();
      await setTo(w, CONVERTER, 901);
      /* RED WHEN the field is not written, or the subject is not the hash of the converter's address bytes. */
      expect(w.ledger.converter.bytes).toEqual(CONVERTER);
      await setTo(w, ANOTHER, 902);
      expect(w.ledger.converter.bytes).toEqual(ANOTHER);
    });

    it('REFUSES AN EMPTY CONVERTER, ITS OWN ADDRESS AND ITS ACCOUNT, before the account is asked', async () => {
      const w = await World.make();
      /* RED WHEN the empty converter is taken: a change could clear the converter. */
      await expect(setTo(w, ZERO, 903)).rejects.toThrow(/a converter change must name a converter/);
      /* RED WHEN the vault's own address is taken: the converter's hash and the address's differ for the same bytes. */
      await expect(setTo(w, w.self, 904)).rejects.toThrow(/a vault cannot be its own converter/);
      /* RED WHEN the account's address is taken as the vault's converter. */
      await expect(setTo(w, fromHex(String(w.sim.address)), 905)).rejects.toThrow(
        /the company's account cannot be a vault's converter/
      );
      expect(w.ledger.converter.bytes).toEqual(ZERO);
    });

    it('REFUSES A RETIRED VAULT', async () => {
      const w = await World.make();
      const r = await approvedChange(w, retirePayloadOf(w.self), 906);
      await w.call('retire', r.id, r.salt);
      /* RED WHEN a retired vault still takes a converter. */
      await expect(setTo(w, CONVERTER, 907)).rejects.toThrow(/this vault has been retired/);
      expect(w.ledger.converter.bytes).toEqual(ZERO);
    });
  }
);

describe("a converter change, the vault's own first check", () => {
  it('REFUSES AN EMPTY CONVERTER IN THE CIRCUIT RUN ITSELF, BEFORE THE ACCOUNT IS ASKED', async () => {
    const w = await World.make();
    /* RED WHEN the empty converter is compared by reference, so the circuit's own run lets it through to the account. */
    await expect(w.call('setConverter', ZERO, { bytes: ZERO }, ZERO)).rejects.toThrow(
      /a converter change must name a converter/
    );
  });
});
