// The one ceremony that proves a passkey this browser knows.
import type { ChallengeStore, Passkey } from 'midnight-identity';
import { verifyAssertion } from 'midnight-identity';
import { usePasskey as askPasskey } from 'midnight-identity/browser';

import { ORIGIN, RP_ID } from '../page-origin.js';
import { FRAMED_BY } from './framed-by.js';

/**
 * Asks for a passkey and answers it as the sign-in left it.
 *
 * @param allow the only passkeys to offer; left out, any passkey for this site.
 * @param known finds the passkey the person chose, or throws why it is not one to use.
 */
export async function provePasskey<T extends { readonly passkey: Passkey }>(
  challenges: ChallengeStore,
  allow: readonly string[] | undefined,
  known: (credentialId: string) => T
): Promise<{ readonly found: T; readonly passkey: Passkey }> {
  const challenge = await challenges.issue('sign-in');
  const assertion = await askPasskey({ rpId: RP_ID, challenge, ...(allow === undefined ? {} : { allow: [...allow] }) });
  if (!(await challenges.take(challenge, 'sign-in')))
    throw new Error('that took too long and the challenge expired. Try again.');
  const found = known(assertion.credentialId);
  const { passkey } = await verifyAssertion(assertion, found.passkey, {
    rpId: RP_ID,
    origin: ORIGIN,
    challenge,
    allowFramedBy: FRAMED_BY
  });
  return { found, passkey };
}
