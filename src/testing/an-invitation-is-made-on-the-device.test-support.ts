/** What the invitation tests share: the joiner's wallet and the leaves and addresses the account's own scheme makes. */
import { committeeSigningKeyFor } from 'midnight-identity/profile/committee-key';
import type { Hex } from 'vaults-core/core/crypto.js';
import { aJoinersWallet, aWalletSecret } from 'vaults-core/testing/a-joiners-wallet.js';
import { vi } from 'vitest';
vi.mock('midnight-identity/network', async (original) =>
  (await import('./a-test-network.js')).aBuildForTheTestNetwork(original)
);
import { identityFromSecret } from 'midnight-identity';
import type { CompanyLabel } from 'midnight-identity/profile/company-label';
import { SimulatedCommitments } from 'vaults-core/core/ledger.js';

import { LABEL } from '../server/a-company-of-two-seats.test-support.js';

/* The leaf each opening makes, as a device's vault worker works it out with the account's own scheme. */
export const LEAVES = async (openings: readonly { publicKey: string; blinding: string; scope: string }[]) =>
  openings.map((o) => SimulatedCommitments.signerLeaf(o.publicKey as Hex, o.blinding as Hex, o.scope as Hex));
/* The key Cleo's wallet gives for the company her invitation names: the key her seat's leaf commits to. */
/** Cleo's wallet: its key for the company, and the address it signs for the seat it takes. */
export const CLEOS = aJoinersWallet(aWalletSecret(), 54, SimulatedCommitments);
export const CLEOS_KEY = CLEOS.walletKey;
/** The account's own function making an address from a coin key and a salt, on the simulated ledger these devices use. */
export const INVITE_ADDRESS_OF = (c: Hex, salt: Hex) => SimulatedCommitments.inviteAddressOf(c, salt);
/** The address the wallet of the person whose identity is `n` signs for a seat in the company `label`. */
export const SIGNS = (n: number, label: CompanyLabel = LABEL) =>
  aJoinersWallet(
    committeeSigningKeyFor(identityFromSecret(new Uint8Array(32).fill(n)), label).value as Hex,
    n,
    SimulatedCommitments
  ).seatAddress;
