/* What is shown with nothing to approve: an ask that was swapped, details that cannot be read, a refused request,
 * and the wait for one. */
import type { ChannelState } from 'midnight-identity/profile/channel';
import type { Ask } from 'midnight-identity/profile/request';
import type { Opened } from 'midnight-identity/profile/seal';
import type { ReactNode } from 'react';

import { StatusAlert } from '../components/status.js';
import { UnopenableDetails } from '../components/unopenable-details.js';
import { hrefOf } from '../routes.js';
import type { Screen, ScreenAsking } from './approve-shape.js';
import { thisWindow } from './this-window.js';

/* An ask that differs from the one approved before the passkey has already been refused; it is said, never shown
 * with a button. */
export function swappedView(v: ScreenAsking<Ask>): ReactNode {
  const { request, say } = v;
  return (
    <>
      <h1 data-not-what-was-approved>{say('ask.swapped-title')}</h1>
      <StatusAlert tone="danger" title={say('ask.swapped-title')}>
        <p className="m-0">{say('ask.swapped', { origin: request.requester.origin })}</p>
      </StatusAlert>
    </>
  );
}

/* Only this wallet's own record reaches this: another wallet's details in this browser are kept under their own name and
 * never stop this one answering. */
export function unopenableView(v: {
  readonly opened: Extract<Opened, { of: 'unopenable' }>;
  readonly startAfresh: () => Promise<void>;
}): ReactNode {
  return (
    <>
      <h1>Nothing has been shared</h1>
      <UnopenableDetails code={v.opened.code} startAfresh={v.startAfresh}>
        Nothing has been sent and nothing has been changed.
      </UnopenableDetails>
    </>
  );
}

export function refusedView(v: { readonly channelState: Extract<ChannelState, { of: 'refused' }> }): ReactNode {
  const { channelState } = v;
  return (
    <>
      <h1>Nothing has been shared</h1>
      <StatusAlert tone="danger" title="This request was refused before you saw it">
        <p className="m-0">{channelState.error.message}</p>
      </StatusAlert>
      <p style={{ marginTop: '1.5rem' }}>
        <a href={hrefOf('home')}>← Your wallet</a>
      </p>
    </>
  );
}

export function noRequestView(v: Pick<Screen, 'view' | 'framing'>): ReactNode {
  const { view, framing } = v;
  /* A page opens this window inside the click, before its ask is ready, so it says that it waits. The browser alone
   * says that another window opened it, and who asks is not known yet. */
  const here = view ?? thisWindow();
  /* A frame has no opener. Only the page this wallet was built to sit in counts: any other frame was refused before
   * this is drawn. */
  if (here.opener || framing.of === 'framed') {
    return (
      <>
        <h1 data-waiting-for-ask>Waiting for the request</h1>
        <p className="lede">
          The application that opened this window is still preparing what it wants to ask. Nothing has been sent and
          nothing has been signed.
        </p>
        <p className="m-0 text-sm text-muted-foreground">
          When it arrives, this wallet will tell you where the page actually came from, and nothing leaves here until
          you press something.
        </p>
        <p style={{ marginTop: '1.5rem' }}>
          <a href={hrefOf('home')}>← Your wallet</a>
        </p>
      </>
    );
  }
  return (
    <>
      <h1>Nothing is asking</h1>
      <p className="lede">
        Nothing is asking for anything. This screen appears when an application opens your wallet to sign you in, or to
        ask for details about you. It will name itself, and this wallet will tell you where it actually came from.
      </p>
      <p style={{ marginTop: '1.5rem' }}>
        <a href={hrefOf('home')}>← Your wallet</a>
      </p>
    </>
  );
}
