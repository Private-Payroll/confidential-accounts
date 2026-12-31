import type { Notice, NoticeKind, Opening } from 'midnight-identity/profile/inbox';
import { POLL_EVERY_MS } from 'midnight-identity/profile/inbox-poll';
import type { ReactNode } from 'react';
import { Button, Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle, EmptyState } from 'vaults-ui';

import type { InboxSnapshot } from '../accounts/inbox-live.js';
import { refreshInbox, useInbox } from '../accounts/inbox-live.js';
import { GLYPH } from '../glyphs.js';
import { StatusAlert } from './status.js';
import { CopyButton } from './ui.js';

/**
 * What is waiting for the person elsewhere. It only reports: nothing in a notice can be agreed to here, and a
 * sender's address is text and never a link, because the sender wrote it and nobody checked it.
 */

/** One sentence for each kind of notice, so a kind without one does not compile. */
export const NOTICE_SAYS: Record<NoticeKind, string> = {
  invitation: 'A company has invited you to join it.',
  proposal: 'A payment is waiting for someone to approve it.',
  seat: 'You have been made a signer.'
};

const asMoment = (ms: number): string =>
  new Date(ms).toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit'
  });

/** One notice. Every field is the sender's own word, and the row says so. */
function NoticeRow({ notice }: { readonly notice: Notice }): ReactNode {
  return (
    <div className="rounded-md border border-border p-3" data-notice={notice.kind}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-foreground">{NOTICE_SAYS[notice.kind]}</span>
        {/* CLAIMED, and said so. The sender's clock, not this browser's. */}
        <span className="text-xs text-muted-foreground">said to be from {asMoment(notice.at)}</span>
      </div>
      {/* The sender's own words, as text and never larger than a fact. */}
      <p className="mb-0 mt-2 text-sm text-foreground">
        {notice.from.name} <span className="text-muted-foreground">({notice.from.rdns})</span> says this is waiting for
        you.
      </p>
      {notice.says !== undefined && <p className="mb-0 mt-1 text-sm text-muted-foreground">{notice.says}</p>}
      <p className="mb-0 mt-2 text-xs text-muted-foreground" data-go-there-yourself>
        Nothing here approves anything and nothing has been sent. To act on it, go to this address yourself: this wallet
        has not checked that it belongs to whoever wrote to you, and does not link to it:
      </p>
      <p className="mb-0 mt-1 flex flex-wrap items-center gap-2">
        <span className="font-mono text-sm break-all" data-notice-where>
          {notice.where}
        </span>
        <CopyButton kit text={notice.where} label="Copy the address" copied="Copied" />
      </p>
    </div>
  );
}

/**
 * An item this wallet could not open. It is said to be there, never dropped: not read and nothing there are
 * different facts.
 */
function UnopenableRow({ opening }: { readonly opening: Extract<Opening, { of: 'unopenable' }> }): ReactNode {
  return (
    <StatusAlert tone="warning" title="Something is here that this wallet cannot open" role={null}>
      <p className="m-0 text-sm" data-unopenable-why>
        {opening.why}
      </p>
      <p className="m-0 text-sm text-muted-foreground">
        It is not being hidden and it is not empty. It is here, and this wallet could not read it. The host cannot read
        it either.
      </p>
      <p className="m-0 text-xs text-muted-foreground">
        The host calls it <span className="font-mono break-all">{opening.id}</span>, which is the host&rsquo;s own
        reference and not anything the sender wrote.
      </p>
    </StatusAlert>
  );
}

/** What the host learns by being asked, said beside the control that asks. */
function WhatTheHostLearns({ host }: { readonly host: string }): ReactNode {
  const seconds = Math.round(POLL_EVERY_MS / 1000);
  return (
    <p className="m-0 text-xs text-muted-foreground" data-what-the-host-learns>
      While this wallet is open it asks {host} for your inbox about every {seconds} seconds, and <em>Check now</em> asks
      again. {host} cannot read a word of what it holds: every item is sealed to this wallet and opened here. What it
      does learn is when you look and how often, and that everything written to you is written to one address, so it can
      tell that every company writing to you is writing to the same person. Nothing is asked when the wallet is shut.
    </p>
  );
}

/** Split out so the card renders one thing per state and nothing decides twice. */
function Body({ view }: { readonly view: InboxSnapshot['view'] }): ReactNode {
  if (view.of === 'no-host') {
    return (
      /* The kit's `EmptyState` puts its children inside its own `<p>`,
       * so the words go in as text rather than as a second paragraph. */
      <EmptyState icon={GLYPH.inbox} title="Nothing is being asked">
        This build has no inbox host. Nothing is polled, nothing is sent, and there is nowhere for an item to come from,
        which is a different thing from an inbox that is empty, and a different thing again from a host that did not
        answer.
      </EmptyState>
    );
  }
  if (view.of === 'never-asked') {
    return <p className="m-0 text-sm text-muted-foreground">Not asked yet.</p>;
  }
  if (view.of === 'asking') {
    return <p className="m-0 text-sm text-muted-foreground">Asking&hellip;</p>;
  }
  if (view.of === 'failed') {
    return (
      <StatusAlert tone="danger" title="The inbox could not be reached" role={null}>
        <p className="m-0 text-sm">{view.why}</p>
        <p className="m-0 text-sm text-muted-foreground">
          This is not an empty inbox. It is a question that got no answer, so nothing is known either way about what is
          waiting.
        </p>
      </StatusAlert>
    );
  }
  if (view.openings.length === 0) {
    return (
      <EmptyState icon={GLYPH.inbox} title="Nothing is waiting">
        Asked at {asMoment(view.at)} and the host held nothing for you.
      </EmptyState>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      {view.openings.map((opening, at) => (
        <div key={`${opening.id}-${String(at)}`}>
          {opening.of === 'notice' ? <NoticeRow notice={opening.notice} /> : <UnopenableRow opening={opening} />}
        </div>
      ))}
      <p className="m-0 text-xs text-muted-foreground">Asked at {asMoment(view.at)}.</p>
    </div>
  );
}

export function InboxCard(): ReactNode {
  const { view, host } = useInbox();
  return (
    <Card>
      <CardHeader>
        <CardTitle role="heading" aria-level={3}>
          Waiting for you elsewhere
        </CardTitle>
        <CardDescription>
          Sealed notices that something is waiting. Nothing on this card approves anything: each one names a place to
          go, and the approval happens there.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Body view={view} />
      </CardContent>
      <CardFooter className="flex flex-col items-start gap-2">
        {host === null ? (
          <p className="m-0 text-xs text-muted-foreground" data-no-host-yet>
            When an inbox host exists, this is where this card will name it and say what it learns by being asked.
          </p>
        ) : (
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                refreshInbox();
              }}
            >
              Check now
            </Button>
            <WhatTheHostLearns host={host} />
          </>
        )}
      </CardFooter>
    </Card>
  );
}
