/** The screen an action runs on: an Approve of its own where one is due, its steps while it runs with Stop at every one,
 * and the one question a step may ask. The wallet locks itself when the action ends. */
import type { Identity, Secret } from 'midnight-identity/keys/derivation';
import type { ActingChannel, Framing } from 'midnight-identity/profile/channel';
import type { ActRequest } from 'midnight-identity/profile/request';
import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { Button, useText } from 'vaults-ui';

import { type Consent, FRAMING } from '../framing.js';
import { useSession } from '../session.js';
import { ActWhatItDoes, say, type ShownState, stepsOf, useShown } from './act-said-in-its-window.js';
import type { Asks } from './action-run-shapes.js';
import { ConfirmWhatWasRead } from './confirm-what-was-read.js';
import type { ActionDefinition, ActionStep, WalletRecord, Words } from './definition.js';
import { keepTheEnd } from './ended-here.js';
import type { RunState } from './run.js';
import { runAction } from './run.js';

/** How the running window lists step `n`: passed steps are done, or not needed when the step says nothing was owed of it. */
export const stepStateOf = (
  step: ActionStep,
  n: number,
  at: RunState
): 'done' | 'not-needed' | 'running' | 'waiting' => {
  if (n === at.step) return 'running';
  if (n > at.step) return 'waiting';
  return step.notNeeded?.(at.told ?? {}) === true ? 'not-needed' : 'done';
};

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
  go: boolean
): { readonly state: RunState | null; readonly asked: Asked | null; readonly halt: () => void } {
  const { lock } = useSession();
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
    void runAction({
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
    }).then(
      (end) => {
        keepTheEnd(end);
        lock();
      },
      () => {
        /* The runner answers whatever a definition does; should it still fail, the wallet locks all the same. */
        lock();
      }
    );
  }, [go, channel, action, request, identity, secret, now, lock, wallet, account]);

  return { state, asked, halt: () => stop.current?.abort() };
}

/** The steps while they run, and Stop beside every one of them. */
function RunningSteps({
  steps,
  at,
  onStop
}: {
  readonly steps: readonly ActionStep[];
  readonly at: RunState;
  readonly onStop: () => void;
}): ReactNode {
  const t = useText();
  const [stopping, setStopping] = useState(false);
  return (
    <>
      <h1 data-act-running data-headline>
        {t('act.running.title', { step: at.step, steps: at.steps })}
      </h1>
      <p className="lede">{t('act.running.lede')}</p>
      <ol className="m-0 ps-6" data-act-steps>
        {steps.map((step, i) => {
          const n = i + 1;
          const where = stepStateOf(step, n, at);
          return (
            <li key={i} className="text-sm" data-step={n} data-step-state={where}>
              {say(t, step.title)} <span className="text-muted-foreground">{t(`act.step.${where}`)}</span>
            </li>
          );
        })}
      </ol>
      <div
        className="sticky bottom-0 z-10 -mx-1 flex flex-col gap-2 border-t border-border bg-background px-1 py-3"
        data-ask-actions
      >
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
        <p className="m-0 text-sm text-muted-foreground">{t(stopping ? 'act.stopping' : 'act.stop-why')}</p>
      </div>
    </>
  );
}

/** The Approve this screen shows where none was pressed before the passkey, or where the paying account is chosen here. */
function ApproveHere({
  request,
  action,
  shown,
  payingFrom,
  consent,
  ready,
  onApprove,
  onDecline
}: {
  readonly request: ActRequest;
  readonly action: ActionDefinition;
  readonly shown: ShownState;
  readonly payingFrom: ReactNode;
  readonly consent: Consent;
  readonly ready: boolean;
  readonly onApprove: () => void;
  readonly onDecline: () => void;
}): ReactNode {
  const t = useText();
  return (
    <>
      <h1 data-ask-window="act" data-headline>
        {t(action.headline, { origin: request.requester.origin })}
      </h1>
      <ActWhatItDoes request={request} action={action} shown={shown} />
      {payingFrom}
      <div className="flex flex-wrap gap-2" data-ask-actions>
        <Button
          size="lg"
          type="button"
          onClick={onApprove}
          data-approve
          disabled={!consent.ok || !ready || shown.of !== 'read'}
        >
          {t('ask.approve')}
        </Button>
        <Button size="lg" type="button" variant="ghost" onClick={onDecline} data-decline>
          {t('ask.decline')}
        </Button>
      </div>
      {!consent.ok && (
        <p className="m-0 w-full text-sm text-muted-foreground" data-consent-refused>
          {consent.says}
        </p>
      )}
    </>
  );
}

/** Runs an approved action. `atOnce`: approved before the passkey, so it starts once the wallet is open; without it this
 * shows what the action does with an Approve of its own, held by the same check on what can be seen. */
export function ActionRunner({
  consent,
  atOnce,
  onDecline,
  payingFrom,
  framing = FRAMING,
  pressOnceOpen = payingFrom !== undefined,
  now = Date.now,
  ...ran
}: Omit<ActionToRun, 'now'> & {
  readonly consent: Consent;
  readonly atOnce: boolean;
  readonly onDecline: () => void;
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
  const go = (atOnce && !pressOnceOpen) || pressed;
  const { state, asked, halt } = useActionRun({ ...ran, now }, go);
  if (!go) {
    return (
      <ApproveHere
        request={request}
        action={action}
        shown={shown}
        payingFrom={payingFrom}
        consent={consent}
        ready={channel !== null}
        onApprove={() => setPressed(true)}
        onDecline={onDecline}
      />
    );
  }
  const steps = stepsOf(action, request);
  const at = state ?? { step: 1, steps: Math.max(1, steps.length) };
  return asked === null ? (
    <RunningSteps steps={steps} at={at} onStop={halt} />
  ) : (
    <ConfirmWhatWasRead {...asked} framing={framing} step={at.step} steps={at.steps} />
  );
}
