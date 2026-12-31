/* The sign-in screen, which asks one question and sends nothing about the person, and the screen for details or an
 * invitation, which lists each detail asked for. */
import { RECEIVING_ADDRESS } from 'midnight-identity/profile/attributes';
import type { DisclosureRequest, JoinRequest, SignInRequest } from 'midnight-identity/profile/request';
import type { ReactNode } from 'react';
import { Button, Section } from 'vaults-ui';

import { StatusAlert } from '../components/status.js';
import { ConsentRefused } from './approve-consent-refused.js';
import type { Row } from './approve-rows.js';
import { rowView } from './approve-rows-view.js';
import type { AskedScreen } from './approve-shape.js';
import { FACT_TEXT } from './approve-text.js';

function joinSealedTo(v: { readonly join: JoinRequest }): ReactNode {
  const { join } = v;
  return (
    <Section
      list={false}
      box={false}
      aria-label="Where what you send can be read"
      title="Where what you send can be read"
      description="An invitation is answered in a sealed envelope. This is the key it is sealed to."
    >
      <p className="m-0 text-sm text-muted-foreground">
        What you approve below is sealed on this device before it leaves it. The page that asked carries it; only
        whoever holds this key can open it.
      </p>
      <p className="m-0 text-sm text-muted-foreground" style={{ marginTop: '0.75rem' }}>
        The key it will be sealed to, in full
      </p>
      <p className={`m-0 font-mono break-all text-foreground ${FACT_TEXT}`} data-inbox-key>
        {join.inboxPublicKey}
      </p>
      <p className="m-0 text-sm text-muted-foreground">
        This wallet cannot check that this key belongs to the company you think you are joining. It can only show it to
        you. If you do not recognise who invited you, send nothing.
      </p>
    </Section>
  );
}

function sentWarning(
  v: AskedScreen<DisclosureRequest | JoinRequest> & { readonly join: JoinRequest | null }
): ReactNode {
  const { request, join } = v;
  return (
    <StatusAlert tone="warning" role={null} title="What is sent, is sent">
      {join === null ? (
        <p className="m-0">
          {`${request.requester.origin} will keep their own copy of whatever you send. `}
          This wallet can stop sending them anything new later. Nothing can take back what has gone.
        </p>
      ) : (
        <p className="m-0" data-join-warning>
          Whoever holds that key will keep their own copy of whatever you send. Sealing it decides who can read it on
          the way and nothing about what they do with it afterwards. This wallet can stop sending them anything new
          later. Nothing can take back what has gone.
        </p>
      )}
    </StatusAlert>
  );
}

function missingNotice(v: { readonly join: JoinRequest | null; readonly missingRequired: readonly Row[] }): ReactNode {
  const { join, missingRequired } = v;
  return join !== null && missingRequired.some((r) => r.attribute === RECEIVING_ADDRESS) ? (
    <StatusAlert tone="warning" title="You have said not to send where you are paid">
      <p className="m-0" data-join-no-address>
        You can accept anyway, and they are told you declined it. But nothing in what you send says where to pay you, so
        whoever opens it cannot pay you and will have to ask you again some other way.
      </p>
      {missingRequired.length > 1 && (
        <p className="m-0">
          {`They also require ${missingRequired
            .filter((row) => row.attribute !== RECEIVING_ADDRESS)
            .map((row) => row.definition?.render.label ?? row.attribute)
            .join(', ')}.`}
        </p>
      )}
    </StatusAlert>
  ) : (
    <p className="m-0 text-sm text-muted-foreground" data-missing-required>
      {`They require ${missingRequired.map((row) => row.definition?.render.label ?? row.attribute).join(', ')}. `}
      {join === null
        ? 'You can send anyway, and they are told what you declined.'
        : 'You can accept anyway, and they are told what you declined.'}
    </p>
  );
}

function disclosureButtons(
  v: AskedScreen<DisclosureRequest | JoinRequest> & { readonly join: JoinRequest | null }
): ReactNode {
  const { setChannelState, channel, request, consent, approve, join } = v;
  return (
    <div className="flex flex-wrap gap-2">
      {/* Observed, not claimed, on the button as on the question. */}
      <Button
        size="lg"
        type="button"
        variant="default"
        onClick={approve}
        disabled={!consent.ok}
        data-approve
        {...(join === null ? {} : { 'data-join': '' })}
      >
        {join === null
          ? `Send these to ${request.requester.origin}`
          : `Accept, and send these to ${request.requester.origin}`}
      </Button>
      <Button
        size="lg"
        type="button"
        variant="ghost"
        data-decline
        onClick={() => {
          channel?.refuse('declined');
          setChannelState({ of: 'waiting' });
        }}
      >
        {join === null ? 'Send nothing' : 'Do not accept'}
      </Button>
      <ConsentRefused consent={consent} />
    </div>
  );
}

