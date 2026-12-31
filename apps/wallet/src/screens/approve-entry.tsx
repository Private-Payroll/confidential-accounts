/** What a window opened for a request shows while no wallet is open. */
import type { Channel, ChannelState, ChannelWindow, NotAskedWhy } from 'midnight-identity/profile/channel';
import { framingOf, listen } from 'midnight-identity/profile/channel';
import type { ReactNode } from 'react';
import { useEffect, useMemo, useState } from 'react';
import { Button } from 'vaults-ui';

import { forgetTheEnd, theEndHere } from '../actions/ended-here.js';
import { StatusAlert } from '../components/status.js';
import { ErrorNote, Moon, StatusNote } from '../components/ui.js';
import { EMBEDDER } from '../config.js';
import { quietConsentFor } from '../framing.js';
import { hrefOf } from '../routes.js';
import type { Phase } from '../session.js';
import { useSession } from '../session.js';
import { AnswerHolders, type HoldersReader } from './answer-holders.js';
import { ApproveWindow } from './approve-window.js';
import { ActOver, AskOver } from './ask-over.js';
import type { LabelReader } from './company-on-chain.js';
import { useFreshWhenAsked } from './fresh-when-asked.js';
import { thisWindow } from './this-window.js';

/**
 * What a window opened for a request shows while no wallet is open. It tells the asking page at once that a wallet is
 * listening, so a person who first has to make one is not given up on after the page's twenty seconds.
 */

/** Why the page did not ask, in this wallet's words: the page sends only which of these it was. */
const NOT_ASKED_SAYS: Readonly<Record<NotAskedWhy, string>> = Object.freeze({
  'signed-out': 'The page that opened this wallet stopped before asking anything: you are no longer signed in there.',
  'saved-keys-unread':
    'The page that opened this wallet stopped before asking anything: it could not read your saved keys from its service.',
  'saved-keys-older':
    'The page that opened this wallet stopped before asking anything: the saved keys its service handed back are older than the ones it last opened.',
  'ask-not-built':
    'The page that opened this wallet stopped before asking anything: it could not put together what it wanted to ask.'
});
const NOT_ASKED_UNNAMED = 'The page that opened this wallet stopped before asking anything.';

/**
 * What `entryFor` would have rendered for this phase, when the words below are not the right ones. Passed in rather
 * than derived, so `app.tsx` keeps the one decision about which screen a phase means.
 */
export interface ApproveEntryProps {
  readonly phase: Phase;
  readonly entry: ReactNode;
  /** The window this listens on. Injected so a test can drive a real origin. */
  readonly view?: ChannelWindow;
  readonly now?: () => number;
  /** The one page allowed to frame this wallet. Injected so a test can frame it. */
  readonly embedder?: string | null;
  /** How a holders ask reads the account. Injected so a test can answer it. */
  readonly readHolders?: HoldersReader;
  readonly readLabel?: LabelReader;
  /** Loads this page again. Injected so a test can watch it. */
  readonly loadAgain?: () => void;
}

const reloadThisPage = (): void => {
  window.location.reload();
};

/** Listens for the page's ask while the window is open: what has come of it, and the way to answer. */
function useChannel(
  view: ChannelWindow | undefined,
  now: () => number,
  embedder: string | null
): [ChannelState, Channel | null] {
  const [channelState, setChannelState] = useState<ChannelState>({ of: 'waiting' });
  const [channel, setChannel] = useState<Channel | null>(null);

  useEffect(() => {
    const target = view ?? thisWindow();
    let mine: Channel | null = null;
    const opened = listen(
      target,
      now,
      (state) => {
        setChannel(mine);
        setChannelState(state);
      },
      embedder
    );
    mine = opened;
    return () => opened.stop();
  }, [view, now, embedder]);
  return [channelState, channel];
}

/** An action's outcome is shown only until a different request comes in. */
function useTheEndUntilTheNext(asked: string | null): void {
  useEffect(() => {
    const end = theEndHere();
    if (asked !== null && end !== null && end.ended.nonce !== asked) forgetTheEnd();
  }, [asked]);
}

