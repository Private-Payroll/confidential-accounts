/** The wire shape of a sign-in ask, apart from the service that checks it, so a page can build one without loading WebAssembly. */
import { REQUEST_SCHEMA } from 'midnight-identity/profile/request';

/** What payroll calls itself to a wallet, which shows it as untrusted text beside the origin it observed. */
export const US_TO_A_WALLET = Object.freeze({ name: 'Confidential Accounts', rdns: 'confidential-accounts' });

/** What the wallet is opened with. */
export const SIGN_IN_KIND = 'sign-in' as const;

/** A sign-in ask. It has no `origin`, which a requester could forge and the wallet reads off the message itself, and no `wants`: the wallet refuses either. */
export interface SignInAsk {
  readonly schema: typeof REQUEST_SCHEMA;
  readonly kind: typeof SIGN_IN_KIND;
  readonly requester: { readonly name: string; readonly rdns: string };
  readonly purpose: string;
  readonly nonce: string;
  readonly expiresAt: number;
}

export const signInAsk = (parts: {
  name: string;
  rdns: string;
  purpose: string;
  nonce: string;
  expiresAt: number;
}): SignInAsk =>
  Object.freeze({
    schema: REQUEST_SCHEMA,
    kind: SIGN_IN_KIND,
    requester: Object.freeze({ name: parts.name, rdns: parts.rdns }),
    purpose: parts.purpose,
    nonce: parts.nonce,
    expiresAt: parts.expiresAt
  });
