/** The screen an action runs on: an Approve of its own where one is due, its steps while it runs with Stop at every one,
 * and the one question a step may ask. The wallet locks itself when the action ends. */
import type { Identity, Secret } from 'midnight-identity/keys/derivation';
import type { ActingChannel, Framing } from 'midnight-identity/profile/channel';
import type { ActRequest } from 'midnight-identity/profile/request';
import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { Button, useText } from 'vaults-ui';

import { StopBar } from '../components/ask-bar.js';
import { bringsMoney, useBeforeMoney, useDepositCheck } from '../components/before-money.js';
import { type Consent, FRAMING } from '../framing.js';
import { ConsentRefused } from '../screens/approve-consent-refused.js';
import { liveLabelReader } from '../screens/company-on-chain.js';
import { JustMadeHere } from '../screens/just-made-here.js';
import { useSession } from '../session.js';
import { ActWhatItDoes, AskHeadline, InItsOwnWords, type ShownState, useShown } from './act-said-in-its-window.js';
import type { Asks } from './action-run-shapes.js';
import { ActionSteps } from './action-steps.js';
import { ConfirmWhatWasRead } from './confirm-what-was-read.js';
import type { ActionDefinition, OwnWords, WalletRecord, Words } from './definition.js';
import { keepTheEnd } from './ended-here.js';
import { stepsOf } from './how-it-ended.js';
import type { RunState } from './run.js';
import { runAction } from './run.js';
import { stateWhileItRuns, type StepShown, stepsShown } from './step-words.js';
import { say } from './window-lines.js';

/** What running an action needs of its window. */
interface ActionToRun {
  readonly request: ActRequest;
  readonly action: ActionDefinition;
  readonly channel: ActingChannel | null;
  readonly identity: Identity;
  readonly secret: Secret;
  readonly now: () => number;
  /** This wallet's own record of the companies it started, for an action that reads or adds to it. */
  readonly wallet?: WalletRecord | undefined;
  /** The account the person chose in the window, for an action that pays from it. */
  readonly account?: number | undefined;
}

/** A question a step waits on the person for, with how to answer it. */
interface Asked {
  readonly lines: readonly Words[];
  readonly asks: Asks;
  readonly answer: (yes: boolean) => void;
}

/** The action run once `go` is set, on this screen alone: it stops when the screen is put away, and its end locks the wallet. */
function useActionRun(
  { request, action, channel, identity, secret, now, wallet, account }: ActionToRun,
  go: boolean,
  own: OwnWords | null
): { readonly state: RunState | null; readonly asked: Asked | null; readonly halt: () => void } {
  const {
    lock,
    idle: { whileWorking }
  } = useSession();
  const [state, setState] = useState<RunState | null>(null);
  const [asked, setAsked] = useState<Asked | null>(null);
  const stop = useRef<AbortController | null>(null);
  const started = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      /* Put away for good, not only re-run: the action stops with the screen that runs it. */
      setTimeout(() => {
        if (!mounted.current) stop.current?.abort();
      }, 0);
    };
  }, []);

  useEffect(() => {
    if (!go || channel === null || started.current) return;
    started.current = true;
    const halt = new AbortController();
    stop.current = halt;
    const ran = runAction({
      definition: action,
      request,
      channel,
      held: {
        identity,
        secret,
        ...(wallet === undefined ? {} : { wallet }),
        ...(account === undefined ? {} : { account })
      },
      stop: halt.signal,
      now,
      watch: (next) => {
        if (mounted.current) setState(next);
      },
      confirm: (lines, cut, asks = 'read') =>
        new Promise<boolean>((resolve) => {
          let answered = false;
          const answer = (yes: boolean): void => {
            if (answered) return;
            answered = true;
            if (mounted.current) setAsked(null);
            resolve(yes);
          };
          cut.addEventListener('abort', () => answer(false), { once: true });
          if (cut.aborted || !mounted.current) answer(false);
          else setAsked({ lines, asks, answer });
        })
    });
    /* However long it takes, its own questions included: the runner alone ends an action. */
    void whileWorking(ran).then(
      (end) => {
        keepTheEnd(own === null ? end : { ...end, own: { ...own, ...own.ended(end.ended, end.says) } });
        lock();
      },
      () => {
        /* The runner answers whatever a definition does; should it still fail, the wallet locks all the same. */
        lock();
      }
    );
  }, [go, channel, action, request, identity, secret, now, lock, whileWorking, wallet, account, own]);

  return { state, asked, halt: () => stop.current?.abort() };
}

/** The step the action is at, read aloud each time it changes; it stays in the window for as long as the action runs. */
function StepSaid({ steps, at }: { readonly steps: readonly StepShown[]; readonly at: RunState }): ReactNode {
  const t = useText();
  const now = steps[at.step - 1];
  return (
    <p className="sr-only" role="status" data-act-said>
      {now !== undefined &&
        t('act.running.said', {
          step: at.step,
          steps: at.steps,
          what: say(t, now.title),
          state: t(`act.step.${now.state}`)
        })}
    </p>
  );
}

