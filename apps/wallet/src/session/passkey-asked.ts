// The one ceremony that proves a passkey this browser knows.
import type { AssertionInput, ChallengeStore, Passkey } from 'midnight-identity';
import { verifyAssertion } from 'midnight-identity';
import { usePasskey as askPasskey } from 'midnight-identity/browser';

import { ORIGIN, RP_ID } from '../page-origin.js';
import { FRAMED_BY } from './framed-by.js';

/**
 * Fills in whose passkey it is when it was asked for by its id: an authenticator may then leave that out, and the id
 * already says it.
 */
const saidWhose = (assertion: AssertionInput, passkey: Passkey, named: boolean): AssertionInput =>
  named && assertion.userHandle === null ? { ...assertion, userHandle: passkey.personHandle } : assertion;

/**
 * The ways to reach each passkey. One that a cloud copies may be on another device by now, so no ways are given for it
 * and the browser offers every one.
 */
const waysOf = (offered: readonly Passkey[]): Readonly<Record<string, readonly string[]>> =>
  Object.fromEntries(offered.filter((p) => !p.syncsToACloud).map((p) => [p.credentialId, p.transports]));

/**
 * Asks for a passkey and answers it as the sign-in left it.
 *
 * @param offered the only passkeys to offer, each by the ways it was saved with; left out, any passkey for this site.
 * @param known finds the passkey the person chose, or throws why it is not one to use.
 */
export async function provePasskey<T extends { readonly passkey: Passkey }>(
  challenges: ChallengeStore,
  offered: readonly Passkey[] | undefined,
  known: (credentialId: string) => T
): Promise<{ readonly found: T; readonly passkey: Passkey }> {
  const allow = offered?.map((passkey) => passkey.credentialId);
  const challenge = await challenges.issue('sign-in');
  const assertion = await askPasskey({
    rpId: RP_ID,
    challenge,
    ...(offered === undefined ? {} : { allow, transports: waysOf(offered) })
  });
  if (!(await challenges.take(challenge, 'sign-in')))
    throw new Error('that took too long and the challenge expired. Try again.');
  const found = known(assertion.credentialId);
  const named = allow?.includes(assertion.credentialId) === true;
  const { passkey } = await verifyAssertion(saidWhose(assertion, found.passkey, named), found.passkey, {
    rpId: RP_ID,
    origin: ORIGIN,
    challenge,
    allowFramedBy: FRAMED_BY
  });
  return { found, passkey };
}
