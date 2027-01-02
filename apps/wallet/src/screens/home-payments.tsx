/** Home's cards of the payments that left this wallet: each is followed until it is known how it ended, and then told. */
import type { Identity, Secret } from 'midnight-identity';
import { walletIdOf } from 'midnight-identity/store';
import type { ReactNode } from 'react';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Button, Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle, useText } from 'vaults-ui';

import { useDrawn } from '../accounts/drawn.js';
import { letGoOfUnread, sendRecordsFor, understoodSend } from '../chain/pending.js';
import {
  askedOf,
  isAskedAbout,
  madeAgainSince,
  type PendingOutcome,
  type PendingSend,
  sendsIn,
  type UnreadSend
} from '../chain/send-record.js';
import { followSendsBeingMade, seenStopped, type StoppedUnseen, stoppedUnseen } from '../chain/sends-being-made.js';
import { followedByTheWorker, type FollowsSends } from '../chain/sends-followed-here.js';
import type { WalletAsks } from '../chain/wallet-asks.js';
import { ErrorNote } from '../components/ui.js';
import { paymentWords } from '../lib/payment-words.js';

/** When a payment left this wallet, as a card says it. */
const submittedWhen = (sent: PendingSend): string => new Date(sent.submittedAt).toLocaleString();

/** One payment not settled yet, with what identifies it elsewhere. */
function StillConfirming({ sent }: { readonly sent: PendingSend }): ReactNode {
  const say = useText();
  return (
    <section className="warn-banner" role="status" aria-label="A payment is still confirming">
      <h2>A payment is still confirming.</h2>
      <p className="small">
        {paymentWords(sent)}, handed to the network {submittedWhen(sent)}. Whether it went through is not known yet.
        This wallet is watching the chain while it is open, and shows the result here.{' '}
        <strong>Do not send this payment again</strong>; the send screen refuses it while this one is unresolved.
      </p>
      {sent.unsaved === true && <p className="small">{say('home.sends.unsaved')}</p>}
      <details className="reveal">
        <summary>The identifier{sent.identifiers.length === 1 ? '' : 's'}, for checking elsewhere</summary>
        {sent.identifiers.map((id) => (
          <div className="address-full" key={id}>
            {id}
          </div>
        ))}
      </details>
    </section>
  );
}

type Ended<Name extends PendingOutcome['name']> = Extract<PendingOutcome, { name: Name }>;

/** A payment that went through, or that the network called final and has not shown yet. */
function Sent({
  sent,
  outcome,
  understood
}: {
  readonly sent: PendingSend;
  readonly outcome: Ended<'sent'>;
  readonly understood: ReactNode;
}): ReactNode {
  const say = useText();
  const isSeen = outcome.unseen !== true;
  return (
    <Card role="status" aria-label={isSeen ? 'A payment went through' : say('send.unseen.title')}>
      <CardHeader>
        <CardTitle role="heading" aria-level={3} className="flex items-center gap-2">
          {isSeen ? (
            <>
              <span className="ok" aria-hidden="true">
                ✓
              </span>{' '}
              That payment went through.
            </>
          ) : (
            say('send.unseen.title')
          )}
        </CardTitle>
        <CardDescription>
          {paymentWords(sent)}, submitted {submittedWhen(sent)}.{' '}
          {isSeen ? 'Confirmed on the chain by its identifier.' : say('send.unseen.says')}
        </CardDescription>
      </CardHeader>
      {outcome.overrules === true && (
        <CardContent>
          <ErrorNote message={say('home.sends.overrules')} />
        </CardContent>
      )}
      {understood}
    </Card>
  );
}

/** That the same money went to the same payee again, and when: a fact, since equal payments may be for different things. */
function PaidAgain({ since }: { readonly since: PendingSend | undefined }): ReactNode {
  const say = useText();
  return since === undefined ? null : (
    <p className="m-0" data-paid-again>
      {say('home.sends.paid-again', { when: submittedWhen(since) })}
    </p>
  );
}