/** The steps while they run, and Stop beside every one of them. */
function RunningSteps({
  steps,
  at,
  lede,
  onStop
}: {
  readonly steps: readonly StepShown[];
  readonly at: RunState;
  readonly lede: Words;
  readonly onStop: () => void;
}): ReactNode {
  const t = useText();
  const [stopping, setStopping] = useState(false);
  /* The press that brought this up has gone with its button: a keyboard or a screen reader carries on from the title. */
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
  return (
    <>
      <div className="flex flex-col gap-1">
        <h1 ref={heading} tabIndex={-1} className="mb-0" data-act-running data-headline>
          {t('act.running.title', { step: at.step, steps: at.steps })}
        </h1>
        <p className="m-0 text-sm text-muted-foreground">{say(t, lede)}</p>
      </div>
      <ActionSteps steps={steps} />
      <StopBar
        buttons={
          <Button
            size="lg"
            type="button"
            variant="outline"
            data-act-stop
            disabled={stopping}
            onClick={() => {
              setStopping(true);
              onStop();
            }}
          >
            {t('act.stop')}
          </Button>
        }
      >
        <p>{t(stopping ? 'act.stopping' : 'act.stop-why')}</p>
      </StopBar>
    </>
  );
}

/** The Approve this screen shows where none was pressed before the passkey, or where the paying account is chosen here. */
function ApproveHere({
  request,
  action,
  shown,
  payingFrom,
  tells,
  consent,
  ready,
  onApprove,
  onDecline
}: {
  readonly request: ActRequest;
  readonly action: ActionDefinition;
  readonly shown: ShownState;
  readonly payingFrom: ReactNode;
  /** Whether what stands before money is said here: an Approve before the passkey has said it already. */
  readonly tells: boolean;
  readonly consent: Consent;
  readonly ready: boolean;
  readonly onApprove: () => void;
  readonly onDecline: () => void;
}): ReactNode {
  const t = useText();
  const { walletId } = useSession();
  const check = useDepositCheck(request, tells, liveLabelReader);
  const before = useBeforeMoney(request, walletId, check);
  const goOn = tells ? before.goOn : null;
  return (
    <>
      {goOn === null && bringsMoney(request) && <JustMadeHere />}
      <AskHeadline
        kind="act"
        common={t(action.headline, { origin: request.requester.origin })}
        site={request.requester.origin}
        own={shown.of === 'read' ? shown.own : null}
      />
      {tells && before.notice}
      <ActWhatItDoes request={request} action={action} shown={shown} />
      {payingFrom}
      <div className="flex flex-wrap gap-2" data-ask-actions>
        <Button
          size="lg"
          type="button"
          variant={goOn === null ? 'default' : 'outline'}
          onClick={onApprove}
          data-approve
          disabled={!consent.ok || !ready || shown.of !== 'read'}
        >
          {goOn ?? t('ask.approve')}
        </Button>
        <Button size="lg" type="button" variant="ghost" onClick={onDecline} data-decline>
          {t('ask.decline')}
        </Button>
      </div>
      <ConsentRefused consent={consent} />
    </>
  );
}

/** Runs an approved action. `atOnce`: approved before the passkey, so it starts once the wallet is open; without it this
 * shows what the action does with an Approve of its own, held by the same check on what can be seen. */
export function ActionRunner({
  consent,
  atOnce,
  onDecline,
  onRefused = onDecline,
  payingFrom,
  framing = FRAMING,
  pressOnceOpen = payingFrom !== undefined,
  now = Date.now,
  ...ran
}: Omit<ActionToRun, 'now'> & {
  readonly consent: Consent;
  readonly atOnce: boolean;
  readonly onDecline: () => void;
  /** For an ask this wallet will not run for anybody, once the person has read why. */
  readonly onRefused?: () => void;
  readonly now?: () => number;
  /** For an action that pays: where the person chooses which of their accounts pays, shown before they approve. */
  readonly payingFrom?: ReactNode;
  /** Whether the action waits for a press once the wallet is open even after the Approve before the passkey. */
  readonly pressOnceOpen?: boolean;
  /** Where this wallet is drawn, the same as the window's own: what the Confirm's guard measures. */
  readonly framing?: Framing;
}): ReactNode {
  const { request, action, channel } = ran;
  const shown = useShown(request, action);
  const [pressed, setPressed] = useState(false);
  /* An action that pays coins starts only on a press here, once `payingFrom` names the account; one that pays only a
   * call's network fee, from the account picked before the passkey, starts on the press before it. */
  const own = shown.of === 'read' ? shown.own : null;
  const isApproved = (atOnce && !pressOnceOpen) || pressed;
  /* An action with its own words runs once they are here: the first of them may be that it does not. */
  const go = isApproved && !own?.refused && (action.own === undefined || own !== null);
  const { state, asked, halt } = useActionRun({ ...ran, now }, go, own);
  if (own?.refused) return <InItsOwnWords own={own} said={own.refused} onClose={onRefused} />;
  if (!go) {
    return (
      <InItsOwnWords own={own}>
        <ApproveHere
          request={request}
          action={action}
          shown={shown}
          payingFrom={payingFrom}
          tells={!atOnce}
          consent={consent}
          ready={channel !== null}
          onApprove={() => setPressed(true)}
          onDecline={onDecline}
        />
      </InItsOwnWords>
    );
  }
  const steps = stepsOf(action, request);
  const at = state ?? { step: 1, steps: Math.max(1, steps.length), passed: [] };
  const listed = stepsShown(steps, stateWhileItRuns(at, asked !== null), at.proposingApproves, at.doing);
  /* As tall as the window under the line that says whose wallet this is, so Stop stands in one place while steps run
   * and while one asks, and a press meant for it never lands on Confirm. */
  return (
    <InItsOwnWords own={own}>
      <div className="-mb-4 flex min-h-[calc(100svh-3rem)] flex-col gap-4">
        <StepSaid steps={listed} at={at} />
        {asked === null ? (
          <RunningSteps steps={listed} at={at} lede={own?.running ?? { key: 'act.running.lede' }} onStop={halt} />
        ) : (
          <ConfirmWhatWasRead {...asked} framing={framing} step={at.step} listed={listed} />
        )}
      </div>
    </InItsOwnWords>
  );
}
