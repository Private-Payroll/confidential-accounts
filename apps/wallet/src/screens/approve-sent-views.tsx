/* What was sent, to whom and when, after an answer went, and what the page can do with it now. */
/* A RENDERING of the company's label and its account together. It is not, and must never
 * become, an input to anything derived; `midnight-identity/profile/fingerprint` says why. */
import { companyFingerprint } from 'midnight-identity/profile/fingerprint';
import type { Ask } from 'midnight-identity/profile/request';
import type { JoinRequest, KeyringRequest, SignInRequest, UnlockRequest } from 'midnight-identity/profile/request';
import { walletIdOf } from 'midnight-identity/store';
import type { ReactNode } from 'react';

import { displayNameOf } from '../accounts/subwallets.js';
import { accountNamesOf } from '../accounts/wallet-names.js';
import { StatusAlert } from '../components/status.js';
import { hrefOf } from '../routes.js';
import type { ScreenAnswered } from './approve-shape.js';
import { dateOf } from './approve-text.js';

export function unlockSentView(v: ScreenAnswered<UnlockRequest>): ReactNode {
  const { problem, sentAt, request } = v;
  return (
    <>
      <h1>They have the key</h1>
      {/* It names the origin that was seen and the company by its fingerprint. The full label stands below, on a
       * line of its own. */}
      <div data-key-given>
        <p className="lede m-0">
          {`On ${dateOf(sentAt)} you gave `}
          <span className="font-mono break-all">{request.requester.origin}</span>
          {' the key to the records company '}
          <span className="font-mono tracking-wide" data-given-fingerprint>
            {request.account !== null ? companyFingerprint(request.company, request.account) : request.company}
          </span>
          {' keeps for you.'}
        </p>
        <p className="m-0 text-sm text-muted-foreground" style={{ marginTop: '0.5rem' }}>
          That company’s account in full
        </p>
        <p className="m-0 font-mono break-all text-sm text-muted-foreground">{request.account}</p>
        <p className="m-0 text-sm text-muted-foreground" style={{ marginTop: '0.5rem' }}>
          And its label
        </p>
        <p className="m-0 font-mono break-all text-sm text-muted-foreground">{request.company}</p>
      </div>
      {/* No word here may suggest that this can be taken back: it hands over the ability to read, not one fact. */}
      <StatusAlert tone="info" role={null} title="What they can do now">
        <p className="m-0">
          {`${request.requester.origin} can open those records from now on, and this `}
          wallet cannot see them doing it. You can refuse the next time they ask. Nothing takes back a key that has
          gone.
        </p>
      </StatusAlert>
      {problem !== null && (
        <StatusAlert tone="warning" title="One thing did not save">
          {problem}
        </StatusAlert>
      )}
      <p style={{ marginTop: '1.5rem' }}>
        <a href={hrefOf('profile')}>My profile</a>
      </p>
    </>
  );
}

export function keyringSentView(v: ScreenAnswered<KeyringRequest>): ReactNode {
  const { problem, sentAt, givenCompany, request } = v;
  return (
    <>
      <h1>They have the key</h1>
      <div data-keyring-given>
        <p className="lede m-0">
          {`On ${dateOf(sentAt)} you gave `}
          <span className="font-mono break-all">{request.requester.origin}</span>
          {' the key to the keys this wallet saved under the account name it gave'}
          {request.company !== null
            ? ', and the key to the records one company keeps for you.'
            : request.drawLabel
              ? ', and your keys for the new company it is setting up.'
              : '.'}
        </p>
        {givenCompany !== null && (
          <>
            {givenCompany.account !== null && (
              <>
                <p className="m-0 text-sm text-muted-foreground" style={{ marginTop: '0.5rem' }}>
                  The company&rsquo;s fingerprint
                </p>
                <p className="m-0 font-mono tracking-wide" data-given-fingerprint>
                  {companyFingerprint(givenCompany.company, givenCompany.account)}
                </p>
              </>
            )}
            <p className="m-0 text-sm text-muted-foreground" style={{ marginTop: '0.5rem' }}>
              {request.drawLabel ? 'The label this wallet made up for it' : 'Its label'}
            </p>
            <p className="m-0 font-mono break-all text-sm text-muted-foreground" data-keyring-label>
              {givenCompany.company}
            </p>
            {givenCompany.account === null && (
              <p className="m-0 text-sm text-muted-foreground">
                The company has no account on the chain yet, so there is no fingerprint yet.
              </p>
            )}
          </>
        )}
      </div>
      <StatusAlert tone="info" role={null} title="What they can do now">
        <p className="m-0">
          {`${request.requester.origin} can use the keys this wallet saved under that account name from now on - `}
          for every company that account belongs to - and this wallet cannot see them doing it. You can refuse the next
          time they ask. Nothing takes back a key that has gone.
        </p>
      </StatusAlert>
      {problem !== null && (
        <StatusAlert tone="warning" title="One thing did not save">
          {problem}
        </StatusAlert>
      )}
      <p style={{ marginTop: '1.5rem' }}>
        <a href={hrefOf('profile')}>My profile</a>
      </p>
    </>
  );
}

