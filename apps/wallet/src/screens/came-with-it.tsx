/** The end of adding a device: what came with the wallet, what did not, and what may still be on its way. */
import { planIn, type RowToKeep, type Unpacked, WalletKinds } from 'midnight-identity/store';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { mayLandUntil } from 'vaults-core/midnight/intent-lifetime.js';
import { Card, CardContent, useText } from 'vaults-ui';

import { useConversionsThatCame } from '../accounts/conversions-that-came.js';
import { isFields, madeAt } from '../accounts/record-checks.js';
import { namesWords } from '../accounts/wallet-names.js';
import type { KeptSends, PendingSend } from '../chain/send-record.js';
import { isToCheck, sendsIn } from '../chain/send-record.js';
import { ConversionsMissed } from '../components/conversions-missed.js';
import { planWords } from '../components/piece-map.js';
import { RowItem, RowItems } from '../components/rows.js';
import { StatusAlert } from '../components/status.js';
import { day, timeOfDay } from '../lib/day.js';
import { paymentWords } from '../lib/payment-words.js';
import type { CameWithIt } from '../session/arriving.js';

type Say = ReturnType<typeof useText>;
type OneKind = (typeof WalletKinds)[keyof typeof WalletKinds];

/** Each thing that came, with what is known of it. */
function whatCame(say: Say, rows: readonly RowToKeep[]): readonly (readonly [title: string, says: string])[] {
  const valueOf = (kind: OneKind): unknown => rows.find((row) => row.kind === kind)?.value;
  const names = valueOf(WalletKinds.names);
  const details = valueOf(WalletKinds.profile);
  const held = isFields(details) && Array.isArray(details['held']) ? details['held'].length : 0;
  const [words, used] = [madeAt(valueOf(WalletKinds.words)), madeAt(valueOf(WalletKinds.piecesUsed))];
  const plan = planIn(valueOf(WalletKinds.pieces));
  const ways = [
    ...(words === null ? [] : [say('came-with.words', { day: day(words) })]),
    ...(plan === null ? [] : [planWords(say, plan)]),
    ...(used === null || plan !== null ? [] : [say('way-back.pieces-used', { day: day(used) })])
  ];
  return [
    ...(names === undefined ? [] : [[say('saved.names'), namesWords(say, names)] as const]),
    ...(details === undefined
      ? []
      : [
          [
            say('saved.details'),
            held === 0 ? say('came-with.details-none') : say('came-with.details', { count: held })
          ] as const
        ]),
    ...(ways.length === 0 ? [] : [[say('came-with.way-back'), ways.join('. ')] as const])
  ];
}

/** The payments that came with no end known, or whose end the person was not told. */
const sendsThatCame = (rows: readonly RowToKeep[]): KeptSends =>
  sendsIn(
    rows.flatMap(({ kind, stored, value, until = null }) =>
      kind === WalletKinds.sends && stored !== undefined ? [{ whole: true as const, sub: stored, value, until }] : []
    )
  );

function OnItsWay({ send }: { readonly send: PendingSend }): ReactNode {
  const say = useText();
  const [readAt] = useState(() => Date.now());
  const until = mayLandUntil(send.ttlAt);
  return (
    <p className="m-0 mt-1">
      {paymentWords(send)}.{' '}
      {until <= readAt ? say('came-with.sent-look') : say('came-with.sent-wait', { time: timeOfDay(until) })}
    </p>
  );
}

export function CameWithTheWallet({
  walletId,
  came,
  wasHere
}: {
  readonly walletId: string;
  readonly came: CameWithIt;
  /** Whether this browser held the wallet already: what was here stayed. */
  readonly wasHere: boolean;
}): ReactNode {
  return came === null ? <NothingCame /> : <Came walletId={walletId} came={came} wasHere={wasHere} />;
}

function Came({
  walletId,
  came,
  wasHere
}: {
  readonly walletId: string;
  readonly came: Unpacked;
  readonly wasHere: boolean;
}): ReactNode {
  const say = useText();
  const things = whatCame(say, came.rows);
  const { records, unread } = sendsThatCame(came.rows);
  const sends = records.filter(isToCheck);
  const conversions = useConversionsThatCame(
    walletId,
    came.rows.flatMap(({ kind, value }) => (kind === WalletKinds.conversions ? [value] : []))
  );
  const leftOut = came.leftOut + unread.length;
  return (
    <>
      <Card>
        <CardContent>
          <h2 className="m-0 mb-2">{say('came-with.title')}</h2>
          <RowItems>
            {things.map(([title, says]) => (
              <RowItem key={title} title={title} subtitle={says} />
            ))}
            {things.length === 0 && <RowItem title={say('came-with.nothing')} />}
          </RowItems>
          {wasHere && <p className="m-0 mt-3 text-sm text-muted-foreground">{say('came-with.was-here')}</p>}
        </CardContent>
      </Card>
      {came.without !== null && (
        <StatusAlert role={null} title={say('came-with.no-details')}>
          {say('came-with.no-details-how')}
        </StatusAlert>
      )}
      {sends.length > 0 && (
        <StatusAlert tone="warning" role={null} title={say('came-with.sent', { count: sends.length })}>
          {sends.map((send) => (
            <OnItsWay key={send.key} send={send} />
          ))}
        </StatusAlert>
      )}
      {conversions.kept > 0 && (
        <StatusAlert role={null} title={say('came-with.conversions', { count: conversions.kept })}>
          {say('came-with.conversions-what')}
        </StatusAlert>
      )}
      <ConversionsMissed count={conversions.missed} />
      {leftOut > 0 && (
        <StatusAlert tone="warning" role={null} title={say('came-with.left-out', { count: leftOut })}>
          {say('came-with.maybe-sent')}
        </StatusAlert>
      )}
      <OldDeviceStays />
    </>
  );
}

function NothingCame(): ReactNode {
  const say = useText();
  return (
    <>
      <StatusAlert tone="warning" role={null} title={say('came-with.unread')}>
        <p className="m-0">{say('came-with.unread-what')}</p>
        <p className="m-0 mt-1">{say('came-with.maybe-sent')}</p>
      </StatusAlert>
      <OldDeviceStays />
    </>
  );
}

function OldDeviceStays(): ReactNode {
  const say = useText();
  return (
    <StatusAlert tone="warning" role={null} title={say('came-with.keep-old')}>
      {say('came-with.keep-old-why')}
    </StatusAlert>
  );
}
