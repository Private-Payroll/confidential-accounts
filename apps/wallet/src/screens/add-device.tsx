/** Adding a device, on the one that has the wallet; the other one's side is `receive-device.tsx`. */
import type { PendingOffer, Reveal, Secret } from 'midnight-identity';
import { beginOffer, revealAndShow } from 'midnight-identity';
import { walletIdOf } from 'midnight-identity/store';
import type { ReactNode } from 'react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Button, useText } from 'vaults-ui';

import { triesIn } from '../accounts/conversions-that-came.js';
import { useDrawn } from '../accounts/drawn.js';
import { followSendsBeingMade, isMakingOne } from '../chain/sends-being-made.js';
import { ScanInput } from '../components/code-reader.js';
import { CodeRun } from '../components/code-run.js';
import { PasskeyNotUsed } from '../components/passkey-not-used.js';
import { StatusAlert } from '../components/status.js';
import { StaysHere } from '../components/stays-behind.js';
import { ErrorNote } from '../components/ui.js';
import { isOutOfTime, useRefusals, useTimeOut, whyNotAdded } from '../lib/refusals.js';
import { hrefOf, parseRoute } from '../routes.js';
import { useSession } from '../session.js';
import { nameOfSend, type SealedToGo, walletSealedFor } from '../session/sealed-for.js';

/** A wallet that was sealed, and whether for a second time, since a payment left after the codes made first. */
interface Sent {
  readonly sent: SealedToGo;
  readonly isAgain: boolean;
}

/**
 * Where this device has got to. The step is kept only by this screen: leaving it ends the pairing, and none of it is
 * saved.
 */
type Step =
  | { readonly of: 'scan' }
  | { readonly of: 'commitment'; readonly pending: PendingOffer }
  | { readonly of: 'digits'; readonly pending: PendingOffer; readonly reveal: Reveal }
  | (Sent & { readonly of: 'sealed'; readonly pending: PendingOffer })
  | (Sent & { readonly of: 'done' })
  | { readonly of: 'stopped' | 'locked' }
  | { readonly of: 'out-of-time'; readonly isAgain: boolean };

type Go = (next: Step) => void;

/** The wallet that was locked in the middle of this, so that its person is told when it is open again. */
let lockedInTheMiddle: string | null = null;

/**
 * Starts at the first step, or at the one that says a lock stopped the last try. Leaving the page by a link counts as
 * leaving on purpose.
 */
function useSteps(walletId: string): readonly [Step, Go] {
  const [step, go] = useState<Step>(() => ({ of: lockedInTheMiddle === walletId ? 'locked' : 'scan' }));
  const now = useRef(step);
  useEffect(() => {
    now.current = step;
  }, [step]);
  useEffect(() => {
    lockedInTheMiddle = null;
    return () => {
      const isHere = parseRoute(window.location.hash).name === 'offer-device';
      if (isHere && 'pending' in now.current) lockedInTheMiddle = walletId;
    };
  }, [walletId]);
  return [step, go];
}

/** The screen on the device that has the wallet: read the new device's key, compare the numbers, send. */
export function OfferDevice({ secret }: { readonly secret: Secret }): ReactNode {
  const say = useText();
  const [step, go] = useSteps(walletIdOf(secret));
  // The last codes stay: whether they still open is for the new device to say, by a clock of its own.
  useTimeOut(step.of === 'commitment' || step.of === 'digits' ? step.pending : null, () =>
    go({ of: 'out-of-time', isAgain: false })
  );
  switch (step.of) {
    case 'scan':
      return <Scan go={go} />;
    case 'commitment':
      return <Committed pending={step.pending} go={go} />;
    case 'digits':
      return <Digits {...step} secret={secret} go={go} />;
    case 'sealed':
      return <Sealed key={step.sent.sealed} {...step} secret={secret} go={go} />;
    case 'done':
      return <NowFinishThere {...step} walletId={walletIdOf(secret)} />;
    case 'stopped':
      return <Stopped title="offer.stopped" says={['offer.stopped-what', 'pair.stopped-how']} go={go} />;
    case 'locked':
      return <Stopped title="offer.locked" says={['offer.locked-what']} go={go} />;
    case 'out-of-time':
      return (
        <Stopped title="pair.out-of-time" says={['pair.out-of-time-how']} go={go}>
          {step.isAgain && <StatusAlert tone="warning" role={null} title={say('offer.first-codes')} />}
        </Stopped>
      );
  }
}

function BackToTheWallet({ name }: { readonly name: string }): ReactNode {
  return (
    <div>
      <Button asChild variant="ghost">
        <a href={hrefOf('home')}>{name}</a>
      </Button>
    </div>
  );
}