/**
 * Its own screen, since a list with nothing in it asks nothing a person could answer. It always waits for a
 * press: a site that signs a person in without one could act as them.
 */
export function signInView(v: AskedScreen<SignInRequest>): ReactNode {
  const { setChannelState, channel, request, consent, approve, whoIsAsking, whichWallet } = v;
  return (
    <>
      <h1>Sign in</h1>

      {whoIsAsking}

      {whichWallet(
        'Which wallet answers',
        'Signing in tells them this wallet’s address and proves you hold it. It is ' +
          'the same address they would pay, which is the point, but it is a fact about ' +
          'you and it does not come back.'
      )}

      <Section
        list={false}
        box={false}
        aria-label="What you are agreeing to"
        title="What you are agreeing to"
        description="Nothing about you is sent. This is one question and one answer."
      >
        {/* The question names the origin the browser saw. The name the page gives itself stands in the card above,
         * as its own word. */}
        <p className="m-0 text-base text-foreground" data-sign-in-question>
          {`Do you want ${request.requester.origin} to know it is you?`}
        </p>
        <p className="m-0 text-sm text-muted-foreground">
          There is nothing to tick here and nothing to choose. They asked to be told that the person in front of them
          owns this wallet, and pressing the button below is the whole of the answer.
        </p>
      </Section>

      {/* No word here may suggest that this can be taken back. */}
      <StatusAlert tone="warning" role={null} title="What they learn, they keep">
        <p className="m-0">
          {`${request.requester.origin} will keep a signed statement that you were here, `}
          and the address it was signed by. This wallet can stop signing you in to them later. Nothing can take back
          what has gone.
        </p>
      </StatusAlert>

      <div className="flex flex-wrap gap-2">
        {/* The button names the origin too: a person in a hurry reads the headline and the button, and nothing
         * else. */}
        <Button
          size="lg"
          type="button"
          variant="default"
          onClick={approve}
          disabled={!consent.ok}
          data-approve
          data-sign-in
        >
          {`Sign in to ${request.requester.origin}`}
        </Button>
        <Button
          size="lg"
          type="button"
          variant="ghost"
          data-decline
          onClick={() => {
            channel?.refuse('declined');
            setChannelState({ of: 'waiting' });
          }}
        >
          Do not sign in
        </Button>
        <ConsentRefused consent={consent} />
      </div>
    </>
  );
}

/** One screen for details and for an invitation. An invitation's answer is sealed to a key in the ask, whose holder need
 * not be the page: answered in the clear it would give the address away. */
export function disclosureView(v: AskedScreen<DisclosureRequest | JoinRequest>): ReactNode {
  const { problem, request, rows, missingRequired, whoIsAsking, whichWallet } = v;
  /* The invitation, or null for an ask for details. */
  const join = request.kind === 'join' ? request : null;

  return (
    <>
      {/* An invitation is from somebody, so its heading names the one party this wallet saw: the page. */}
      {join === null ? (
        <h1>Share your details</h1>
      ) : (
        <h1 data-join-heading>
          {'Accept the invitation from '}
          <span className="font-mono break-all">{request.requester.origin}</span>
        </h1>
      )}

      {whoIsAsking}

      {/* Said before the list, because it changes who can read the rows below. The key is shown whole: nobody was
       * told one to compare a short form with, and this wallet cannot check whose it is. */}
      {join !== null && joinSealedTo({ join })}

      {whichWallet(
        join === null ? 'Which wallet is this about' : 'Which wallet you are joining as',
        join === null
          ? 'The details you send are signed by this wallet, so whoever receives them can ' +
              'check that the person telling them these facts is the person they are about ' +
              'to pay.'
          : 'What you send is signed by this wallet, so whoever opens it can check that the ' +
              'person telling them these facts is the person they are about to pay. It is ' +
              'also the wallet any address below is worked out from.'
      )}

      <Section
        list={false}
        box={false}
        aria-label="What they are asking for"
        title="What they are asking for"
        description="Approve each one. Saying no to an optional detail is a normal answer and they are told which ones you declined."
      >
        {problem !== null && (
          <StatusAlert tone="danger" title="Not added">
            {problem}
          </StatusAlert>
        )}
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {rows.map((row) => {
            return rowView({ ...v, row });
          })}
        </ul>
      </Section>

      {/* Whoever ends up holding the details is named: the page, or for an invitation the holder of its key.
       * Sealing decides who can read on the way, not what a reader keeps. */}
      {sentWarning({ ...v, join })}

      {/* Every row can be refused, the address on an invitation too. What that costs is said in its own words: the
       * company would have nowhere to pay. */}
      {missingRequired.length > 0 && missingNotice({ join, missingRequired })}

      {disclosureButtons({ ...v, join })}
    </>
  );
}
