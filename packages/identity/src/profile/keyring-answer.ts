import type { Identity } from '../keys/derivation.js';
import { toBase64Url } from '../passkey/bytes.js';
import { committeeKeyFor } from './committee-key.js';
import type { CompanyLabel } from './company-label.js';
import { drawCompanyLabel } from './company-label.js';
import type { KeyringRequest } from './request.js';
import type { KeyringRelease, KeysRead, SealedKeyring } from './unlock.js';
import {
  accountOf,
  companyOf,
  KEYRING_RELEASE_SCHEMA,
  originOf,
  personOf,
  UnlockError,
  unlockKeyFor
} from './unlock.js';

/** Adds what the wallet read from the saved keys to a release. */
export function withTheKeysRead(release: KeyringRelease, read: KeysRead): KeyringRelease {
  return Object.freeze({ ...release, read });
}

/**
 * The message a person's press produces for a keyring ask, with the gate inside it: nothing is built when the page
 * signed in as an address none of this wallet's accounts has, and a new company's label is drawn here, not by the page.
 * @param holds whether one of this wallet's own accounts has exactly the given address.
 * @param draw replaceable only so a test can know the label in advance.
 */
export function keyringReleaseFor(
  identity: Identity,
  ask: KeyringRequest,
  at: number,
  holds: (address: string) => boolean,
  draw: () => CompanyLabel = drawCompanyLabel
): KeyringRelease {
  const origin = originOf(ask);
  if (ask.signedInAs !== null && !holds(ask.signedInAs)) {
    throw new UnlockError(
      'address-not-held',
      `the page at ${origin} signed in as an address that none of this wallet's accounts has, ` +
        'so this is not the wallet it signed in with. A key from this wallet would not open ' +
        'anything saved there by the wallet that did, and anything saved under it could only ' +
        'ever be opened with this one. Nothing has been given.'
    );
  }
  personOf(ask);
  if (ask.drawLabel && ask.company !== null) {
    throw new UnlockError(
      'company-not-usable',
      'this asks this wallet both to start a new company and for the keys of one that exists. ' +
        'Nothing has been given.'
    );
  }
  const company: CompanyLabel | null = ask.drawLabel
    ? draw()
    : ask.company === null
      ? null
      : companyOf({ company: ask.company });
  const account = company === null || ask.drawLabel ? null : accountOf(ask);
  const companyKey =
    company === null
      ? null
      : toBase64Url(
          unlockKeyFor(identity, {
            schema: ask.schema,
            kind: 'unlock',
            requester: ask.requester,
            purpose: ask.purpose,
            nonce: ask.nonce,
            expiresAt: ask.expiresAt,
            company,
            account
          })
        );
  return Object.freeze({
    schema: KEYRING_RELEASE_SCHEMA,
    origin,
    person: personOf(ask),
    signedInAs: ask.signedInAs,
    company,
    account,
    nonce: ask.nonce,
    at,
    companyKey,
    committeeKey: company === null ? null : committeeKeyFor(identity, company)
  });
}

/** A release for a company this wallet founded, carrying what it founded the company with and the saved keys it sealed again. */
export function withTheFounding(
  release: KeyringRelease,
  founding: { readonly founded: unknown; readonly sealed: SealedKeyring; readonly ifVersion: number }
): KeyringRelease {
  return Object.freeze({
    ...release,
    founded: founding.founded,
    sealed: founding.sealed,
    ifVersion: founding.ifVersion
  });
}