function Scan({ go }: { readonly go: Go }): ReactNode {
  const say = useText();
  const [why, tried] = useRefusals(() => go({ of: 'out-of-time', isAgain: false }));
  return (
    <div className="flex flex-col gap-5">
      <h1 className="m-0">{say('offer.title')}</h1>
      <p className="m-0 text-muted-foreground">{say('offer.how')}</p>
      <ScanInput
        label={say('offer.their-key')}
        actionLabel={say('pair.use-it')}
        onPayload={(code) => tried(() => go({ of: 'commitment', pending: beginOffer(code, Date.now()).pending }))}
      />
      <ErrorNote message={why} />
      <BackToTheWallet name={say('pair.back')} />
    </div>
  );
}

function Committed({ pending, go }: { readonly pending: PendingOffer; readonly go: Go }): ReactNode {
  const say = useText();
  const [why, tried] = useRefusals(() => go({ of: 'out-of-time', isAgain: false }));
  return (
    <div className="flex flex-col gap-5">
      <h1 className="m-0">{say('offer.first-code')}</h1>
      <CodeRun payload={pending.commitment} caption={say('offer.point-theirs')} testId="offer-commitment" />
      <h2 className="m-0">{say('offer.then-read')}</h2>
      <ScanInput
        label={say('offer.their-answer')}
        actionLabel={say('pair.use-it')}
        onPayload={(nonce) =>
          tried(() => go({ of: 'digits', pending, reveal: revealAndShow(pending, nonce, Date.now()) }))
        }
      />
      <ErrorNote message={why} />
      <BackToTheWallet name={say('pair.leave')} />
    </div>
  );
}

/** Asks for the passkey, then seals the wallet with its records as they are at that moment. */
function useSending(pending: PendingOffer, secret: Secret, go: Go) {
  const say = useText();
  const { askAgain } = useSession();
  const [state, setState] = useState<'ready' | 'asking' | 'not-used'>('ready');
  const [why, setWhy] = useState<string | null>(null);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const walletId = walletIdOf(secret);
  const isPaying = useSyncExternalStore(followSendsBeingMade, () => isMakingOne(walletId));
  const send = async (): Promise<void> => {
    setState('asking');
    setWhy(null);
    try {
      pending.saidToMatch(Date.now());
      const proved = await askAgain('add-device');
      if (!here.current) return;
      if (proved === null) {
        setState('not-used');
        return;
      }
      setState('ready');
      // A payment may be leaving right now. Its record might not go with the wallet, and the new device would then let
      // it be made again.
      if (isMakingOne(walletId)) setWhy(say('offer.paying'));
      else {
        const sent = await walletSealedFor(proved, pending, secret);
        if (here.current) go({ of: 'sealed', pending, sent, isAgain: false });
      }
    } catch (cause) {
      if (!here.current) return;
      setState('ready');
      if (isOutOfTime(cause)) go({ of: 'out-of-time', isAgain: false });
      else setWhy(whyNotAdded(say, cause));
    }
  };
  return { state, why, isPaying, send };
}

/** The number, and the wallet sealed only once the person says that both screens show it and uses their passkey. */
function Digits({
  pending,
  reveal,
  secret,
  go
}: {
  readonly pending: PendingOffer;
  readonly reveal: Reveal;
  readonly secret: Secret;
  readonly go: Go;
}): ReactNode {
  const say = useText();
  const { state, why, isPaying, send } = useSending(pending, secret, go);
  const walletId = walletIdOf(secret);
  return (
    <div className="flex flex-col gap-5">
      <h1 className="m-0">{say('offer.second-codes')}</h1>
      <CodeRun payload={reveal.answer} caption={say('offer.point-theirs')} testId="offer-reveal" />
      <p className="m-0">{say('offer.type-there')}</p>
      <div className="digits-big" data-testid="offer-digits" aria-label={say('pair.this-number')}>
        {reveal.digits}
      </div>
      <StatusAlert tone="warning" role={null} title={say('offer.only-yours')}>
        {say('offer.only-yours-why')}
      </StatusAlert>
      <StaysHere walletId={walletId} />
      <p className="m-0 text-muted-foreground">{say('offer.other-tab')}</p>
      {isPaying && <StatusAlert role="status" title={say('offer.paying')} />}
      {state === 'not-used' && <PasskeyNotUsed nothingWas="sent" walletId={walletId} />}
      <ErrorNote message={why} />
      <h2 className="m-0">{say('offer.same-number')}</h2>
      <div className="match-actions">
        <Button type="button" disabled={state === 'asking' || isPaying} onClick={() => void send()}>
          {say('offer.yes')}
        </Button>
        <Button type="button" variant="destructive" onClick={() => go({ of: 'stopped' })}>
          {say('offer.no')}
        </Button>
      </div>
    </div>
  );
}