/** A payment the network refused. */
function Failed({
  sent,
  outcome,
  since,
  understood
}: {
  readonly sent: PendingSend;
  readonly outcome: Ended<'failed'>;
  readonly since: PendingSend | undefined;
  readonly understood: ReactNode;
}): ReactNode {
  const say = useText();
  return (
    <Card role="alert" aria-label="A payment did not go through">
      <CardHeader>
        <CardTitle role="heading" aria-level={3}>
          A payment did not go through.
        </CardTitle>
        <CardDescription>
          {paymentWords(sent)}, submitted {submittedWhen(sent)}.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        <div className="error">{outcome.reason}</div>
        {outcome.atTheDoor === true && <p className="m-0">{say('home.sends.still-checked')}</p>}
        <PaidAgain since={since} />
      </CardContent>
      {understood}
    </Card>
  );
}

/** A payment the network does not show past its deadline, with what else is known of it and what the person can press. */
function NotShown({
  sent,
  title,
  says,
  since,
  press
}: {
  readonly sent: PendingSend;
  readonly title: string;
  readonly says: string;
  readonly since?: PendingSend | undefined;
  readonly press: ReactNode;
}): ReactNode {
  return (
    <Card role="alert" aria-label={title}>
      <CardHeader>
        <CardTitle role="heading" aria-level={3}>
          {title}
        </CardTitle>
        <CardDescription>
          {paymentWords(sent)}, submitted {submittedWhen(sent)}. {says}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        <PaidAgain since={since} />
        {sent.identifiers.map((id) => (
          <div className="address-full" key={id}>
            {id}
          </div>
        ))}
      </CardContent>
      {press}
    </Card>
  );
}

/** A payment that stopped after its screen was left: it never left this wallet, and the person hears it here. */
function Stopped({ stopped }: { readonly stopped: StoppedUnseen }): ReactNode {
  const say = useText();
  const { id, payment, why } = stopped;
  return (
    <Card role="alert" aria-label="A payment did not go through">
      <CardHeader>
        <CardTitle role="heading" aria-level={3}>
          A payment did not go through.
        </CardTitle>
        <CardDescription>{paymentWords(payment)}.</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="error">{why.code === undefined ? why.message : say(`send.refused.${why.code}`)}</div>
      </CardContent>
      <Understood press={async () => seenStopped(id)} />
    </Card>
  );
}

/** One press on a record, and what is said when it came to nothing. */
function Press({
  label,
  failed,
  press
}: {
  readonly label: string;
  readonly failed: string;
  readonly press: () => Promise<void>;
}): ReactNode {
  const [state, setState] = useState<'idle' | 'pressed' | 'failed'>('idle');
  const pressed = (): void => {
    setState('pressed');
    press().then(
      () => setState('idle'),
      (cause: unknown) => {
        console.warn('A payment record could not be changed.', cause);
        setState('failed');
      }
    );
  };
  return (
    <CardFooter className="flex-col items-start gap-2">
      <Button type="button" variant="outline" disabled={state === 'pressed'} onClick={pressed}>
        {label}
      </Button>
      <ErrorNote message={state === 'failed' ? failed : null} />
    </CardFooter>
  );
}

/** The press that lets a record leave the screen. */
function Understood({ press }: { readonly press: () => Promise<void> }): ReactNode {
  const say = useText();
  return <Press label={say('home.sends.understood')} failed={say('home.sends.let-go-failed')} press={press} />;
}

/** A record that cannot be opened: it may be of a payment that landed, so the person looks before it is let go. */
function UnreadCard({ secret, unread }: { readonly secret: Secret; readonly unread: UnreadSend }): ReactNode {
  const say = useText();
  return (
    <Card role="alert" aria-label={say('home.sends.unread-title')}>
      <CardHeader>
        <CardTitle role="heading" aria-level={3}>
          {say('home.sends.unread-title')}
        </CardTitle>
        <CardDescription>{say(unread.newer ? 'home.sends.newer' : 'home.sends.unread')}</CardDescription>
      </CardHeader>
      {!unread.newer && <Understood press={() => letGoOfUnread(secret, unread.stored)} />}
    </Card>
  );
}

