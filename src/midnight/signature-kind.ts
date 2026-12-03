/** Tells a key's or signature's kind, as it crosses a wire as text, from the kinds the ledger signs with. */
import type { SignatureKind } from '@midnightntwrk/ledger-v9';

/* Keyed by the ledger's own kinds, so a kind the ledger adds and this does not fails the typecheck. */
const SIGNATURE_KINDS = { schnorr: true, ecdsa: true } satisfies Record<SignatureKind, true>;
export const isSignatureKind = (tag: string): tag is SignatureKind => Object.hasOwn(SIGNATURE_KINDS, tag);
