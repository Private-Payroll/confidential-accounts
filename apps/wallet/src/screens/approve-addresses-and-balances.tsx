import type { Identity } from 'midnight-identity/keys/derivation';
import {
  type AddressesAndBalances,
  addressesAndBalancesAnswerFor,
  AddressesAndBalancesRefused,
  type AddressesAndBalancesShown,
  type BalancesShown,
  type HeldAmount,
  type Visibility
} from 'midnight-identity/profile/addresses-and-balances';
import type { Channel } from 'midnight-identity/profile/channel';
import { recordAddressShown } from 'midnight-identity/profile/model';
import type { AddressesAndBalancesRequest } from 'midnight-identity/profile/request';
import type { ReactNode } from 'react';
import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Button, Section, useText } from 'vaults-ui';

import type { OwnedAddress } from '../accounts/owned-address.js';
import { nightFromStars } from '../chain/amount.js';
import { BalanceEnginesContext } from '../chain/balance-context.js';
import type { BalanceEngine, BalanceState } from '../chain/balance-state.js';
import { GIVE_UP_AFTER_MS, NIGHT_RAW, NIGHT_UNSHIELDED_RAW } from '../chain/balance-state.js';
import { otherTokenLines, shortColour, smallestUnits } from '../chain/shielded-tokens.js';
import { StatusAlert } from '../components/status.js';
import type { Consent } from '../framing.js';
import { useAnswerAtOnce } from '../framing.js';
import { refuseIfItCarriesASecret } from '../keyring/nothing-secret-crosses.js';
import { hrefOf } from '../routes.js';
import { type Giving, handOver, lineKept } from './approve-written-first.js';

type Shown = BalancesShown & Partial<Pick<AddressesAndBalancesShown, 'addresses'>>;

/** What one side of the wallet is doing while the screen reads it. */
type Side =
  | { readonly of: 'reading' }
  | { readonly of: 'read'; readonly asOf: number; readonly amounts: readonly HeldAmount[] }
  | { readonly of: 'not-read' };

/** One side's amounts, from its engine's figure: NIGHT under its own identifier, then every other token above zero. */
const amountsOf = (
  visibility: Visibility,
  nightToken: string,
  synced: Extract<BalanceState, { name: 'synced' }>
): readonly HeldAmount[] => [
  { token: nightToken, amount: synced.night.toString(), visibility },
  ...otherTokenLines(synced.others).map(([token, amount]) => ({ token, amount: amount.toString(), visibility }))
];

type Sides = Readonly<Record<Visibility, Side>>;

const READING: Sides = { private: { of: 'reading' }, public: { of: 'reading' } };

/** Reads one side until it is known or its time is up, and says so once. A figure from before `since` is not taken. */
function readSide(
  start: BalanceEngine,
  { identity, account, since }: { readonly identity: Identity; readonly account: number; readonly since: number },
  figureOf: (state: Extract<BalanceState, { name: 'synced' }>) => readonly HeldAmount[],
  tell: (side: Side) => void
): () => void {
  let settled = false;
  const stops: (() => void)[] = [];
  const end = (): void => {
    settled = true;
    for (const stop of stops) stop();
  };
  const settle = (side: Side): void => {
    if (settled) return;
    end();
    tell(side);
  };
  const deadline = setTimeout(() => {
    settle({ of: 'not-read' });
  }, GIVE_UP_AFTER_MS);
  stops.push(() => {
    clearTimeout(deadline);
  });
  const stop = start(identity, account, (state) => {
    if (state.name === 'synced' && state.asOf >= since)
      settle({ of: 'read', asOf: state.asOf, amounts: figureOf(state) });
    else if (state.name === 'failed') settle({ of: 'not-read' });
  });
  stops.push(stop);
  if (settled) stop();
  return () => {
    if (!settled) end();
  };
}

