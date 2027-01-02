/** What a fee payer hands back is the call byte for byte, its proof with it, and only a fee beside it. */
import { readFileSync } from 'node:fs';

import * as L from '@midnightntwrk/ledger-v9';
import { finishedFrom, withItsFeeAdded } from 'vaults-core/testing/a-call-with-only-its-fee-added.test-support.js';
import { describe, expect, it } from 'vitest';

import { onlyTheFeeAddedRefusal } from './a-sponsored-call-held-to-its-fee-only.js';

const proven = (): Uint8Array =>
  Uint8Array.from(
    Buffer.from(
      readFileSync(
        new URL('../../../../packages/core/src/testing/a-proven-call-to-the-registrys-put.hex', import.meta.url),
        'utf8'
      ).trim(),
      'hex'
    )
  );
type Proven = L.Transaction<L.SignatureEnabled, L.Proof, L.PreBinding>;
const read = (raw: Uint8Array): Proven => L.Transaction.deserialize('signature', 'proof', 'pre-binding', raw);

const theCallIn = (tx: Proven): L.ContractCall<L.Proof> => {
  const call = [...(tx.intents?.values() ?? [])].flatMap((i) => i.actions).find((a) => a instanceof L.ContractCall);
  if (call === undefined) throw new Error('the recorded transaction holds no call');
  return call;
};

/** The same transaction with twenty bytes in the middle of its proof turned over, which every other check still passes. */
const withItsProofSpoilt = (raw: Uint8Array): Uint8Array => {
  const proof = theCallIn(read(raw)).proof.serialize();
  const inner = Buffer.from(proof.subarray(Math.floor(proof.length / 2), Math.floor(proof.length / 2) + 20));
  const at = Buffer.from(raw).indexOf(inner);
  if (at < 0) throw new Error('the proof was not found in the transaction');
  return raw.map((byte, i) => (i >= at && i < at + inner.length ? byte ^ 0xff : byte));
};

describe('WHAT A FEE PAYER HANDS BACK', () => {
  it('a call whose proof was changed is another call, though it is named and written the same', () => {
    const raw = proven();
    const call = read(raw);
    const spoilt = read(withItsProofSpoilt(raw));
    expect(spoilt.identifiers()).toEqual(call.identifiers());
    expect(theCallIn(spoilt).toString(false)).toBe(theCallIn(call).toString(false));
    /* RED WHEN: the proof is not compared, so the network's refusal of a spoilt copy is taken for one of the call itself. */
    expect(onlyTheFeeAddedRefusal(call, spoilt)).toBe('it changes the call itself');
    expect(onlyTheFeeAddedRefusal(call, read(raw))).toBe('it adds nothing to pay the fee');
  });

  it("a contract's deploy, which carries no proof, comes back with only its fee", () => {
    const intent = L.Intent.new(new Date(3_600_000)).addDeploy(new L.ContractDeploy(new L.ContractState()));
    const deploy = L.Transaction.fromParts('undeployed', undefined, undefined, intent);
    const bound = finishedFrom(deploy.bind().serialize());
    /* RED WHEN: every action is asked for a proof, so nobody can pay for a company's or a vault's creation. */
    expect(onlyTheFeeAddedRefusal(bound, withItsFeeAdded(bound))).toBeNull();
  });
});
