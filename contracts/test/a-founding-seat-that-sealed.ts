/** A company whose founding seat sealed epoch 0's pay key to itself, and that seat leaving the account afterwards. */
import { toHex } from 'vaults-core/core/crypto.js';
import { sealingKeyPairOf, sealPayKeyTo } from 'vaults-core/midnight/on-chain-seal.js';

import { pureCircuits } from '../managed/contract/index.js';
import type { AccountPrivateState } from '../src/witnesses.js';
import { A_RETIREMENT, AccountSimulator, change, PAY_RECORD_KEY, removalPayloadFor } from './simulator.js';

/** The founding seat's own sealing key, made as its wallet makes one. */
export const FOUNDING_SEALING_KEY = sealingKeyPairOf(new Uint8Array(32).fill(7)).publicKey;

/** A live account of `devices`, two approving, whose founder `devices[0]` published `sealingKey` and wrapped to itself. */
export async function foundedAndSealed(
  devices: AccountPrivateState[],
  sealingKey: Uint8Array = FOUNDING_SEALING_KEY
): Promise<AccountSimulator> {
  const sim = await AccountSimulator.liveAccount(devices, 2n);
  const founder = devices[0]!;
  const leaf = sim.leafOf(founder);
  const wrap = sealPayKeyTo({
    account: sim.address.toLowerCase(),
    seat: toHex(leaf),
    key: toHex(PAY_RECORD_KEY),
    sealingKey: FOUNDING_SEALING_KEY
  });
  await sim.as(founder).sealToSeat({ sealingKey, recipient: leaf, wrap });
  return sim;
}

/** Takes `leaving` off the account, removed, or reseated to `next` when one is given; `by` raises and `approver` approves. */
export async function seatLeaves(
  sim: AccountSimulator,
  leaving: AccountPrivateState,
  [by, approver]: readonly [AccountPrivateState, AccountPrivateState],
  next?: AccountPrivateState
): Promise<void> {
  const old = sim.leafOf(leaving);
  const c = change(0n, 81);
  const payload =
    next === undefined ? removalPayloadFor(old) : pureCircuits.reseatPayload(old, sim.leafOf(next), A_RETIREMENT);
  await sim.as(sim.applying(by, c)).propose(payload);
  const id = sim.proposalId(payload, c.salt);
  await sim.as(sim.applying(approver, c)).approve(id);
  const carrier = sim.as(sim.applying(by, c));
  await (next === undefined ? carrier.removeSigner(old, id) : carrier.reseatSigner(old, sim.leafOf(next), id));
}
