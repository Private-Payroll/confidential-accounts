/*
 * The screens for the asks that hand off to a screen of their own: an action, a committee change, a records key, a retired company creation, a join code, and addresses and balances.
 * Each passes the screen's channel, consent and wallet choice on.
 */
import { NETWORK } from 'midnight-identity/network';
import type { Refusal } from 'midnight-identity/profile/channel';
import type { Profile } from 'midnight-identity/profile/model';
import type { Ask } from 'midnight-identity/profile/request';
import type { ReactNode } from 'react';

/* This wallet's own receiving addresses, which a join code's screen is given:
 * `../accounts/derived.ts`. */
import { receivesAt } from '../accounts/derived.js';
import { ownedAddressFor } from '../accounts/owned-address.js';
import { alsoUsedBy, chooseSlot } from '../accounts/slot-choice.js';
import { accountNamesOf } from '../accounts/wallet-names.js';
import { actionFor } from '../actions/registry.js';
import { ActionRunner } from '../actions/runner-screen.js';
import { StatusAlert } from '../components/status.js';
import { ApproveAddressesAndBalances } from './approve-addresses-and-balances.js';
import { ApproveCommittee } from './approve-committee.js';
import { ApproveJoinCode } from './approve-join-code.js';
import type { PickedHow } from './approve-pays-from.js';
import { PaysFromAccount, PaysWhenPicked } from './approve-pays-from.js';
import { ApproveRecordsKey } from './approve-records-key.js';
import type { AskedScreen } from './approve-shape.js';
import { asksBeforeItSends, isPayingAsk, paysCoins, showsBalancesAlone } from './approve-slot.js';
import { FINGERPRINT_TEXT } from './approve-text.js';
import { ownJoinKeysOf } from './join-code-reader-key.js';

/** The other sites that already hold the paying account's address, read from this wallet's record once it is open. */
const sharedWith = (profile: Profile | null, account: number, request: Ask): readonly string[] =>
  profile === null ? [] : alsoUsedBy(profile, account, request.requester.origin);

/*
 * An action runs on a screen of its own in the wallet, as the send screen does, and not in a dialog pushed over the
 * page that asked.
 */
export function actView(v: AskedScreen<Extract<Ask, { kind: 'act' }>>): ReactNode {
  const {
    identity,
    secret,
    now,
    framing,
    setChannelState,
    channel,
    subwallet,
    thisWallet,
    profile,
    opened,
    startedAfresh,
    request,
    consent,
    walletRecord,
    say,
    atOnce
  } = v;
  const action = actionFor(request.intent.name);
  if (action === null) {
    return (
      <StatusAlert tone="danger" title={say('ask.act.not-run-title')}>
        <p className="m-0" data-act-not-run>
          {say('ask.act.not-run')}
        </p>
      </StatusAlert>
    );
  }
  const refuse = (why: Refusal): void => {
    channel?.refuse(why);
    setChannelState({ of: 'waiting' });
  };
  const decline = (): void => refuse('declined');
  /*
   * The account this wallet offers the site. An ask that pays only a fee is paid from it unless the person picks
   * another.
   */
  const choice = profile === null ? null : chooseSlot(profile, request.requester.origin);
  const recordUnread = startedAfresh || (opened !== null && opened.of === 'unopenable');
  /*
   * The action waits for a press beside its account in two cases: this wallet's record could not say which sites have
   * that account, or the person left the offered account and other sites already have it.
   */
  const offeredAsks = choice !== null && choice.because === 'every-slot-used';
  const runner = (account: number, how: PickedHow | null): ReactNode => {
    const pressOnceOpen =
      how !== null &&
      ((paysCoins(request) && !asksBeforeItSends(request)) || recordUnread || (how === 'offered' && offeredAsks));
    return (
      <ActionRunner
        request={request}
        action={action}
        channel={channel}
        identity={identity}
        secret={secret}
        consent={consent}
        framing={framing}
        atOnce={atOnce}
        now={now}
        wallet={walletRecord}
        account={account}
        pressOnceOpen={pressOnceOpen}
        {...(how === null
          ? {}
          : {
              payingFrom: (
                <PaysFromAccount
                  request={request}
                  how={how}
                  secret={secret}
                  account={account}
                  shared={sharedWith(profile, account, request)}
                  recordUnread={recordUnread}
                />
              )
            })}
        onDecline={decline}
        onRefused={() => refuse('not-allowed')}
      />
    );
  };
  if (!isPayingAsk(request)) return runner(subwallet, null);
  return (
    <PaysWhenPicked
      request={request}
      thisWallet={thisWallet}
      secret={secret}
      onDecline={decline}
      offered={choice?.account ?? null}
      render={runner}
    />
  );
}

