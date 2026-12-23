/** A vault's retire, built and proved on the signer's own device: the vault marks itself retired and asks the account
 * to retire it under the proposal its signers approved and that proposal's salt. */
import { toBase64 } from 'vaults-core/core/base64-bytes.js';
import type { PayoutChain } from 'vaults-core/midnight/one-block-read.js';
import { payoutChainFromWire } from 'vaults-core/midnight/one-block-read.js';

import { fromHex, HEX64, type VaultBuilderDeps, vaultCallWithTheAccount } from './vault-builder.js';
import type { PayoutChainOnTheWire } from './vault-worker-client.js';

/** The page's ask for a vault's retire: the approved proposal, its salt, and both contracts at one block, as base64. */
export interface RetireAsk {
  readonly id: number;
  readonly network: string;
  readonly ask: 'retire';
  readonly vault: string;
  readonly account: string;
  readonly proposal: string;
  readonly salt: string;
  readonly chain: PayoutChainOnTheWire;
}

const bytes32Of = (what: string, value: unknown): Uint8Array => {
  const v = String(value ?? '').toLowerCase();
  if (!HEX64.test(v)) throw new Error(`the retire's ${what} is not thirty-two bytes, so nothing was built.`);
  return fromHex(v);
};

/**
 * The vault's retire under `proposal` and its `salt`, proved against `chain`. Refuses, before anything is built, a
 * vault, account, proposal or salt that is not thirty-two bytes; the vault and the account refuse the rest on the chain.
 */
export async function buildRetire(
  deps: VaultBuilderDeps,
  input: {
    readonly vault: string;
    readonly account: string;
    readonly proposal: string;
    readonly salt: string;
    readonly chain: PayoutChain;
  }
): Promise<{ proven: Uint8Array }> {
  const vault = String(input.vault).toLowerCase();
  const account = String(input.account).toLowerCase();
  bytes32Of('vault', vault);
  bytes32Of('account', account);
  return vaultCallWithTheAccount(deps, {
    vault,
    account,
    circuitId: 'retire',
    args: [bytes32Of('proposal', input.proposal), bytes32Of('salt', input.salt)],
    chain: input.chain
  });
}

/** The worker's answer to a retire, with the proven transaction as base64. */
export async function retireAnswered(
  deps: VaultBuilderDeps,
  ask: RetireAsk
): Promise<{ id: number; ok: true; ask: 'retire'; tx: string }> {
  const built = await buildRetire(deps, {
    vault: ask.vault,
    account: ask.account,
    proposal: ask.proposal,
    salt: ask.salt,
    chain: payoutChainFromWire(ask.chain)
  });
  return { id: ask.id, ok: true, ask: ask.ask, tx: toBase64(built.proven) };
}
