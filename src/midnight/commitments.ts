/**
 * The real commitment scheme: the contract's own pure circuits, called from TypeScript with no proof server or node, so
 * there is one definition of each value the chain will accept. `core/` keeps its simulated scheme for the simulated ledger.
 */
import { pureCircuits } from '../../contracts/managed/contract/index.js';
import type { AssetId } from '../core/assets.js';
import { assetIdBytes, MAX_CHANGE_AMOUNT } from '../core/assets.js';
import type { AccountStartCommitments } from '../core/company-founding.js';
import type { Hex } from '../core/crypto.js';
import { fromHex, toHex } from '../core/crypto.js';
import type { CommitmentScheme } from '../core/ledger.js';
import type { StateBlinding } from '../core/types.js';
import { payKeyCommitmentOf } from './pay-key-commitment.js';

/**
 * The largest amount the contract holds: `Uint<128>`, since a `Uint<64>` stops at about eighteen ether in its smallest unit.
 * Checked here, because an over-wide `BigInt` otherwise fails inside the proof naming nothing.
 */
/** An alias of `src/core/assets.ts`'s one definition, which `core/` builds the change from. */
export const MAX_AMOUNT = MAX_CHANGE_AMOUNT;

const checkAmount = (v: bigint, what: string): bigint => {
  if (typeof v !== 'bigint') {
    throw new Error(`${what} must be a bigint in the asset's smallest unit, got ${typeof v}`);
  }
  if (v < 0n) throw new Error(`${what} must not be negative, got ${v}`);
  if (v > MAX_AMOUNT) {
    throw new Error(
      `${what} of ${v} does not fit in the contract's Uint<128>. The largest amount this ` +
        `contract can hold is ${MAX_AMOUNT}.`
    );
  }
  return v;
};

/** Where the account records the retirement of the seat `leaf` as it carries that seat's removal. */
export const retiredSeatKeyOf = (leaf: Hex): Hex => toHex(pureCircuits.retiredSeatKeyOf(fromHex(leaf)));

/** The company's asset blinding, which the account derives from its first pay key. */
export const assetBlindingOf = (firstPayKey: Hex): Hex => toHex(pureCircuits.assetBlindingOf(fromHex(firstPayKey)));

export const MidnightCommitments: CommitmentScheme = {
  /* No `as any` on these calls: a cast would hide an arity drifting from the contract's. */
  /** A signer's public identity: the contract's own `signerPublicKey` circuit, asserted by `contracts/test/one-definition.test.ts`. */
  signerPublicKey(signingSecret: Hex): Hex {
    return toHex(pureCircuits.signerPublicKey(fromHex(signingSecret)));
  },

  /**
   * A signer's leaf. `scope` is the third argument, defaulted to `ALL_VAULTS` so existing callers stay correct and none chooses it
   * by accident; it is in the leaf because a leaf's shape cannot change without re-seating every signer.
   */
  signerLeaf(signerPublicKey: Hex, blinding: Hex, scope?: Hex): Hex {
    const s = scope === undefined ? pureCircuits.allVaults() : fromHex(scope);
    return toHex(pureCircuits.signerLeaf(fromHex(signerPublicKey), fromHex(blinding), s));
  },

  /** Which asset a change commitment names, from the account's asset blinding, shared so every signer derives the same key. */
  assetKey(asset: AssetId, assetBlinding: Hex): Hex {
    return toHex(pureCircuits.assetKeyOf(assetIdBytes(asset), fromHex(assetBlinding)));
  },

  assetBlindingOf,

  /** The two reserved sentinels, from the contract: hashes of domain strings, so nothing produces them by accident. */
  noVault(): Hex {
    return toHex(pureCircuits.noVault());
  },

  allVaults(): Hex {
    return toHex(pureCircuits.allVaults());
  },

  /**
   * What signers approve for a payroll run: the root (who is paid what), the count and the window, in seconds since the epoch.
   * The account recomputes it on every payment, so `one-definition.test.ts` keeps this the only derivation.
   */
  runPayload(root: Hex, payees: bigint, opensAt: bigint, closesAt: bigint, required = 0n): Hex {
    return toHex(pureCircuits.runPayload(fromHex(root), payees, opensAt, closesAt, required));
  },

  /**
   * A proposal's on-chain identity. `vault` is committed inside the id, so an approval for one vault matches nothing at another;
   * it defaults to `noVault()`, for governance and the account's own ledger.
   */
  proposalId(payloadHash: Hex, salt: Hex, vault?: Hex): Hex {
    const v = vault === undefined ? pureCircuits.noVault() : fromHex(vault);
    return toHex(pureCircuits.proposalIdOf(fromHex(payloadHash), v, fromHex(salt)));
  },

  /** What the signers approved, and what is recorded as having happened. */
  changeCommitment(assetKey: Hex, amount: bigint, batchDigest: Hex, salt: Hex): Hex {
    return toHex(
      pureCircuits.changeCommitmentOf(
        fromHex(assetKey),
        checkAmount(amount, 'amount'),
        fromHex(batchDigest),
        fromHex(salt)
      )
    );
  },

  /*
   * What is approved in a governance proposal: the contract's own payload circuits, so it is raised under the payload
   * `setThreshold`, `setVaultThreshold` and the removal recompute.
   */

  /**
   * What signers approve to seat whoever holds the invited address, with exactly `scope` as their rights, setting the
   * threshold to `newThreshold` once the seat is taken (0 keeps the one in force).
   */
  signerInvitePayload(address: Hex, scope: Hex, newThreshold: number): Hex {
    return toHex(pureCircuits.signerInvitePayload(fromHex(address), fromHex(scope), BigInt(newThreshold)));
  },

  /** The hiding commitment to an invited address's coin public key, under `salt`. */
  inviteAddressOf(coinPublicKey: Hex, salt: Hex): Hex {
    return toHex(pureCircuits.inviteAddressOf(fromHex(coinPublicKey), fromHex(salt)));
  },

  /** The coin public key a wallet's coin secret key makes, as the ledger makes it inside a shielded address. */
  coinPublicKeyOf(coinSecretKey: Hex): Hex {
    return toHex(pureCircuits.coinPublicKeyOf(fromHex(coinSecretKey)));
  },

  /** What signers approve to remove `removedLeaf` and set the threshold to `newThreshold` (0 keeps the one in force). */
  signerRemovePayload(removedLeaf: Hex, newThreshold: number, retirement: Hex): Hex {
    return toHex(
      pureCircuits.removeAndSetThresholdPayload(fromHex(removedLeaf), BigInt(newThreshold), fromHex(retirement))
    );
  },

  /* `BigInt()` refuses fractions and `NaN`, the binding refuses negatives and values past 2^64, and `setThreshold`'s own
     assert refuses zero. */
  signerThresholdPayload(newThreshold: number): Hex {
    return toHex(pureCircuits.setThresholdPayload(BigInt(newThreshold)));
  },

  vaultThresholdPayload(vault: Hex, newThreshold: number): Hex {
    return toHex(pureCircuits.setVaultThresholdPayload(fromHex(vault), BigInt(newThreshold)));
  },

  describe() {
    return 'Midnight commitments (persistentCommit, provable in circuit)';
  }
};

/**
 * The commitment a company's account is constructed with, from its first state's pay key.
 * @throws when the state holds no pay key.
 */
export const accountStartOf = (blinding: StateBlinding): AccountStartCommitments => {
  if (blinding.payRecordKey === undefined) throw new Error("the company's first state holds no pay-record key.");
  return { payKeyCommitment: payKeyCommitmentOf(blinding.payRecordKey) };
};