export function committeeView(v: AskedScreen<Extract<Ask, { kind: 'committee' }>>): ReactNode {
  const { identity, readLabel, readChain, setChannelState, channel, request, consent, whoIsAsking } = v;
  return (
    <ApproveCommittee
      request={request}
      identity={identity}
      channel={channel}
      consent={consent}
      whoIsAsking={whoIsAsking}
      onDecline={() => {
        channel?.refuse('declined');
        setChannelState({ of: 'waiting' });
      }}
      readLabel={readLabel}
      {...(readChain === undefined ? {} : { readChain })}
    />
  );
}

export function recordsKeyView(v: AskedScreen<Extract<Ask, { kind: 'records-key' }>>): ReactNode {
  const { identity, readLabel, setChannelState, channel, request, consent, atOnce, readable, whoIsAsking } = v;
  /* The account a company is pinned to is kept in the saved keys, which this ask does not carry: none is handed in, so nothing is signed. */
  return (
    <ApproveRecordsKey
      request={request}
      identity={identity}
      channel={channel}
      consent={consent}
      whoIsAsking={whoIsAsking}
      onDecline={() => {
        channel?.refuse('declined');
        setChannelState({ of: 'waiting' });
      }}
      readLabel={readLabel}
      answerAtOnce={atOnce && readable}
    />
  );
}

export function creationView(v: AskedScreen<Extract<Ask, { kind: 'creation' }>>): ReactNode {
  const { say } = v;
  /* A page-built deploy is not signed here: this wallet builds a company whole itself (`actions/finish-company.ts`). */
  return (
    <StatusAlert tone="danger" title={say('ask.creation.retired-title')}>
      <p className="m-0" data-creation-retired>
        {say('ask.creation.retired')}
      </p>
    </StatusAlert>
  );
}

export function joinCodeView(v: AskedScreen<Extract<Ask, { kind: 'join-code' }>>): ReactNode {
  const { identity, readLabel, setChannelState, channel, request, consent, atOnce, whoIsAsking } = v;
  return (
    <ApproveJoinCode
      request={request}
      identity={identity}
      channel={channel}
      consent={consent}
      whoIsAsking={whoIsAsking}
      onDecline={() => {
        channel?.refuse('declined');
        setChannelState({ of: 'waiting' });
      }}
      receives={receivesAt(identity, NETWORK)}
      giving={v.giving}
      {...ownJoinKeysOf(identity, request)}
      fingerprintClass={FINGERPRINT_TEXT}
      readLabel={readLabel}
      answerAtOnce={atOnce}
    />
  );
}

export function addressesView(v: AskedScreen<Extract<Ask, { kind: 'addresses-and-balances' }>>): ReactNode {
  const {
    identity,
    now,
    setChannelState,
    channel,
    walletLocked,
    setWalletLocked,
    giving,
    request,
    consent,
    owned,
    atOnce,
    slotQuiet,
    readable,
    profile,
    secret,
    thisWallet,
    whoIsAsking,
    whichWallet
  } = v;
  const onDecline = (): void => {
    channel?.refuse('declined');
    setChannelState({ of: 'waiting' });
  };
  const asked = { request, identity, channel, consent, whoIsAsking, onDecline, onBusy: setWalletLocked, giving, now };
  if (!showsBalancesAlone(request))
    return (
      <ApproveAddressesAndBalances
        {...asked}
        owned={owned}
        whichWallet={whichWallet(
          'Which of your wallets',
          "The page sees this wallet's private address and balances, and nothing about your other wallets.",
          walletLocked
        )}
        answerAtOnce={atOnce && slotQuiet}
      />
    );
  /*
   * The answer holds no address, so it does not matter whether another site has this account. The picked account is
   * shown without asking again.
   */
  return (
    <PaysWhenPicked
      request={request}
      thisWallet={thisWallet}
      secret={secret}
      onDecline={onDecline}
      offered={profile === null ? null : chooseSlot(profile, request.requester.origin).account}
      render={(account) => (
        <ApproveAddressesAndBalances
          {...asked}
          owned={ownedAddressFor(identity, account, accountNamesOf(thisWallet), NETWORK)}
          whichWallet={null}
          answerAtOnce={atOnce && readable}
        />
      )}
    />
  );
}
