/* Which account an ask that pays pays from: the one picked before the passkey, one picked here, or a refusal when
 * another wallet opened than the one picked. */
import type { Secret } from 'midnight-identity/keys/derivation';
import type { Ask } from 'midnight-identity/profile/request';
import { walletIdOf } from 'midnight-identity/store';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { Button, Section, useText } from 'vaults-ui';

import { displayNameOf, MAIN_ACCOUNT, WALLET_ACCOUNTS } from '../accounts/subwallets.js';
import { accountNamesOf, walletNameOf } from '../accounts/wallet-names.js';
import { bringsMoney } from '../components/before-money.js';
import { StatusAlert } from '../components/status.js';
import { useSession } from '../session.js';
import { paysCoins, showsBalancesAlone, startsOnTheMain } from './approve-slot.js';
import { JustMadeHere } from './just-made-here.js';
import type { PaysFrom } from './paying-pick.js';
import { keepPayingPick, OFFERED, paysFrom } from './paying-pick.js';

/** What stands over the accounts to pick from. */
export const pickTitle = (request: Ask): string =>
  showsBalancesAlone(request) ? 'ask.balances.choose' : 'ask.pays.choose';

/** The words for what an ask takes from its account: `key` for coins, its `-fee` form where only a network fee may
 * be paid. */
export const paidWords = (request: Ask, key: 'ask.pays.choose-why' | 'ask.pays.choose-open'): string => {
  if (showsBalancesAlone(request)) return 'ask.balances.which';
  return paysCoins(request) ? key : `${key}-fee`;
};

/** How the account came to be picked: before the passkey, here in an open wallet, or left as offered, for a fee
 * alone. */
export type PickedHow = 'before' | 'here' | 'offered';

/** The line naming the account an ask pays from, for what it pays and how that account came to be picked. */
const paysFromWords = (request: Ask, how: PickedHow): string => {
  const what = paysCoins(request) ? 'ask.pays.from' : 'ask.pays.from-fee';
  return how === 'before' ? what : `${what}-${how}`;
};

/** The account that pays and its wallet, by name, and which other sites already hold its address. */
export function PaysFromAccount({
  request,
  how,
  secret,
  account,
  shared,
  recordUnread = false
}: {
  readonly request: Ask;
  readonly how: PickedHow;
  readonly secret: Secret;
  readonly account: number;
  readonly shared: readonly string[];
  /** This wallet's record could not be read, so whether another site holds the account's address is not known. */
  readonly recordUnread?: boolean;
}): ReactNode {
  const t = useText();
  const wallet = walletNameOf(walletIdOf(secret)) ?? t('ask.pays.this-wallet');
  return (
    <>
      <p className="m-0 text-sm" data-pays-from-account>
        {t(paysFromWords(request, how), {
          account: displayNameOf(account, accountNamesOf(walletIdOf(secret))),
          wallet
        })}
      </p>
      {recordUnread && (
        <p className="m-0 text-sm" data-pays-from-record-unread>
          {t('ask.pays.record-unread')}
        </p>
      )}
      {shared.length > 0 && (
        <StatusAlert tone="warning" role={null} title={t('ask.pays.shared-title')}>
          <div data-pays-from-shared>
            {shared.map((origin) => (
              <p className="m-0 font-mono text-foreground" key={origin}>
                {origin}
              </p>
            ))}
          </div>
          <p className="m-0">{t('ask.pays.shared')}</p>
        </StatusAlert>
      )}
    </>
  );
}

/** Nothing runs: no account was picked, or another wallet opened. Picking again locks this wallet, so the window
 * before the passkey shows its list for the same ask. */
export function PaysFromRefused({
  why,
  onDecline
}: {
  readonly why: 'another-wallet';
  readonly onDecline: () => void;
}): ReactNode {
  const t = useText();
  const { lock } = useSession();
  return (
    <>
      <StatusAlert tone="danger" title={t('ask.pays.refused-title')}>
        <p className="m-0" data-pays-from-refused={why}>
          {t(`ask.pays.${why}`)}
        </p>
      </StatusAlert>
      <div className="flex flex-wrap gap-2" data-ask-actions>
        <Button size="lg" type="button" variant="default" onClick={() => lock()} data-pick-again>
          {t('ask.pays.again')}
        </Button>
        <Button size="lg" type="button" variant="ghost" onClick={onDecline} data-decline>
          {t('ask.decline')}
        </Button>
      </div>
    </>
  );
}

/** An ask that has its account picked is answered only from that one, picked before the passkey or here, and only once this
 * wallet's record is read. */
export function PaysWhenPicked(props: PaysWhenPickedProps): ReactNode {
  /* Each ask, in each wallet, is judged afresh: a pick kept for one ask never carries into the next. */
  return <PaysWhenPickedFor key={`${props.request.nonce}:${props.thisWallet}`} {...props} />;
}

