/** Which wallet and account the window before the passkey opens. */
import type { Ask } from 'midnight-identity/profile/request';
import { OF_THE_BROWSER } from 'midnight-identity/store';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { Section, useText } from 'vaults-ui';

import { useDrawn } from '../accounts/drawn.js';
import { MAIN_ACCOUNT } from '../accounts/subwallets.js';
import { accountNamesOf, walletNameOf } from '../accounts/wallet-names.js';
import { StatusAlert } from '../components/status.js';
import { pickedHere, signedInWalletHere } from '../lib/signed-in-here.js';
import { useSession } from '../session.js';
import { AccountChoices, paidWords } from './approve-pays-from.js';
import { isPayingAsk, paysCoins } from './approve-slot.js';
import type { PayingPick, PickedAccount } from './paying-pick.js';
import { OFFERED } from './paying-pick.js';

/** The account that pays until the person picks another: the main one for coins, and for a network fee alone the
 * one offered to the site. */
export const firstPickOf = (request: Ask): PickedAccount => (paysCoins(request) ? MAIN_ACCOUNT : OFFERED);

/** Which wallet the window's Approve opens, and the list to pick from when none is kept for the page. Where the ask
 * pays, the wallet and its account are picked together. */
export function useWalletThatOpens(request: Ask, cannotOpen: string | null) {
  const t = useText();
  const { wallets, walletId, passkeyRefused } = useSession();
  const origin = request.requester.origin;
  /* Which wallet opens: decided from this browser's list and the page's last sign-in, before anything is unlocked. */
  useDrawn(OF_THE_BROWSER, 'signedInTo');
  useDrawn(OF_THE_BROWSER, 'pickedFor');
  const remembered = signedInWalletHere(origin);
  const pick = pickedHere(origin);
  const kept = remembered.of === 'here' ? remembered.walletId : pick;
  /* A passkey refused because it cannot open the named wallet is not pressed again: the list is the way on. */
  const refused = passkeyRefused !== null || cannotOpen !== null;
  const fixed = request.kind !== 'sign-in' && !refused ? kept : null;
  const offerList = fixed === null && (wallets.length > 1 || remembered.of === 'gone' || refused);
  const [picked, setPicked] = useState<string>(() =>
    request.kind === 'sign-in' && remembered.of === 'here' ? remembered.walletId : (kept ?? walletId)
  );
  const opens = fixed ?? (offerList ? picked : walletId);
  const nameOf = (id: string): string => {
    const index = wallets.findIndex((wallet) => wallet.id === id);
    return walletNameOf(id) ?? t('ask.wallet.unnamed', { n: index + 1 });
  };
  const [account, setAccount] = useState<PickedAccount>(() => firstPickOf(request));
  const payingWallets = fixed !== null ? [fixed] : offerList ? wallets.map((wallet) => wallet.id) : [walletId];
  const payingPick = (): PayingPick => ({ walletId: opens, account });
  const pickToPay = (id: string, picking: number): void => {
    setPicked(id);
    setAccount(picking);
  };
  return {
    remembered,
    refused,
    fixed,
    offerList,
    picked,
    setPicked,
    opens,
    nameOf,
    account,
    payingWallets,
    payingPick,
    pickToPay
  };
}
export type WalletThatOpens = ReturnType<typeof useWalletThatOpens>;

/** The wallet that opens, named, or the list to pick it from; for an ask that pays, the accounts to pick from. */
export function WhichWalletOpens({
  request,
  which,
  busy
}: {
  readonly request: Ask;
  readonly which: WalletThatOpens;
  readonly busy: string | null;
}): ReactNode {
  const t = useText();
  const { wallets } = useSession();
  const origin = request.requester.origin;
  const { remembered, fixed, offerList, picked, setPicked, nameOf } = which;
  if (isPayingAsk(request)) return <PayingAccounts request={request} which={which} busy={busy} />;
  return (
    <>
      {fixed !== null && (
        <p className="m-0 text-sm text-muted-foreground" data-opens-wallet>
          {t('ask.wallet.opens', { wallet: nameOf(fixed) })}
        </p>
      )}
      {offerList && (
        <Section
          list={false}
          box={false}
          aria-label={t('ask.wallet.choose')}
          title={t('ask.wallet.choose')}
          description={t('ask.wallet.choose-why', { count: wallets.length })}
        >
          {remembered.of === 'gone' && <RememberedWalletGone origin={origin} />}
          <ul className="plain" data-wallets-to-choose>
            {wallets.map((wallet) => (
              <li key={wallet.id}>
                <label className="flex items-baseline gap-2">
                  <input
                    type="radio"
                    name="answering-wallet"
                    value={wallet.id}
                    checked={picked === wallet.id}
                    disabled={busy !== null}
                    onChange={() => setPicked(wallet.id)}
                    data-wallet-choice={wallet.id}
                  />
                  <span>{nameOf(wallet.id)}</span>
                </label>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </>
  );
}

/** The page's remembered wallet is no longer held here. */
function RememberedWalletGone({ origin }: { readonly origin: string }): ReactNode {
  const t = useText();
  return (
    <StatusAlert tone="warning" role={null} title={t('ask.wallet.gone-title')}>
      <p className="m-0" data-remembered-wallet-gone>
        {t('ask.wallet.gone', { origin })}
      </p>
    </StatusAlert>
  );
}

/** The accounts that may pay, each under its wallet, of the wallets this window may open. No balance is shown: that
 * needs the wallet open. */
function PayingAccounts({
  request,
  which,
  busy
}: {
  readonly request: Ask;
  readonly which: WalletThatOpens;
  readonly busy: string | null;
}): ReactNode {
  const t = useText();
  const origin = request.requester.origin;
  const { remembered, opens, account, payingWallets, pickToPay, nameOf } = which;
  return (
    <Section
      list={false}
      box={false}
      aria-label={t('ask.pays.choose')}
      title={t('ask.pays.choose')}
      description={t(paidWords(request, 'ask.pays.choose-why'))}
    >
      {remembered.of === 'gone' && <RememberedWalletGone origin={origin} />}
      {account === OFFERED && (
        <p className="m-0 text-sm" data-pays-from-offered>
          {t('ask.pays.offered')}
        </p>
      )}
      <ul className="plain" data-accounts-to-choose>
        {payingWallets.map((id) => {
          const names = accountNamesOf(id);
          return (
            <li key={id}>
              <p className="m-0 font-medium" data-paying-wallet>
                {nameOf(id)}
              </p>
              <ul className="plain ps-4">
                <AccountChoices
                  names={names}
                  group="paying-account"
                  picked={(each) => opens === id && account === each}
                  disabled={busy !== null}
                  onPick={(each) => pickToPay(id, each)}
                  valueFor={(each) => `${id}:${each}`}
                  marked={(each) => ({ 'data-pays-from': `${id}:${each}` })}
                />
              </ul>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