/** Both sides of one wallet, read afresh as the screen opens and again for another wallet; one not read is not known, never zero. */
function useBothSides(identity: Identity, account: number, now: () => number): Sides {
  const { shielded, unshielded } = useContext(BalanceEnginesContext);
  const [read, setRead] = useState<{ readonly account: number; readonly sides: Sides }>({ account, sides: READING });
  useEffect(() => {
    const of = { identity, account, since: now() };
    const tell = (visibility: Visibility) => (side: Side) => {
      setRead((was) => ({
        account,
        sides: { ...(was.account === account ? was.sides : READING), [visibility]: side }
      }));
    };
    const stops = [
      readSide(shielded, of, (state) => amountsOf('private', NIGHT_RAW, state), tell('private')),
      readSide(unshielded, of, (state) => amountsOf('public', NIGHT_UNSHIELDED_RAW, state), tell('public'))
    ];
    return () => {
      for (const stop of stops) stop();
      setRead({ account, sides: READING });
    };
  }, [shielded, unshielded, identity, account, now]);
  return read.account === account ? read.sides : READING;
}

/** What the press hands over, once both sides have settled; null while either is still being read. No `owned`, no address. */
export const shownFrom = (owned: OwnedAddress | null, sides: Sides): Shown | null => {
  if (sides.private.of === 'reading' || sides.public.of === 'reading') return null;
  const asOf = (side: Side): number | null => (side.of === 'read' ? side.asOf : null);
  const amounts = (side: Side): readonly HeldAmount[] => (side.of === 'read' ? side.amounts : []);
  return {
    ...(owned === null ? {} : { addresses: { private: owned.address.bech32 } }),
    balances: [...amounts(sides.private), ...amounts(sides.public)],
    read: { private: asOf(sides.private), public: asOf(sides.public) }
  };
};

/** One amount, in words: NIGHT is named; any other token is shown by its smallest units and its identifier. */
const sayAmount = (a: HeldAmount): ReactNode =>
  a.token === (a.visibility === 'private' ? NIGHT_RAW : NIGHT_UNSHIELDED_RAW) ? (
    <>{nightFromStars(BigInt(a.amount))} tNIGHT</>
  ) : (
    <>
      {smallestUnits(BigInt(a.amount))} of token <span title={a.token}>{shortColour(a.token)}</span>
    </>
  );

const moment = (ms: number): string => new Date(ms).toLocaleString();

/** One side as the page sees it: its address only where the page is handed it (the private side), then its balance. */
function SideShown({
  visibility,
  address,
  side,
  shown
}: {
  readonly visibility: Visibility;
  readonly address: string | null;
  readonly side: Side;
  readonly shown: Shown | null;
}): ReactNode {
  const t = useText();
  const title = visibility === 'private' ? 'Private' : 'Public';
  /* What is listed is what the press sends: once both sides are read it is read from the very value the press hands over. */
  const amounts =
    shown === null
      ? side.of === 'read'
        ? side.amounts
        : []
      : shown.balances.filter((b) => b.visibility === visibility);
  return (
    <div className="flex flex-col gap-1" data-side={visibility}>
      {address !== null && (
        <>
          <p className="m-0 text-sm text-muted-foreground">{`${title} address`}</p>
          <p className="m-0 font-mono break-all text-sm" data-side-address>
            {address}
          </p>
        </>
      )}
      <p className="m-0 text-sm text-muted-foreground">{`${title} balance`}</p>
      {visibility === 'public' && (
        <p className="m-0 text-sm text-muted-foreground" data-public-record>
          {t('ask.addresses.public-record')}
        </p>
      )}
      {side.of === 'reading' && (
        <p className="m-0 text-sm text-muted-foreground" data-side-reading>
          Reading this from the network.
        </p>
      )}
      {side.of === 'not-read' && (
        <p className="m-0 text-sm text-warn-text" data-side-not-read>
          {`This wallet could not read your ${visibility} balance, so the page is told it is not known rather than shown a figure. To try again, close this window and ask again from the page.`}
        </p>
      )}
      {side.of === 'read' && (
        <>
          <ul className="m-0 list-none p-0 text-sm" data-side-amounts>
            {amounts.map((a) => (
              <li key={a.token} data-token={a.token}>
                {sayAmount(a)}
              </li>
            ))}
          </ul>
          <p className="m-0 text-xs text-muted-foreground" data-side-as-of>{`As of ${moment(side.asOf)}`}</p>
        </>
      )}
    </div>
  );
}

