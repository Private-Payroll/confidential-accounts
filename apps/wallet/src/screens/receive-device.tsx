/** Adding a device, on the one that wants the wallet; the other one's side is `add-device.tsx`. */
import type { PairingRequest } from 'midnight-identity';
import { answerCommitment, askToPair, checkAndShow, numbersMatch, PairingError } from 'midnight-identity';
import type { FormEvent, ReactNode } from 'react';
import { useState } from 'react';
import { Button, Input, Label, useText } from 'vaults-ui';

import { ScanInput } from '../components/code-reader.js';
import { CodeRun } from '../components/code-run.js';
import { StatusAlert } from '../components/status.js';
import { ErrorNote } from '../components/ui.js';
import { isOutOfTime, useRefusals, useTimeOut, whyNotAdded } from '../lib/refusals.js';
import { hrefOf } from '../routes.js';
import { useSession } from '../session.js';
import { arrivingFromDevice, OpenerNotLoaded } from '../session/arriving.js';
import { useIdleClock } from '../session/idle-clock.js';
import { ArrivingHere } from './arriving-here.js';
import { CameBackHere } from './came-back.js';
import { liveFind } from './companies-found-again.js';

/** Where this side stands. It is state of this screen alone, and nothing of a pairing is ever written. */
type Step =
  | { readonly of: 'intro' }
  | { readonly of: 'code'; readonly request: PairingRequest }
  | { readonly of: 'nonce'; readonly request: PairingRequest; readonly nonce: string }
  | { readonly of: 'digits'; readonly request: PairingRequest; readonly answer: string }
  | { readonly of: 'last'; readonly request: PairingRequest; readonly answer: string; readonly digits: string }
  | { readonly of: 'stopped' | 'out-of-time' };

interface At {
  readonly go: (next: Step) => void;
  /** Runs what may refuse a part the other device showed, and says why where it does. */
  readonly tried: (act: () => void) => void;
  readonly outOfTime: () => void;
}

/** The screen on the device that wants the wallet; only a person carries the number between the two. */
export function ReceiveDevice(): ReactNode {
  const { arriving, cameBack } = useSession();
  if (arriving !== null) return <ArrivingHere arriving={arriving} />;
  if (cameBack !== null) return <CameBackHere cameBack={cameBack} find={liveFind} />;
  return <Pairing />;
}

function Pairing(): ReactNode {
  const say = useText();
  const [step, setStep] = useState<Step>({ of: 'intro' });
  const outOfTime = (): void => setStep({ of: 'out-of-time' });
  const [why, tried, setWhy] = useRefusals(outOfTime);
  useTimeOut('request' in step ? step.request : null, outOfTime);
  const go = (next: Step): void => {
    setWhy(null);
    setStep(next);
  };
  const at: At = { go, tried, outOfTime };
  // From the numbers on, this page holds what opens the wallet as soon as it arrives, so it waits no longer than an
  // open wallet does.
  useIdleClock(step.of === 'last' ? step.request : null, () => {
    setStep({ of: 'intro' });
    setWhy(say('arriving.dropped'));
  });
  return (
    <div className="flex flex-col gap-5">
      <TheStep step={step} at={at} />
      <ErrorNote message={why} />
      {'request' in step && (
        <div>
          <Button type="button" variant="ghost" onClick={() => go({ of: 'intro' })}>
            {say('pair.start-again')}
          </Button>
        </div>
      )}
    </div>
  );
}

function TheStep({ step, at }: { readonly step: Step; readonly at: At }): ReactNode {
  switch (step.of) {
    case 'intro':
      return <Intro at={at} />;
    case 'code':
      return <ShowTheKey request={step.request} at={at} />;
    case 'nonce':
      return <ShowTheNonce {...step} at={at} />;
    case 'digits':
      return <TypeTheirNumber {...step} at={at} />;
    case 'last':
      return <ReadTheWallet {...step} at={at} />;
    case 'stopped':
      return <Stopped at={at} />;
    case 'out-of-time':
      return <OutOfTime at={at} />;
  }
}

function Intro({ at }: { readonly at: At }): ReactNode {
  const say = useText();
  return (
    <>
      <h1 className="m-0">{say('receive.title')}</h1>
      <p className="m-0 text-muted-foreground">{say('receive.what')}</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={() => at.go({ of: 'code', request: askToPair(Date.now()) })}>
          {say('receive.show')}
        </Button>
        <Button asChild variant="ghost">
          <a href={hrefOf('recover')}>{say('receive.no-other')}</a>
        </Button>
      </div>
    </>
  );
}

function ShowTheKey({ request, at }: { readonly request: PairingRequest; readonly at: At }): ReactNode {
  const say = useText();
  return (
    <>
      <h1 className="m-0">{say('receive.title')}</h1>
      <p className="m-0 text-muted-foreground">{say('receive.point')}</p>
      <CodeRun payload={request.code} caption={say('receive.its-codes')} testId="receive-code" />
      <h2 className="m-0">{say('receive.then-read')}</h2>
      <ScanInput
        label={say('receive.first-code')}
        actionLabel={say('pair.use-it')}
        onPayload={(commitment) =>
          at.tried(() => at.go({ of: 'nonce', ...answerCommitment(request, { commitment }, Date.now()) }))
        }
      />
    </>
  );
}