/** One payment as it stands on its record. */
function Payment({
  secret,
  sent,
  since,
  follows
}: {
  readonly secret: Secret;
  readonly sent: PendingSend;
  /** The payment made after it of the same money to the same payee, where one stands. */
  readonly since: PendingSend | undefined;
  readonly follows: FollowsSends;
}): ReactNode {
  const say = useText();
  const { key, account, outcome } = sent;
  if (outcome === null) return <StillConfirming sent={sent} />;
  const understood = <Understood press={() => understoodSend(secret, key)} />;
  const payAgain = async (): Promise<void> => {
    const now = await follows.lookOnceMore(askedOf(sent));
    if (now === null) throw new Error('the chain did not say whether it holds the payment');
    await sendRecordsFor(secret, account).settle(key, now);
  };
  switch (outcome.name) {
    case 'sent':
      return <Sent sent={sent} outcome={outcome} understood={understood} />;
    case 'failed':
      return <Failed sent={sent} outcome={outcome} since={since} understood={understood} />;
    case 'never':
      return (
        <NotShown
          sent={sent}
          title={say('send.never.title')}
          says={say(since === undefined ? 'home.sends.never-says' : 'home.sends.never-made-again-says')}
          since={since}
          press={understood}
        />
      );
    case 'let-go':
      return (
        <NotShown
          sent={sent}
          title={say(since === undefined ? 'home.sends.let-go-title' : 'home.sends.let-go-made-again-title')}
          says={say(since === undefined ? 'home.sends.let-go-says' : 'home.sends.let-go-made-again-says')}
          since={since}
          press={understood}
        />
      );
    case 'unconfirmed':
      return (
        <NotShown
          sent={sent}
          title={say('send.unconfirmed.title')}
          says={say(outcome.feeGone === true ? 'send.unconfirmed.fee-gone' : 'send.unconfirmed.says')}
          since={since}
          press={
            <Press label={say('home.sends.pay-again')} failed={say('home.sends.pay-again-failed')} press={payAgain} />
          }
        />
      );
  }
}

/**
 * What is still asked about the open payments, account by account, as text that stays the same while nothing changes.
 */
const askedAbout = (records: readonly PendingSend[]): string => {
  const open = records.filter((sent) => isAskedAbout(sent));
  return JSON.stringify(
    [...new Set(open.map(({ account }) => account))].map((account) => ({
      account,
      sends: open
        .filter((sent) => sent.account === account)
        .map((sent) => ({ ...askedOf(sent), isEnded: sent.outcome !== null }))
    }))
  );
};

type AsksToFollow = readonly WalletAsks['sends-followed']['ask'][];

/** Has the open payments followed while this is on the screen, and keeps how each ended on its record. */
function useFollowed(secret: Secret, records: readonly PendingSend[], follows: FollowsSends): void {
  const asked = askedAbout(records);
  useEffect(() => {
    const open: AsksToFollow = JSON.parse(asked);
    const ends = open.map(({ account, sends }) =>
      follows.follow(account, sends, (key, outcome) => {
        sendRecordsFor(secret, account)
          .settle(key, outcome)
          .catch((cause: unknown) => {
            console.warn('The outcome of a payment could not be written down. The next look tries again.', cause);
          });
      })
    );
    return () => {
      for (const end of ends) end();
    };
  }, [asked, follows, secret]);
}

const NO_RECORDS: readonly PendingSend[] = [];

/** Payments on their way, whichever tab sent them, each followed until its end is known and shown until the person has seen
 * it. With none open, nothing is asked and no wallet is opened. */
export function PendingSendsCard({
  identity,
  secret,
  follows
}: {
  readonly identity: Identity;
  readonly secret: Secret;
  /** Injectable for tests; the app asks the wallet's worker. */
  readonly follows?: FollowsSends;
}): ReactNode {
  const say = useText();
  const walletId = walletIdOf(secret);
  const stopped = useSyncExternalStore(followSendsBeingMade, () => stoppedUnseen(walletId));
  const rows = useDrawn(walletId, 'sends');
  const kept = rows === null ? null : sendsIn(rows);
  const its = useMemo(() => follows ?? followedByTheWorker(identity), [follows, identity]);
  useFollowed(secret, kept?.records ?? NO_RECORDS, its);
  if (kept === null) return <ErrorNote message={say('home.sends.not-read')} />;
  return (
    <>
      {stopped.map((one) => (
        <Stopped key={one.id} stopped={one} />
      ))}
      {kept.unread.map((unread) => (
        <UnreadCard key={unread.stored.join()} secret={secret} unread={unread} />
      ))}
      {kept.records
        .filter((sent) => !sent.understood)
        .map((sent) => (
          <Payment
            key={sent.key}
            secret={secret}
            sent={sent}
            since={madeAgainSince(kept.records, sent.key)}
            follows={its}
          />
        ))}
    </>
  );
}
