/** The send screen while a payment is worked on and when it ends. */
import type { ReactNode } from 'react';
import { Button, Card, CardContent, Section, useText } from 'vaults-ui';

import { dustFromSpecks, nightFromStars } from '../chain/amount.js';
import type { SendState } from '../chain/send.js';
import { STAGE_WORDS } from '../chain/send.js';
import { StatusAlert } from '../components/status.js';
import { CopyButton } from '../components/ui.js';
import { GLYPH, Glyph } from '../glyphs.js';
import type { WakeState } from './send-hooks.js';
import { asClock, Bytes, PROVING_USUALLY_MS, Refusal, shortUnshieldedOrPayee } from './send-parts.js';

type Stage<N extends SendState['name']> = Extract<SendState, { readonly name: N }>;

/** The send engine's own state, said while it works: the stage, the clock and what to expect. */
export function WorkingCard({
  engineState,
  wake
}: {
  readonly engineState: Stage<'working'>;
  readonly wake: WakeState;
}): ReactNode {
  return (
    <Section
      list={false}
      box={false}
      aria-label={
        (
          {
            starting: 'Reading the wallet…',
            balancing: 'Building and balancing…',
            signing: 'Authorising…',
            proving: 'Proving…',
            submitting: 'Submitting…'
          } as Record<string, string>
        )[engineState.stage]
      }
      title={
        <>
          {engineState.stage === 'starting' && 'Reading the wallet…'}
          {engineState.stage === 'balancing' && 'Building and balancing…'}
          {engineState.stage === 'signing' && 'Authorising…'}
          {engineState.stage === 'proving' && 'Proving…'}
          {engineState.stage === 'submitting' && 'Submitting…'}
        </>
      }
    >
      <Card>
        <CardContent className="flex flex-col gap-3">
          {/* `data-clock` is how a screenshot driver finds the clock: the prose beside it also names durations. */}
          <p
            data-clock=""
            className="m-0 font-mono text-3xl tracking-tight tabular-nums text-foreground"
            aria-hidden="true"
          >
            {asClock(engineState.forMs)}
          </p>
          <p className="m-0 text-sm text-muted-foreground" role="status" aria-live="polite">
            {STAGE_WORDS[engineState.stage]}
          </p>
          {engineState.stage === 'proving' && (
            <>
              {/* A proof reports no progress, so the screen gives the usual time and no percentage. */}
              <p className="m-0 text-sm text-muted-foreground">
                On a laptop this usually finishes in around {asClock(PROVING_USUALLY_MS)}. A phone has never been
                measured and may be several times that. There is no percentage to show you — a proof does not report its
                own progress — so the clock above is the honest one.
              </p>
              <WakeNote wake={wake} />
              {/* Nothing is submitted while the proof is built, so a closed tab means the payment never happened. */}
              <StatusAlert tone="warning" role={null} title="Stay on this screen.">
                <p className="m-0">
                  Nothing has been sent yet. If this tab closes, or the browser is put to sleep or switched away from on
                  a phone, the proof stops and this payment simply does not happen — no money moves, nothing is left
                  pending, and there is nothing to come back to. You would begin again from the form.
                </p>
              </StatusAlert>
            </>
          )}
        </CardContent>
      </Card>
    </Section>
  );
}

/** Whether the browser keeps the screen awake; one that will not still proves, so the person is asked to keep it awake. */
function WakeNote({ wake }: { readonly wake: WakeState }): ReactNode {
  if (wake === 'held') {
    return (
      <p className="m-0 flex items-start gap-2 text-sm text-muted-foreground">
        <Glyph icon={GLYPH.success} className="size-5 mt-0.5 text-good" />
        This browser is keeping the screen awake while the proof is built.
      </p>
    );
  }
  if (wake === 'unheld') {
    return (
      <p className="m-0 flex items-start gap-2 text-sm text-muted-foreground">
        <Glyph icon={GLYPH.warning} className="size-5 mt-0.5 text-warn" />
        This browser will not keep the screen awake — keep it awake yourself, and do not let the device lock while this
        runs.
      </p>
    );
  }
  return null;
}

/** The failure as it came, for the person's records and for support; nothing when there is none. */
function FailureDetails({ details }: { readonly details: string | undefined }): ReactNode {
  if (details === undefined) return null;
  return <p className="m-0 text-xs text-muted-foreground break-all">Details, for support: {details}</p>;
}

/** The card a send ends on, with the way back to the form. */
function Ending({
  name,
  title = name,
  reset,
  children
}: {
  readonly name: string;
  readonly title?: ReactNode;
  readonly reset: () => void;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <Section list={false} box={false} aria-label={name} title={title}>
      <Card>
        <CardContent className="flex flex-col gap-4">
          {children}
          <p className="m-0">
            <Button type="button" variant="outline" onClick={reset}>
              Start again
            </Button>
          </p>
        </CardContent>
      </Card>
    </Section>
  );
}