type Stage =
  | { of: 'ready' }
  | { of: 'refused'; says: string }
  | { of: 'sent'; at: number; shown: Shown; account: string; written: boolean };

/** Which account the balances are of, where no address beside them says so. */
function WhoseBalances({ account }: { readonly account: string }): ReactNode {
  const t = useText();
  return (
    <p className="m-0 text-sm" data-balances-of>
      {t('ask.balances.of', { account })}
    </p>
  );
}

/** One side as it was handed over, for the screen that says what went. */
const sideSent = (shown: Shown, visibility: Visibility): Side => {
  const asOf = shown.read[visibility];
  return asOf === null
    ? { of: 'not-read' }
    : { of: 'read', asOf, amounts: shown.balances.filter((b) => b.visibility === visibility) };
};

/** What went, as it went: the answer is kept with the stage, and a later reading never changes this screen. */
function Sent({
  origin,
  at,
  shown,
  account,
  written
}: {
  readonly origin: string;
  readonly at: number;
  readonly shown: Shown;
  readonly account: string;
  /** Whether the wallet's history says so too. */
  readonly written: boolean;
}): ReactNode {
  const t = useText();
  const address = shown.addresses?.private ?? null;
  /* Focus follows the press to what it did, so a keyboard or screen-reader user is told. */
  const heading = useRef<HTMLHeadingElement | null>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  return (
    <>
      <h1 ref={heading} tabIndex={-1} data-shown-heading>
        {address === null
          ? t('ask.balances.sent-title', { origin })
          : `You showed ${origin} your wallet’s private address and balances`}
      </h1>
      <p className="lede" data-shown>
        {address === null
          ? t('ask.balances.sent', { when: moment(at) })
          : `On ${moment(at)} this wallet showed the page the private address and balances below. Nothing was signed and nothing was paid.`}
      </p>
      {address === null && <WhoseBalances account={account} />}
      <SideShown visibility="private" address={address} side={sideSent(shown, 'private')} shown={shown} />
      <SideShown visibility="public" address={null} side={sideSent(shown, 'public')} shown={shown} />
      {!written && (
        <StatusAlert tone="warning" title={t('ask.addresses.not-written-title')}>
          <p className="m-0" data-not-written-down>
            {t('ask.addresses.not-written')}
          </p>
        </StatusAlert>
      )}
      <p style={{ marginTop: '1.5rem' }}>
        <a href={hrefOf('home')}>&larr; Your wallet</a>
      </p>
    </>
  );
}

/** All that the press hands over, with the private address only where the page asked for it. */
function WhatThePageSees({
  account,
  address,
  sides,
  shown
}: {
  readonly account: string;
  readonly address: string | null;
  readonly sides: Sides;
  readonly shown: Shown | null;
}): ReactNode {
  const t = useText();
  return (
    <Section
      list={false}
      box={false}
      aria-label="What the page will see"
      title="What the page will see"
      description="Exactly this, and only after you press. The page can keep it."
    >
      {address === null && <WhoseBalances account={account} />}
      <SideShown visibility="private" address={address} side={sides.private} shown={shown} />
      <SideShown visibility="public" address={null} side={sides.public} shown={shown} />
      <p className="m-0 text-sm text-muted-foreground" data-nothing-signed>
        {address === null
          ? t('ask.balances.lede')
          : 'Nothing is signed, and nothing can be paid with this. The page cannot see your private balance unless you press Show them. This answer does not hand the page your public address, but anyone can read public amounts on the network, so an exact public amount can point to it.'}
      </p>
    </Section>
  );
}

/**
 * Asks before a page is shown what one wallet holds, with its private address where the page asked for it. The public address is
 * never handed over: with it a page could follow every public payment to and from it.
 */
