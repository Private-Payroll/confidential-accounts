/** The confirmation of a payment: what will happen, read back from the transaction, before the passkey that sends it. */
import type { ReactNode } from 'react';
import { Button, Card, CardContent, Section, useText } from 'vaults-ui';

import { dustFromSpecks, exactSpecks, exactStars, nightFromStars } from '../chain/amount.js';
import type { SendFacts } from '../chain/send.js';
import { PasskeyNotUsed } from '../components/passkey-not-used.js';
import { ErrorNote } from '../components/ui.js';
import { GLYPH, Glyph } from '../glyphs.js';
import { asClock, Bytes, PROVING_USUALLY_MS, shortUnshieldedOrPayee } from './send-parts.js';

/** How the press that sends stands: the passkey is being asked for, was not used, or could not be. */
export interface PressToSend {
  readonly asking: boolean;
  readonly notUsed: boolean;
  readonly problem: string | null;
}

/**
 * The four facts in the order somebody checks them, then what cannot be undone and how long it takes: each is said before the
 * button and never after it.
 */
export function ConfirmCard({
  facts,
  owner,
  walletId,
  press,
  onSend,
  onCancel
}: {
  readonly facts: SendFacts;
  readonly owner: string;
  readonly walletId: string;
  readonly press: PressToSend;
  readonly onSend: () => void;
  readonly onCancel: () => void;
}): ReactNode {
  const say = useText();
  return (
    <Section list={false} box={false} aria-label={say('send.confirm.title')} title={say('send.confirm.title')}>
      <Card>
        <CardContent className="flex flex-col divide-y divide-border">
          <ToFact facts={facts} />
          <AmountFact facts={facts} />
          <FeeFact facts={facts} />
          <AfterFact facts={facts} owner={owner} />
        </CardContent>
      </Card>

      <p className="m-0 max-w-prose text-sm font-medium text-warn-text">
        Sending cannot be undone. There is no cancel and no refund on a chain: money that leaves comes back only if its
        recipient chooses to return it.
      </p>
      <p className="m-0 max-w-prose text-sm text-muted-foreground">
        Building the proof takes around {asClock(PROVING_USUALLY_MS)} on a laptop and longer on a phone, and this screen
        has to stay open the whole time.
      </p>
      <p className="m-0 max-w-prose text-sm text-muted-foreground">{say('send.confirm.why-passkey')}</p>

      {press.notUsed && <PasskeyNotUsed nothingWas="sent" walletId={walletId} />}
      <ErrorNote message={press.problem} />
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="default" onClick={onSend} disabled={press.asking}>
          {say('send.confirm.send')}
        </Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          {say('send.confirm.cancel')}
        </Button>
      </div>
    </Section>
  );
}

function ToFact({ facts }: { readonly facts: SendFacts }): ReactNode {
  return (
    <Fact label="To">
      <p className="m-0 font-mono text-sm break-all text-foreground">{shortUnshieldedOrPayee(facts)}</p>
      <p className="m-0 mt-1.5 text-sm text-muted-foreground">
        {facts.kind === 'shielded'
          ? 'A shielded address: a private payment.'
          : 'An unshielded address: an ordinary, visible NIGHT transfer.'}{' '}
        Check <strong className="font-medium text-foreground">both ends</strong> against what you were given.
      </p>
      <details className="group mt-2">
        <summary
          className={[
            'inline-flex cursor-pointer list-none items-center gap-1.5 text-sm',
            'text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden'
          ].join(' ')}
        >
          <Glyph icon={GLYPH.next} className="size-4 transition-transform group-open:rotate-90" />
          Show the whole address
        </summary>
        <Bytes>{facts.recipientBech32}</Bytes>
      </details>
    </Fact>
  );
}

function AmountFact({ facts }: { readonly facts: SendFacts }): ReactNode {
  return (
    <Fact label="Amount">
      <p className="m-0 text-3xl tracking-tight font-semibold tabular-nums text-foreground">
        {nightFromStars(facts.stars)} <span className="text-base font-medium text-muted-foreground">tNIGHT</span>
      </p>
      <p className="m-0 mt-1.5 text-sm text-muted-foreground">
        Exactly {exactStars(facts.stars)}.{' '}
        {facts.readBack === 'transaction'
          ? 'Read back out of the built transaction: this is what will actually move.'
          : 'A shielded amount cannot be read back off the transaction: it is ' +
            'encrypted to its recipient, which is the privacy working. This is the ' +
            'one value the transaction was built from; the fee below was read back.'}
      </p>
    </Fact>
  );
}

function FeeFact({ facts }: { readonly facts: SendFacts }): ReactNode {
  return (
    <Fact label="The fee, in DUST">
      <p className="m-0 text-sm text-foreground">
        {dustFromSpecks(facts.feeSpecks)} tDUST
        <span className="text-xs text-muted-foreground">
          {' '}
          exactly {exactSpecks(facts.feeSpecks)}, read back from the transaction&rsquo;s own dust spends
        </span>
      </p>
    </Fact>
  );
}

function AfterFact({ facts, owner }: { readonly facts: SendFacts; readonly owner: string }): ReactNode {
  return (
    <Fact label={`${owner} afterwards`}>
      <p className="m-0 text-sm text-foreground">
        {facts.kind === 'shielded' ? 'Shielded' : 'Unshielded'} NIGHT: {nightFromStars(facts.nightBefore)} →{' '}
        <strong className="font-semibold">{nightFromStars(facts.nightAfter)}</strong> tNIGHT
        <span className="text-xs text-muted-foreground"> ({exactStars(facts.nightAfter)})</span>
      </p>
      <p className="m-0 mt-1 text-sm text-foreground">
        DUST: {dustFromSpecks(facts.dustBefore)} →{' '}
        <strong className="font-semibold">{dustFromSpecks(facts.dustAfter)}</strong> tDUST
        <span className="text-xs text-muted-foreground">, and it grows back from the registered NIGHT</span>
      </p>
    </Fact>
  );
}

/** One labelled fact on the confirmation. */
function Fact({ label, children }: { readonly label: ReactNode; readonly children: ReactNode }): ReactNode {
  return (
    <div className="py-4 first:pt-0 last:pb-0">
      <h3 className="m-0 mb-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase">{label}</h3>
      {children}
    </div>
  );
}