function CancelledCard({ reset }: { readonly reset: () => void }): ReactNode {
  return (
    <Ending name="Nothing was sent." reset={reset}>
      <p className="m-0 text-sm text-muted-foreground">
        The transaction was discarded and the coins it had set aside are released. No money moved.
      </p>
    </Ending>
  );
}

function RefusedCard({
  engineState,
  reset
}: {
  readonly engineState: Stage<'refused'>;
  readonly reset: () => void;
}): ReactNode {
  const say = useText();
  const { code, message, details } = engineState;
  return (
    <Ending name="This payment was refused." reset={reset}>
      <Refusal>{code === undefined ? message : say(`send.refused.${code}`)}</Refusal>
      <FailureDetails details={details} />
    </Ending>
  );
}

function FailedCard({
  engineState,
  reset
}: {
  readonly engineState: Stage<'failed'>;
  readonly reset: () => void;
}): ReactNode {
  return (
    <Ending name="This payment did not go through." reset={reset}>
      <Refusal>{engineState.message}</Refusal>
      <div>
        <p className="m-0 text-sm text-muted-foreground">
          The identifier{engineState.identifiers.length === 1 ? '' : 's'}, for records:
        </p>
        {engineState.identifiers.map((id) => (
          <Bytes key={id}>{id}</Bytes>
        ))}
        <FailureDetails details={engineState.details} />
      </div>
    </Ending>
  );
}

function SentCard({
  engineState,
  reset
}: {
  readonly engineState: Stage<'sent'>;
  readonly reset: () => void;
}): ReactNode {
  return (
    <Ending
      name="Sent."
      title={
        <span className="flex items-center gap-2">
          <Glyph icon={GLYPH.success} className="size-5 text-good" />
          Sent.
        </span>
      }
      reset={reset}
    >
      <p className="m-0 text-sm text-muted-foreground">
        The network accepted the transaction: {nightFromStars(engineState.facts.stars)} tNIGHT to{' '}
        {shortUnshieldedOrPayee(engineState.facts)} — with a fee of {dustFromSpecks(engineState.facts.feeSpecks)} tDUST.
        DUST grows back on its own; the fee is not gone for ever, only for a while.
      </p>
      <div>
        <p className="m-0 text-sm text-muted-foreground">Its identifier, for checking or for records:</p>
        <Bytes>{engineState.txId}</Bytes>
        <CopyButton kit text={engineState.txId} label="Copy the transaction identifier" />
      </div>
    </Ending>
  );
}

/** A payment nobody could confirm: neither sent nor failed, so the person is told how to find out. */
function UnconfirmedCard({
  engineState,
  reset
}: {
  readonly engineState: Stage<'unconfirmed'>;
  readonly reset: () => void;
}): ReactNode {
  const say = useText();
  return (
    <Ending name={say('send.unconfirmed.title')} reset={reset}>
      <Refusal>{say('send.unconfirmed.says')}</Refusal>
      {engineState.identifiers.map((id) => (
        <Bytes key={id}>{id}</Bytes>
      ))}
    </Ending>
  );
}

function UnknownCard({ engineState }: { readonly engineState: Stage<'unknown'> }): ReactNode {
  const say = useText();
  return (
    <Section
      list={false}
      box={false}
      aria-label="We do not know yet whether this payment went through."
      title="We do not know yet whether this payment went through."
    >
      <StatusAlert tone="warning" role="alert">
        <div className="flex flex-col gap-3 text-foreground">
          <p className="m-0 text-sm">
            {engineState.code === undefined ? engineState.message : say('send.unknown.final')}
          </p>
          <div>
            <p className="m-0 text-sm">The identifier{engineState.identifiers.length === 1 ? '' : 's'} to check:</p>
            {engineState.identifiers.map((id) => (
              <Bytes key={id}>{id}</Bytes>
            ))}
            <CopyButton kit text={engineState.identifiers.join('\n')} label="Copy the identifiers" />
            <FailureDetails details={engineState.details} />
          </div>
          {/* The unknown state is always watched; copying the identifiers is a courtesy, never the remedy. */}
          <p className="m-0 text-sm" role="status" aria-live="polite">
            Still checking. The result shows here and on the home screen while the wallet is open. Do not send it again.
          </p>
        </div>
      </StatusAlert>
    </Section>
  );
}

/** How a send ended, or where it is still unknown: one card per ending. */
export function SendEnding({
  engineState,
  reset
}: {
  readonly engineState: SendState | null;
  readonly reset: () => void;
}): ReactNode {
  return (
    <>
      {engineState?.name === 'cancelled' && <CancelledCard reset={reset} />}
      {engineState?.name === 'refused' && <RefusedCard engineState={engineState} reset={reset} />}
      {engineState?.name === 'failed' && <FailedCard engineState={engineState} reset={reset} />}
      {engineState?.name === 'sent' && <SentCard engineState={engineState} reset={reset} />}
      {engineState?.name === 'unconfirmed' && <UnconfirmedCard engineState={engineState} reset={reset} />}
      {engineState?.name === 'unknown' && <UnknownCard engineState={engineState} />}
    </>
  );
}