export function ApproveAddressesAndBalances({
  request,
  identity,
  owned,
  channel,
  consent,
  whoIsAsking,
  whichWallet,
  onDecline,
  giving,
  onBusy,
  now = Date.now,
  answerAtOnce = false
}: {
  readonly request: AddressesAndBalancesRequest;
  readonly identity: Identity;
  /** The wallet chosen on screen: its private address is the one shown and sent. */
  readonly owned: OwnedAddress;
  readonly channel: Channel | null;
  readonly consent: Consent;
  readonly whoIsAsking: ReactNode;
  readonly whichWallet: ReactNode;
  readonly onDecline: () => void;
  /** How the answer is written down and handed over. */
  readonly giving: Giving;
  /** Told when the wallet may no longer be changed: once the page has its answer. */
  readonly onBusy?: (locked: boolean) => void;
  readonly now?: () => number;
  /** True when the person approved this ask before the passkey: it is then answered without a press once the checks its button waits for agree and the wallet offered is one no other site has. */
  readonly answerAtOnce?: boolean;
}): ReactNode {
  const [stage, setStage] = useState<Stage>({ of: 'ready' });
  const sides = useBothSides(identity, owned.account, now);
  const t = useText();
  const isAddressLeftOut = request.withoutAddress === true;
  const shown = shownFrom(isAddressLeftOut ? null : owned, sides);
  /* The press hands over `shown` - the value this render listed - and nothing else. */
  const show = useCallback((): void => {
    if (!consent.ok || stage.of !== 'ready' || channel === null || shown === null) return;
    const at = now();
    let answer: AddressesAndBalances;
    try {
      answer = addressesAndBalancesAnswerFor(request, shown, at);
      refuseIfItCarriesASecret(answer);
    } catch (e) {
      setStage({
        of: 'refused',
        says:
          e instanceof AddressesAndBalancesRefused
            ? 'This wallet could not finish reading your balances, so nothing has been shown to the page. Close this window and ask again from the page.'
            : 'Nothing has been shown to the page. Close this window and ask again from the page.'
      });
      return;
    }
    const { origin, name, rdns } = request.requester;
    const address = shown.addresses?.private;
    giving.answerOnce(async () => {
      /* Nothing is written down of an answer without an address: what is kept is which sites have one. */
      const written =
        address === undefined ||
        channel.over() ||
        (await lineKept(giving, (held) =>
          recordAddressShown(held, { origin, name, rdns }, owned.account, address, at)
        ));
      const setSentAt = (): void => {
        onBusy?.(true);
        setStage({ of: 'sent', at, shown, account: owned.owner, written });
      };
      handOver({ setSentAt, setChannelState: giving.setChannelState }, channel, answer, at);
    });
  }, [consent, stage, channel, shown, now, request, owned, giving, onBusy]);
  useAnswerAtOnce(answerAtOnce, consent.ok && stage.of === 'ready' && channel !== null && shown !== null, show);

  if (stage.of === 'sent') return <Sent origin={request.requester.origin} {...stage} />;

  return (
    <>
      <h1 data-headline>
        {isAddressLeftOut
          ? t('ask.balances.headline', { origin: request.requester.origin })
          : `Show ${request.requester.origin} your wallet’s private address and balances`}
      </h1>
      {stage.of === 'refused' && (
        <StatusAlert tone="danger" title="Nothing was shown to the page">
          <p className="m-0" data-addresses-refused>
            {stage.says}
          </p>
        </StatusAlert>
      )}
      {whichWallet}
      <WhatThePageSees
        account={owned.owner}
        address={isAddressLeftOut ? null : owned.address.bech32}
        sides={sides}
        shown={shown}
      />
      {whoIsAsking}
      <div className="flex flex-wrap gap-2">
        <Button
          size="lg"
          type="button"
          variant="default"
          onClick={show}
          data-approve
          data-show-addresses
          disabled={!consent.ok || stage.of !== 'ready' || channel === null || shown === null}
        >
          Show them
        </Button>
        <Button size="lg" type="button" variant="ghost" data-decline onClick={onDecline}>
          Do not show them
        </Button>
      </div>
    </>
  );
}
