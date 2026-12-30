/** A payment out of a vault, private or public, and a merge of its notes, built and proved in the vault worker on the chain
 * at one block, and whether such a payment is made. */
import { fromBase64, toBase64 } from 'vaults-core/core/base64-bytes.js';
import { bytesOf, toHex } from 'vaults-core/core/crypto.js';
import { payoutChainFromWire } from 'vaults-core/midnight/one-block-read.js';

import type { VaultBuilderDeps } from './vault-builder.js';
import type { LineAtABlock } from './vault-payout-asks.js';
import { buildMerge, buildPayout, buildPublicPayout } from './vault-payout-builder.js';
import type { VaultAnswer, VaultAsk } from './vault-worker-client.js';
import type { WorkerDeps } from './vault-worker-deps.js';

/** Whether the account records a line as paid and which notes the vault holds, off the states given. */
const lineAtABlock = (d: WorkerDeps, ask: Extract<VaultAsk, { ask: 'line-at-a-block' }>): LineAtABlock => {
  const stateOf = (state: string) => d.runtimeState.deserialize(fromBase64(state)).data;
  const { movements } = d.accountLedger(stateOf(ask.accountState));
  const leaf = bytesOf('line', ask.leaf);
  return {
    paid: movements.member(d.accountPure.paidMovementOf(leaf)),
    notes: [...d.vault.ledger(stateOf(ask.vaultState)).notes].map(toHex)
  };
};

/** The asks that pay out of a vault; any other ask is answered elsewhere, so this gives undefined. */
export const payoutsAnswered = async (
  d: WorkerDeps,
  withNetwork: VaultBuilderDeps,
  ask: VaultAsk
): Promise<VaultAnswer | undefined> => {
  switch (ask.ask) {
    case 'payout': {
      const built = await buildPayout(withNetwork, {
        vault: ask.vault,
        account: ask.account,
        order: ask.order,
        payment: ask.payment,
        note: ask.note,
        events: ask.events,
        ...(ask.further === undefined ? {} : { further: ask.further }),
        secret: ask.secret,
        chain: payoutChainFromWire(ask.chain),
        ...(ask.prover === undefined ? {} : { prover: ask.prover })
      });
      return {
        id: ask.id,
        ok: true,
        ask: 'payout',
        tx: toBase64(built.proven),
        spent: built.spent,
        change: built.change
      };
    }
    case 'merge': {
      const built = await buildMerge(withNetwork, {
        vault: ask.vault,
        notes: ask.notes,
        secret: ask.secret,
        chain: payoutChainFromWire(ask.chain)
      });
      return { id: ask.id, ok: true, ask: 'merge', tx: toBase64(built.proven), spent: built.spent, kept: built.kept };
    }
    case 'payout-publicly': {
      const built = await buildPublicPayout(withNetwork, {
        vault: ask.vault,
        account: ask.account,
        order: ask.order,
        payment: ask.payment,
        chain: payoutChainFromWire(ask.chain),
        ...(ask.prover === undefined ? {} : { prover: ask.prover })
      });
      return { id: ask.id, ok: true, ask: 'payout-publicly', tx: toBase64(built.proven) };
    }
    case 'line-at-a-block':
      return { id: ask.id, ok: true, ask: 'line-at-a-block', ...lineAtABlock(d, ask) };
    default:
      return undefined;
  }
};