function ShowTheNonce({
  request,
  nonce,
  at
}: {
  readonly request: PairingRequest;
  readonly nonce: string;
  readonly at: At;
}): ReactNode {
  const say = useText();
  return (
    <>
      <h1 className="m-0">{say('receive.answer')}</h1>
      <CodeRun payload={nonce} caption={say('receive.its-codes')} testId="receive-nonce" />
      <h2 className="m-0">{say('receive.then-read-more')}</h2>
      <ScanInput
        label={say('receive.second-codes')}
        actionLabel={say('pair.use-it')}
        onPayload={(answer) =>
          at.tried(() => {
            checkAndShow(request, answer, Date.now());
            at.go({ of: 'digits', request, answer });
          })
        }
      />
    </>
  );
}

/**
 * The other screen's number is typed, and this one's is never shown before the two are the same: a person who could copy it
 * would confirm nothing. It may be typed once more, for a slip; a second that differs ends the pairing here.
 */
function TypeTheirNumber({
  request,
  answer,
  at
}: {
  readonly request: PairingRequest;
  readonly answer: string;
  readonly at: At;
}): ReactNode {
  const say = useText();
  const [typed, setTyped] = useState('');
  const [differed, setDiffered] = useState(false);
  const compares = (): void => {
    try {
      const matched = numbersMatch(request, answer, typed, Date.now());
      at.go({ of: 'last', request: matched, answer, digits: typed.trim() });
    } catch (cause) {
      if (!(cause instanceof PairingError && cause.code === 'digits-do-not-match')) throw cause;
      if (differed) at.go({ of: 'stopped' });
      setTyped('');
      setDiffered(true);
    }
  };
  const compare = (event: FormEvent): void => {
    event.preventDefault();
    at.tried(compares);
  };
  return (
    <form className="flex flex-col gap-5" onSubmit={compare}>
      <h1 className="m-0">{say('receive.type')}</h1>
      {differed ? (
        <StatusAlert tone="warning" role="alert" title={say('receive.differ')}>
          {say('receive.differ-what')}
        </StatusAlert>
      ) : (
        <p className="m-0 text-muted-foreground">{say('receive.type-how')}</p>
      )}
      <div className="flex flex-col gap-2">
        <Label htmlFor="typed-digits">{say('receive.their-number')}</Label>
        <Input
          id="typed-digits"
          className="w-24 text-center font-mono text-2xl"
          inputMode="numeric"
          autoComplete="off"
          maxLength={2}
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={typed.trim().length < 2}>
          {say('receive.compare')}
        </Button>
        {differed && (
          <Button type="button" variant="destructive" onClick={() => at.go({ of: 'stopped' })}>
            {say('receive.stop')}
          </Button>
        )}
      </div>
    </form>
  );
}

/** The numbers are the same. The sealed wallet is opened once, when the last of its codes is in. */
function ReadTheWallet({
  request,
  answer,
  digits,
  at
}: {
  readonly request: PairingRequest;
  readonly answer: string;
  readonly digits: string;
  readonly at: At;
}): ReactNode {
  const say = useText();
  const { arrives } = useSession();
  const [why, setWhy] = useState<string | null>(null);
  const opens = async (sealed: string): Promise<void> => {
    setWhy(null);
    try {
      arrives(await arrivingFromDevice(request, answer, { sealed }));
    } catch (cause) {
      if (isOutOfTime(cause)) at.outOfTime();
      else setWhy(cause instanceof OpenerNotLoaded ? say('receive.no-opener') : whyNotAdded(say, cause));
    }
  };
  return (
    <>
      <StatusAlert tone="success" role="status" title={say('receive.same', { digits })} />
      <h1 className="m-0">{say('receive.read-wallet')}</h1>
      <p className="m-0 text-muted-foreground">{say('receive.read-wallet-how')}</p>
      <ScanInput
        label={say('receive.wallet-codes')}
        actionLabel={say('pair.use-it')}
        onPayload={(sealed) => void opens(sealed)}
      />
      <ErrorNote message={why} />
      <p className="m-0 text-sm text-muted-foreground">{say('pair.closes')}</p>
    </>
  );
}

function Stopped({ at }: { readonly at: At }): ReactNode {
  const say = useText();
  return (
    <>
      <h1 className="m-0">{say('receive.stopped')}</h1>
      <p className="m-0 text-muted-foreground">
        {say('receive.stopped-what')} {say('receive.stopped-there')}
      </p>
      <p className="m-0 text-muted-foreground">{say('pair.stopped-how')}</p>
      <div>
        <Button type="button" onClick={() => at.go({ of: 'intro' })}>
          {say('pair.start-again')}
        </Button>
      </div>
    </>
  );
}

function OutOfTime({ at }: { readonly at: At }): ReactNode {
  const say = useText();
  return (
    <>
      <h1 className="m-0">{say('pair.out-of-time')}</h1>
      <p className="m-0 text-muted-foreground">{say('pair.out-of-time-how')}</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={() => at.go({ of: 'intro' })}>
          {say('pair.start-again')}
        </Button>
        <Button asChild variant="ghost">
          <a href={hrefOf('home')}>{say('receive.back')}</a>
        </Button>
      </div>
    </>
  );
}
