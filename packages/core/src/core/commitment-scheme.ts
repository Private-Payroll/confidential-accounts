import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';

import type { AssetId } from './assets.js';
import { fromHex as fromHexKey, type Hex, toHex, utf8 } from './crypto.js';
import {
  simulatedAssetBlindingOf,
  simulatedCoinPublicKeyOf,
  simulatedInviteAddressOf,
  simulatedSignerInvitePayload,
  simulatedSignerRemovePayload,
  simulatedSignerThresholdPayload,
  simulatedVaultThresholdPayload
} from './simulated-payloads.js';

/**
 * How the client computes the commitments the contract checks; `core/` cannot import the generated circuits, so it asks a scheme.
 * A leaf or commitment is only checked under the scheme that made it: never add a third definition.
 */
export interface CommitmentScheme {
  /**
   * A signer's public identity from their signing secret, the first argument of `signerLeaf`.
   * Not the ed25519 public key: a seat written from that is a seat no device could prove.
   */
  signerPublicKey(signingSecret: Hex): Hex;
  /** A signer's blinded leaf in the signer tree: a commitment to the public key under the blinding and scope. */
  signerLeaf(signerPublicKey: Hex, blinding: Hex, scope?: Hex): Hex;
  /**
   * The blinded key a change commitment names its asset by.
   * Every signer derives it from the account's blinding, so the id one signer approved is the id the next recomputes.
   */
  assetKey(asset: AssetId, assetBlinding: Hex): Hex;
  /** A company's fixed asset blinding, derived from its first pay key. */
  assetBlindingOf(firstPayKey: Hex): Hex;
  /** What a payroll run is before it has an identity; times in seconds, as on `RunProposal`. */
  runPayload(root: Hex, payees: bigint, opensAt: bigint, closesAt: bigint, required?: bigint): Hex;
  /** What the chain calls a proposal: a commitment to its payload and vault under a fresh salt. */
  proposalId(payloadHash: Hex, salt: Hex, vault?: Hex): Hex;
  /** The two reserved sentinels: `noVault` for a proposal that concerns no vault, `allVaults` for a seat on every vault. */
  noVault(): Hex;
  allVaults(): Hex;
  /** The commitment to an approved change. */
  changeCommitment(assetKey: Hex, amount: bigint, batchDigest: Hex, salt: Hex): Hex;
  /**
   * What is being approved in each governance round; the circuits recompute each and refuse a payload made otherwise.
   * Three names differ from the circuits': `signerRemovePayload`, `signerThresholdPayload`, `vaultThresholdPayload`.
   */
  signerInvitePayload(address: Hex, scope: Hex, newThreshold: number): Hex;
  /** A hiding commitment to an invited address's coin public key under `salt`. */
  inviteAddressOf(coinPublicKey: Hex, salt: Hex): Hex;
  /** The coin public key a wallet's coin secret key makes. */
  coinPublicKeyOf(coinSecretKey: Hex): Hex;
  signerRemovePayload(removedLeaf: Hex, newThreshold: number, retirement: Hex): Hex;
  signerThresholdPayload(newThreshold: number): Hex;
  vaultThresholdPayload(vault: Hex, newThreshold: number): Hex;
  describe(): string;
}

export const SimulatedCommitments: CommitmentScheme = {
  /* Deliberately not the contract's derivation, and never to become it: no simulated value may pass for one the chain takes. */
  signerPublicKey(signingSecret) {
    return toHex(hmac(sha256, fromHexKey(signingSecret), utf8('simulated-signer-pk')));
  },

  /* `scope` defaults to `allVaults()`, so a caller with no business choosing one cannot. */
  signerLeaf(signerPublicKey, blinding, scope) {
    /* `this`, not `SimulatedCommitments`, so a scheme that overrides a sentinel is honoured. */
    const sc = scope ?? this.allVaults();
    return toHex(hmac(sha256, fromHexKey(blinding), utf8('signer-leaf:' + signerPublicKey + ':' + sc)));
  },

  /* Domain separated, so neither sentinel can arise by accident. */
  noVault() {
    return toHex(sha256(utf8('midnight-accounts:vault:none')));
  },
  allVaults() {
    return toHex(sha256(utf8('midnight-accounts:scope:all')));
  },
  assetKey(asset, assetBlinding) {
    return toHex(hmac(sha256, fromHexKey(assetBlinding), utf8('asset-key:' + asset)));
  },
  assetBlindingOf: simulatedAssetBlindingOf,
  /* Not the contract's derivation; every argument is stringified whole, as a `Number()` would merge two windows into one id. */
  runPayload(root, payees, opensAt, closesAt, required = 0n) {
    return toHex(sha256(utf8(`midnight-accounts:run:${root}:${payees}:${opensAt}:${closesAt}:${required}`)));
  },
  proposalId(payloadHash, salt, vault) {
    const v = vault ?? this.noVault(); // `this`, not the name.
    return toHex(hmac(sha256, fromHexKey(salt), utf8('proposal:' + payloadHash + ':' + v)));
  },
  changeCommitment(assetKey, amount, batchDigest, salt) {
    // `${amount}` on a bigint is its decimal digits, with nothing to round.
    return toHex(hmac(sha256, fromHexKey(salt), utf8(`change:${assetKey}:${amount}:${batchDigest}`)));
  },
  /* The four governance payloads, simulated: deliberately not the contract's, as `one-definition.test.ts` pins. */
  signerInvitePayload(address, scope, newThreshold) {
    return simulatedSignerInvitePayload(address, scope, newThreshold);
  },
  inviteAddressOf(coinPublicKey, salt) {
    return simulatedInviteAddressOf(coinPublicKey, salt);
  },
  coinPublicKeyOf(coinSecretKey) {
    return simulatedCoinPublicKeyOf(coinSecretKey);
  },
  signerRemovePayload(removedLeaf, newThreshold, retirement) {
    return simulatedSignerRemovePayload(removedLeaf, newThreshold, retirement);
  },
  signerThresholdPayload(newThreshold) {
    return simulatedSignerThresholdPayload(newThreshold);
  },
  vaultThresholdPayload(vault, newThreshold) {
    return simulatedVaultThresholdPayload(vault, newThreshold);
  },
  describe() {
    return 'simulated commitments (HMAC-SHA256, not provable in a circuit)';
  }
};