interface PaysWhenPickedProps {
  readonly request: Ask;
  readonly thisWallet: string;
  readonly secret: Secret;
  readonly onDecline: () => void;
  readonly render: (account: number, how: PickedHow) => ReactNode;
  /** The account this wallet offers the asking site, once this wallet's record is read; null until then. */
  readonly offered: number | null;
}

function PaysWhenPickedFor({
  request,
  thisWallet,
  secret,
  onDecline,
  render,
  offered
}: PaysWhenPickedProps): ReactNode {
  const t = useText();
  const [pays, setPays] = useState<PaysFrom>(() => paysFrom(request, thisWallet));
  const [pickedHere, setPickedHere] = useState(false);
  if (pays.of === 'another-wallet') return <PaysFromRefused why="another-wallet" onDecline={onDecline} />;
  /* Which account the site is offered, and which sites have an account's address, are in this wallet's record, so
   * nothing runs before it is read. */
  if (offered === null && pays.of === 'picked' && pays.account !== OFFERED)
    return (
      <p className="m-0 text-sm text-muted-foreground" data-reading-record>
        {t('ask.pays.reading-record')}
      </p>
    );
  if (offered === null && (pays.of === 'picked' || !startsOnTheMain(request)))
    return (
      <p className="m-0 text-sm text-muted-foreground" data-reading-offered>
        {t('ask.pays.reading-offered')}
      </p>
    );
  if (pays.of === 'picked') {
    return pays.account === OFFERED
      ? render(offered!, 'offered')
      : render(pays.account, pickedHere ? 'here' : 'before');
  }
  const pick = (account: number): void => {
    keepPayingPick(request, { walletId: thisWallet, account });
    setPickedHere(true);
    setPays(paysFrom(request, thisWallet));
  };
  /* An ask that pays only a fee starts on the account offered to the site, and any other on the main account. */
  const first = startsOnTheMain(request) || offered === null ? MAIN_ACCOUNT : offered;
  return <PickInOpenWallet request={request} secret={secret} first={first} onPick={pick} onDecline={onDecline} />;
}

function PickInOpenWallet({
  request,
  secret,
  first,
  onPick,
  onDecline
}: {
  readonly request: Ask;
  readonly secret: Secret;
  readonly first: number;
  readonly onPick: (account: number) => void;
  readonly onDecline: () => void;
}): ReactNode {
  const t = useText();
  const [account, setAccount] = useState<number>(first);
  const names = accountNamesOf(walletIdOf(secret));
  return (
    <>
      {bringsMoney(request) && <JustMadeHere />}
      <Section
        list={false}
        box={false}
        aria-label={t(pickTitle(request))}
        title={t(pickTitle(request))}
        description={t(paidWords(request, 'ask.pays.choose-open'))}
      >
        <ul className="plain" data-accounts-in-open-wallet>
          <AccountChoices
            names={names}
            group="paying-account-open"
            picked={(each) => account === each}
            disabled={false}
            onPick={setAccount}
            marked={(each) => ({ 'data-pays-from-open': String(each) })}
          />
        </ul>
        <div className="flex flex-wrap gap-2" data-ask-actions>
          <Button size="lg" type="button" variant="default" onClick={() => onPick(account)} data-pay-from-open>
            {t(showsBalancesAlone(request) ? pickTitle(request) : 'ask.pays.use')}
          </Button>
          <Button size="lg" type="button" variant="ghost" onClick={onDecline} data-decline>
            {t('ask.decline')}
          </Button>
        </div>
      </Section>
    </>
  );
}

/** A wallet's accounts as one choice each, by name, for the window before the passkey and for an open wallet. */
export function AccountChoices({
  names,
  group,
  picked,
  disabled,
  onPick,
  marked,
  valueFor = String
}: {
  readonly names: Readonly<Record<string, string>>;
  readonly group: string;
  readonly picked: (account: number) => boolean;
  readonly disabled: boolean;
  readonly onPick: (account: number) => void;
  readonly marked: (account: number) => Readonly<Record<string, string>>;
  readonly valueFor?: (account: number) => string;
}): ReactNode {
  return (
    <>
      {WALLET_ACCOUNTS.map((each) => (
        <AccountChoice
          key={each}
          group={group}
          value={valueFor(each)}
          picked={picked(each)}
          disabled={disabled}
          onPick={() => onPick(each)}
          marked={marked(each)}
        >
          {displayNameOf(each, names)}
        </AccountChoice>
      ))}
    </>
  );
}

/** One account to pick, by the words it is named with. */
export function AccountChoice({
  group,
  value,
  picked,
  disabled,
  onPick,
  marked,
  children
}: {
  readonly group: string;
  readonly value: string;
  readonly picked: boolean;
  readonly disabled: boolean;
  readonly onPick: () => void;
  readonly marked: Readonly<Record<string, string>>;
  readonly children: string;
}): ReactNode {
  return (
    <li>
      <label className="flex items-baseline gap-2">
        <input
          type="radio"
          name={group}
          value={value}
          checked={picked}
          disabled={disabled}
          onChange={onPick}
          {...marked}
        />
        <span>{children}</span>
      </label>
    </li>
  );
}