/** Whether a payment was written down since the wallet was sealed, by this tab or by another. */
function useLeftSince(walletId: string, { sendsSeen, triesSeen }: SealedToGo): boolean {
  const sends = useDrawn(walletId, 'sends') ?? [];
  const conversions = useDrawn(walletId, 'conversions') ?? [];
  return sends.some((row) => !sendsSeen.has(nameOfSend(row))) || triesIn(conversions).some((id) => !triesSeen.has(id));
}

/** A payment that the new device cannot know of. @param children what can still be done about it. */
function LeftSince({ children }: { readonly children?: ReactNode }): ReactNode {
  const say = useText();
  return (
    <StatusAlert tone="warning" role="alert" title={say('offer.left-since')}>
      <p className="m-0">{say('offer.left-since-what')}</p>
      {children}
    </StatusAlert>
  );
}

function Sealed({
  sent,
  isAgain,
  pending,
  secret,
  go
}: Sent & {
  readonly pending: PendingOffer;
  readonly secret: Secret;
  readonly go: Go;
}): ReactNode {
  const say = useText();
  const walletId = walletIdOf(secret);
  const { state, why, isPaying, send } = useSending(pending, secret, (next) =>
    go('isAgain' in next ? { ...next, isAgain: true } : next)
  );
  const leftSince = useLeftSince(walletId, sent);
  return (
    <div className="flex flex-col gap-5">
      <h1 className="m-0">{say('offer.last-codes')}</h1>
      <p className="m-0 text-muted-foreground">{say('offer.last-what')}</p>
      {leftSince && (
        <LeftSince>
          <p className="m-0 mt-1">{say('offer.make-again-if')}</p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="mt-3"
            disabled={state === 'asking' || isPaying}
            onClick={() => void send()}
          >
            {say('offer.make-again')}
          </Button>
        </LeftSince>
      )}
      {isPaying && <StatusAlert role="status" title={say('offer.paying-again')} />}
      {state === 'not-used' && (
        <PasskeyNotUsed nothingWas="made-again" walletId={walletId}>
          <p className="m-0">{say('offer.codes-as-before')}</p>
        </PasskeyNotUsed>
      )}
      <ErrorNote message={why} />
      <CodeRun payload={sent.sealed} caption={say('offer.point-theirs')} testId="offer-sealed" />
      {sent.isWithoutDetails && <StatusAlert role={null} title={say('offer.no-details')} />}
      <StatusAlert tone="warning" role={null} title={say('offer.do-not-send')}>
        {say('offer.do-not-send-why')}
      </StatusAlert>
      <StaysHere walletId={walletId} />
      <p className="m-0 text-sm text-muted-foreground">{say('pair.closes')}</p>
      <div>
        <Button type="button" onClick={() => go({ of: 'done', sent, isAgain })}>
          {say('offer.has-them')}
        </Button>
      </div>
    </div>
  );
}

function NowFinishThere({ sent, isAgain, walletId }: Sent & { readonly walletId: string }): ReactNode {
  const say = useText();
  const leftSince = useLeftSince(walletId, sent);
  return (
    <div className="flex flex-col gap-5">
      <h1 className="m-0">{say('offer.finish')}</h1>
      <p className="m-0 text-muted-foreground">{say('offer.finish-how')}</p>
      {leftSince && <LeftSince />}
      {isAgain && <StatusAlert tone="warning" role={null} title={say('offer.first-codes')} />}
      <StatusAlert tone="warning" role={null} title={say('offer.do-not-clear')}>
        {say('offer.do-not-clear-why')}
      </StatusAlert>
      <StaysHere walletId={walletId} />
      <BackToTheWallet name={say('words.to-wallet')} />
    </div>
  );
}

/** It ended with nothing sent. @param says why, and what to do. */
function Stopped({
  title,
  says,
  go,
  children
}: {
  readonly title: string;
  readonly says: readonly string[];
  readonly go: Go;
  readonly children?: ReactNode;
}): ReactNode {
  const say = useText();
  return (
    <div className="flex flex-col gap-5">
      <h1 className="m-0">{say(title)}</h1>
      {says.map((key) => (
        <p key={key} className="m-0 text-muted-foreground">
          {say(key)}
        </p>
      ))}
      {children}
      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={() => go({ of: 'scan' })}>
          {say('pair.start-again')}
        </Button>
        <BackToTheWallet name={say('pair.back')} />
      </div>
    </div>
  );
}
