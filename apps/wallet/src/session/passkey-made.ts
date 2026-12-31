// The one ceremony that makes a passkey for a wallet.
import type { ChallengeStore, Passkey } from 'midnight-identity';
import { toBase64Url, verifyRegistration } from 'midnight-identity';
import { createPasskey } from 'midnight-identity/browser';

import { RP_NAME } from '../config.js';
import { ORIGIN, RP_ID } from '../page-origin.js';
import type { AnyRootNotKept } from './arriving.js';
import type { Proved } from './proved.js';

export interface PasskeyAsked {
  /** The wallet it is for, by its id. */
  readonly walletId: string;
  readonly walletName: string | null;
  /** Tells a later passkey from a wallet's first one: a passkey's name cannot be changed once it is made. */
  readonly what?: string;
  /** The passkeys the wallet has, so the authenticator does not make a second in the place of one. */
  readonly existing?: readonly string[];
  /** The page whose frame this may run in; left out, only the wallet's own tab. */
  readonly allowFramedBy?: readonly string[];
}

const labelOf = ({ walletName, what }: PasskeyAsked): string => {
  const wallet = walletName !== null && walletName.trim() !== '' ? walletName.trim() : 'Midnight wallet';
  return what === undefined ? wallet : `${wallet} - ${what} ${new Date().toISOString().slice(0, 10)}`;
};

/**
 * Asks the person to make a passkey, and answers it once verified. Nothing is stored.
 *
 * @param by what allows it: a passkey of the open wallet asked again for this, or a root that is not kept yet. A locked wallet has
 *   neither.
 */
export async function makePasskey(
  challenges: ChallengeStore,
  by: Proved<'make-passkey'> | AnyRootNotKept,
  asked: PasskeyAsked
): Promise<Passkey> {
  if ('use' in by) by.use('make-passkey', asked.walletId);
  const challenge = await challenges.issue('register');
  const label = labelOf(asked);
  const registration = await createPasskey({
    rpId: RP_ID,
    rpName: RP_NAME,
    challenge,
    // A fresh random handle, so it cannot take the place of any passkey made before.
    person: { id: toBase64Url(crypto.getRandomValues(new Uint8Array(16))), name: label, displayName: label },
    existing: [...(asked.existing ?? [])]
  });
  if (!(await challenges.take(challenge, 'register')))
    throw new Error('that took too long and the challenge expired. Try again.');
  return verifyRegistration(registration, {
    rpId: RP_ID,
    origin: ORIGIN,
    challenge,
    ...(asked.allowFramedBy === undefined ? {} : { allowFramedBy: asked.allowFramedBy })
  });
}
