import { VAULT_CIRCUIT_TABLE, type VaultCircuit } from 'vaults-core/midnight/vault-contract.js';

import { keysServedHere } from '../config.js';
import NETWORK_CIRCUITS from './network-circuits.json' with { type: 'json' };

/**
 * Whether the host lacks a file, asked without downloading it. A file that is not found, a web page sent in its place
 * and no answer at all each count as lacking it.
 */
const lacks = async (file: string): Promise<boolean> => {
  try {
    const answer = await fetch(`${keysServedHere()}/${file}`, { method: 'HEAD', cache: 'no-store' });
    const isPage = (answer.headers.get('content-type') ?? '').includes('text/html');
    return answer.status === 404 || (answer.ok && isPage);
  } catch {
    // No answer: whatever is wrong, the key cannot be fetched now either.
    return true;
  }
};

/** The network's own two circuits, by which every coin of the vault is spent and made. */
const A_COINS = [NETWORK_CIRCUITS['midnight/zswap/spend'], NETWORK_CIRCUITS['midnight/zswap/output']];
const movesCoins = (circuit: VaultCircuit): boolean => circuit === 'payout' || circuit === 'mergeNotes';

/**
 * The key files that paying with these circuits may need and the wallet's address lacks now. A server proving a payment
 * is sent its keys from here; merges, and payments it fails to prove, are proved on this device.
 */
export const provingKeysMissing = async (circuits: readonly VaultCircuit[]): Promise<readonly string[]> => {
  const files = [
    ...circuits.flatMap((c) => [
      `vault/keys/${c}.prover`,
      ...VAULT_CIRCUIT_TABLE[c].calls.map((called) => `account/keys/${called}.prover`)
    ]),
    ...(circuits.some(movesCoins) ? A_COINS.map((c) => `${c}.prover`) : [])
  ];
  const looked = await Promise.all([...new Set(files)].map(async (file) => ({ file, lacked: await lacks(file) })));
  return looked.filter(({ lacked }) => lacked).map(({ file }) => file);
};
