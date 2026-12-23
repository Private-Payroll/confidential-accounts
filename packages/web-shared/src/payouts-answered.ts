/**
 * **A PAYMENT OUT OF A VAULT, BUILT AND PROVED IN THE VAULT WORKER**: a private payment, a merge of the vault's
 * notes, and a public payment, each built on the chain's state at one block as the page read it.
 */
import { toBase64 } from 'vaults-core/core/base64-bytes.js';
import { payoutChainFromWire } from 'vaults-core/midnight/one-block-read.js';

import type { VaultBuilderDeps } from './vault-builder.js';
import { buildMerge, buildPayout, buildPublicPayout } from './vault-payout-builder.js';
import type { VaultAnswer, VaultAsk } from './vault-worker-client.js';
import type { WorkerDeps } from './vault-worker-deps.js';

/** The asks that pay out of a vault; any other ask is answered elsewhere, so this gives undefined. */
export const payoutsAnswered = async (
  _d: WorkerDeps,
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
        chain: payoutChainFromWire(ask.chain)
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
        chain: payoutChainFromWire(ask.chain)
      });
      return { id: ask.id, ok: true, ask: 'payout-publicly', tx: toBase64(built.proven) };
    }
    default:
      return undefined;
  }
};