export function ApproveEntry({
  phase,
  entry,
  view,
  now = Date.now,
  embedder = EMBEDDER,
  readHolders,
  readLabel,
  loadAgain = reloadThisPage
}: ApproveEntryProps): ReactNode {
  const [channelState, channel] = useChannel(view, now, embedder);

  /* The origin, which is a fact, and not the name, which is a claim. */
  const askedBy = channelState.of === 'request' ? channelState.request.requester.origin : null;

  const asked = channelState.of === 'request' ? channelState.request.nonce : null;
  useTheEndUntilTheNext(asked);

  /* A framed wallet shows no control until the page it was built for has spoken, so no other page can put its buttons
   * under a press. */
  const framing = useMemo(() => framingOf(view ?? thisWindow(), embedder), [view, embedder]);
  const framed = framing.of === 'framed';
  /* A question about who holds a company comes to a page loaded for it alone, which is fresh. */
  const mayBeOld = framed && channelState.of === 'request' && channelState.request.kind !== 'holders';
  const looking = useFreshWhenAsked(phase.name, mayBeOld ? asked : null, loadAgain);
  /* A page asking who holds a company is answered with no wallet open: the answer is public, read off the chain here. */
  if (channelState.of === 'request' && channelState.request.kind === 'holders') {
    return (
      <AnswerHolders
        request={channelState.request}
        channel={channel}
        consent={quietConsentFor(framing)}
        now={now}
        {...(readHolders === undefined ? {} : { readHolders })}
      />
    );
  }
  if (channelState.of === 'not-asked') return <DidNotAsk why={channelState.why} />;
  const end = theEndHere();
  if (end !== null && (channelState.of !== 'request' || channelState.request.nonce === end.ended.nonce)) {
    return <ActOver end={end} framed={framed} />;
  }
  /* A request this wallet refused on arrival has been answered already: it is said, never waited for. */
  if (framed && channelState.of === 'refused') return <RefusedOnArrival says={channelState.error.message} />;
  /* An ask this window has already answered is finished; it is not waited for again. */
  if (framed && channelState.of !== 'request' && channel !== null && channel.over()) return <AskOver framed />;
  if (framed && channelState.of !== 'request') return <WaitingForTheAsk />;

  if (phase.name === 'locked' && channelState.of === 'request') {
    return (
      <ApproveWindow
        request={channelState.request}
        channel={channel}
        framing={framing}
        looking={looking}
        {...(readLabel === undefined ? {} : { readLabel })}
      />
    );
  }

  if (phase.name !== 'welcome') return entry;

  return <NoWalletYet askedBy={askedBy} framed={framed} looking={looking} />;
}

function DidNotAsk({ why }: { readonly why: NotAskedWhy | null }): ReactNode {
  return (
    <>
      <h1>The page did not ask</h1>
      <p className="lede" data-page-did-not-ask={why ?? ''}>
        {why === null ? NOT_ASKED_UNNAMED : NOT_ASKED_SAYS[why]} Nothing has been sent and nothing has been signed. The
        page says what to do next.
      </p>
    </>
  );
}

function RefusedOnArrival({ says }: { readonly says: string }): ReactNode {
  return (
    <>
      <h1 data-ask-refused>Nothing has been shared</h1>
      <StatusAlert tone="danger" title="This request was refused before you saw it">
        <p className="m-0">{says}</p>
      </StatusAlert>
    </>
  );
}

function WaitingForTheAsk(): ReactNode {
  return (
    <>
      <h1 data-waiting-for-ask>Waiting for the request</h1>
      <p className="lede">
        The page around this wallet is still preparing what it wants to ask. Nothing has been sent and nothing has been
        signed.
      </p>
    </>
  );
}

function NoWalletYet({
  askedBy,
  framed,
  looking
}: {
  readonly askedBy: string | null;
  readonly framed: boolean;
  readonly looking: boolean;
}): ReactNode {
  const { createAccount, busy, error } = useSession();
  return (
    <>
      <div className="hero">
        <Moon large />
        <h1>You have no wallet yet.</h1>
        <p className="lede" data-no-wallet-for-a-request>
          {askedBy === null
            ? 'The page that opened this window is asking you for something, and there is '
            : framed
              ? `${askedBy} is asking you for something, and there is `
              : `${askedBy} opened this window to ask you for something, and there is `}
          nothing in this browser to answer with. Make one here — it takes one touch — and the question is still waiting
          when you come back to it.
        </p>
        <p className="muted small">
          {framed
            ? 'Nothing has been sent and nothing has been agreed.'
            : 'Nothing has been sent and nothing has been agreed. The page that asked is still ' +
              'open behind this window, exactly where you left it.'}
        </p>
        <div className="actions">
          <Button
            type="button"
            size="lg"
            onClick={() => {
              void createAccount();
            }}
            disabled={looking || busy !== null}
          >
            Create your wallet
          </Button>
          <StatusNote message={busy} />
          <ErrorNote message={error} />
        </div>
      </div>

      <section className="card">
        <h2>Already have a wallet?</h2>
        <p className="muted small">
          It is in the browser you made it in. A wallet made in another browser, or on another machine, is not in this
          one — these are the two ways it gets here.
        </p>
        <div className="step">
          <div className="dot" aria-hidden="true">
            →
          </div>
          <div className="body">
            <h2>
              <a href={hrefOf('add-device')}>Move it onto this machine</a>
            </h2>
            <p className="muted small">Scan a code shown by a device that already has it, then compare two digits.</p>
          </div>
        </div>
        <div className="step">
          <div className="dot" aria-hidden="true">
            →
          </div>
          <div className="body">
            <h2>
              <a href={hrefOf('recover')}>Recover it from pieces</a>
            </h2>
            <p className="muted small">
              Gather enough of the pieces you placed, and the account comes back — even on a machine that never had it.
            </p>
          </div>
        </div>
      </section>
    </>
  );
}
