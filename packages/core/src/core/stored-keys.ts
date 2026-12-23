/** The keys and digests the store keeps rows by, one definition each. */
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

import { utf8 } from './crypto.js';

/** The sha256, as hex, of a deploy or second step as its base64 text was sent. */
export const accountDeployDigest = (base64: string): string => bytesToHex(sha256(utf8(base64)));

/**
 * The stored key for an invite: `sha256` of the raw token, hex.
 * Warning: every invite is stored and found by this one definition; a second copy would make invites unfindable.
 */
export const inviteKeyOf = (token: string): string => bytesToHex(sha256(utf8(token)));

/**
 * The stored key for a wallet: `sha256` of the trimmed subwallet address, hex; the address itself is never stored.
 * Never lower-case it: the bech32 here comes from a codec, and folding its case would make one person two.
 */
export const walletKeyOf = (address: string): string => bytesToHex(sha256(utf8(address.trim())));