export function signInSentView(v: ScreenAnswered<SignInRequest>): ReactNode {
  const { secret, subwallet, problem, sentAt, request } = v;
  return (
    <>
      {/* It says what this wallet did. Whether the page accepts the answer happens somewhere this wallet cannot see. */}
      <h1 data-signed-in-heading>
        {'You signed in to '}
        <span className="font-mono break-all">{request.requester.origin}</span>
      </h1>
      {/* It names the origin that was seen, never the name that the page chose for itself. */}
      <p className="lede" data-signed-in>
        {`On ${dateOf(sentAt)} you signed in to `}
        <span className="font-mono break-all">{request.requester.origin}</span>
        {` as ${displayNameOf(subwallet, accountNamesOf(walletIdOf(secret)))}.`}
      </p>
      {/* No word here may suggest that this can be taken back. */}
      <StatusAlert tone="info" role={null} title="What they know now">
        <p className="m-0">
          {`${request.requester.origin} now holds a signed statement that the owner of `}
          this wallet address was here. You can stop signing in to them. Nothing can take back what has gone.
        </p>
      </StatusAlert>
      {problem !== null && (
        <StatusAlert tone="warning" title="One thing did not save">
          {problem}
        </StatusAlert>
      )}
      <p style={{ marginTop: '1.5rem' }}>
        <a href={hrefOf('profile')}>My profile</a>
      </p>
    </>
  );
}

export function joinSentView(v: ScreenAnswered<JoinRequest>): ReactNode {
  const { problem, sentAt, request } = v;
  return (
    <>
      {/* It says what this wallet did: it accepted, and it sealed. Whether the company can pay is not seen from
       * here. */}
      <h1 data-accepted-heading>
        {'You accepted the invitation from '}
        <span className="font-mono break-all">{request.requester.origin}</span>
      </h1>
      <p className="lede" data-accepted>
        {`On ${dateOf(sentAt)} you sent what you approved to `}
        <span className="font-mono break-all">{request.requester.origin}</span>
        {', sealed so that only whoever holds the key below can read it.'}
      </p>
      <p className="m-0 text-sm text-muted-foreground" style={{ marginTop: '0.5rem' }}>
        The key it was sealed to, in full
      </p>
      <p className="m-0 font-mono break-all text-sm text-muted-foreground" data-sealed-to>
        {request.inboxPublicKey}
      </p>
      {/* No word here may suggest that this can be taken back: the seal decides who can read it, not what a reader
       * does next. */}
      <StatusAlert tone="info" role={null} title="What is sent, is sent">
        <p className="m-0">
          Whoever holds that key keeps their own copy of what you just sent, which is normally what you want &mdash; it
          is how they pay you. Sealing it decided who could read it on the way, and nothing more. You can stop sending
          them anything new. Nothing can take back what has gone.
        </p>
      </StatusAlert>
      {problem !== null && (
        <StatusAlert tone="warning" title="One thing did not save">
          {problem}
        </StatusAlert>
      )}
      <p style={{ marginTop: '1.5rem' }}>
        <a href={hrefOf('profile')}>My profile</a>
      </p>
    </>
  );
}

export function detailsSentView(v: ScreenAnswered<Ask>): ReactNode {
  const { problem, sentAt, request } = v;
  return (
    <>
      <h1>Sent</h1>
      {/* Observed, not claimed. */}
      <p className="lede" data-details-sent>
        {`On ${dateOf(sentAt)} you sent details to `}
        <span className="font-mono break-all">{request.requester.origin}</span>
        {'.'}
      </p>
      {/* No word here may suggest that this can be taken back. */}
      <StatusAlert tone="info" role={null} title="What is sent, is sent">
        <p className="m-0">
          {request.requester.origin} keeps their own copy of what you just sent, which is normally what you want — it is
          how they pay you. You can stop sending them anything new. Nothing can take back what has gone.
        </p>
      </StatusAlert>
      {problem !== null && (
        <StatusAlert tone="warning" title="One thing did not save">
          {problem}
        </StatusAlert>
      )}
      <p style={{ marginTop: '1.5rem' }}>
        <a href={hrefOf('profile')}>My profile</a>
      </p>
    </>
  );
}
