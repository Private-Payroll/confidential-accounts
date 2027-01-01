// @vitest-environment jsdom
/** A page that asks only what a person holds is shown the account the person picked, and the window says which it is. */
import { Buffer as PolyfillBuffer } from 'buffer/';
import { identityFromSecret, newSecret } from 'midnight-identity/keys/derivation';
import { NETWORK } from 'midnight-identity/network';
import { readBalancesAnswer } from 'midnight-identity/profile/addresses-and-balances';
import type { ChannelWindow } from 'midnight-identity/profile/channel';
import { emptyProfile, recordAddressShown } from 'midnight-identity/profile/model';
import { parseAsk } from 'midnight-identity/profile/request';
import { walletIdOf } from 'midnight-identity/store';
import { beforeEach, expect, it, vi } from 'vitest';

import { ownedAddressFor } from '../accounts/owned-address.js';
import { displayNameOf, MAIN_ACCOUNT } from '../accounts/subwallets.js';
import { BalanceEnginesContext } from '../chain/balance-context.js';
import type { BalanceEngine } from '../chain/balance-state.js';
import { approveBeforeThePasskey } from '../framing.js';
import { SessionProvider } from '../session.js';
import { messageFrom } from '../testing/a-message.js';
import { aBrowserWith, keepDetails } from '../testing/open-wallet.js';
import { recordingChannel } from '../testing/recording-channel.js';
import { act, cleanup, fireEvent, render, waitFor } from '../testing/render.js';
import { watchedOpener } from '../testing/settled-channel.js';
import { Approve } from './approve.js';
import { ApproveWindow } from './approve-window.js';
import { firstPickOf } from './approve-window-wallets.js';
import { forgetPayingPick, keepPayingPick } from './paying-pick.js';

Object.assign(globalThis, { Buffer: PolyfillBuffer });

const PAYROLL = 'https://app.pay.example';
const CONVERTER = 'https://convert.pay.example';
vi.stubEnv('VITE_APP_ORIGIN', PAYROLL);
vi.stubEnv('VITE_CONVERTER_ORIGIN', CONVERTER);
const NOW = 1_755_000_000_000;
const TOKEN = 'ab'.repeat(32);
const SECRET = newSecret();
const identity = identityFromSecret(SECRET);
const WALLET = walletIdOf(SECRET);

const wire = (nonce: string) => ({
  schema: 'midnight-identity/disclosure-request/v1',
  kind: 'addresses-and-balances',
  requester: { name: 'Token Converter', rdns: 'example.pay.convert' },
  purpose: 'To list your tokens.',
  nonce,
  expiresAt: NOW + 600_000,
  withoutAddress: true
});
const asked = (nonce: string) => parseAsk(wire(nonce), CONVERTER, NOW);

/** Each account holds one more of the token than the one before it, so an amount says whose it is. */
const holds: BalanceEngine = (_identity, account, tell) => {
  tell({ name: 'synced', night: 0n, asOf: NOW, others: { [TOKEN]: BigInt(account + 1) } });
  return () => undefined;
};

/** Hands the ask to a wallet that is open, and gives what the page is sent. */
async function opened(nonce: string) {
  const opener = watchedOpener();
  const handlers: ((event: MessageEvent) => void)[] = [];
  const view: ChannelWindow = {
    opener,
    addEventListener: (_type, handler) => void handlers.push(handler),
    removeEventListener: () => undefined
  };
  render(
    <SessionProvider>
      <BalanceEnginesContext.Provider value={{ shielded: holds, unshielded: holds, dust: holds }}>
        <Approve identity={identity} secret={SECRET} view={view} now={() => NOW} embedder={CONVERTER} />
      </BalanceEnginesContext.Provider>
    </SessionProvider>
  );
  await act(async () => {
    for (const handler of handlers) handler(messageFrom(opener, CONVERTER, wire(nonce)));
  });
  /** The account whose balances went, or null while none did. */
  return (): number | null => {
    for (const { message } of opener.sent) {
      const read = readBalancesAnswer(message, { atOrigin: CONVERTER, expectingNonce: nonce });
      const held = read.ok && read.shown.balances.find((b) => b.token === TOKEN && b.visibility === 'private');
      if (held) return Number(held.amount) - 1;
    }
    return null;
  };
}

/** The same with an Approve before the passkey, on the account that the window started from or on another. */
async function approvedBefore(nonce: string, account = firstPickOf(asked(nonce))) {
  const request = asked(nonce);
  approveBeforeThePasskey(request);
  keepPayingPick(request, { walletId: WALLET, account });
  const went = await opened(nonce);
  await waitFor(() => expect(went()).not.toBeNull());
  return went();
}

const said = () => document.body.textContent;

beforeEach(async () => {
  cleanup();
  forgetPayingPick();
  await aBrowserWith(SECRET);
  await keepDetails(SECRET, emptyProfile(NOW));
});

it('starts on the main account, approved before the passkey, and says which account went', async () => {
  /* RED WHEN: the balances of the account this wallet would offer the site go, which nobody picked and no window names. */
  expect(await approvedBefore('n1')).toBe(MAIN_ACCOUNT);
  await waitFor(() => expect(document.querySelector('[data-shown-heading]')).not.toBeNull());
  expect(said()).toContain(displayNameOf(MAIN_ACCOUNT, {}));
});

it('shows the same account again after another site was given an account in between', async () => {
  expect(await approvedBefore('n1')).toBe(MAIN_ACCOUNT);
  const toPayroll = { origin: PAYROLL, name: 'Payroll', rdns: 'example.pay' };
  const { address } = ownedAddressFor(identity, 1, {}, NETWORK);
  await keepDetails(SECRET, recordAddressShown(emptyProfile(NOW), toPayroll, 1, address.bech32, NOW));
  cleanup();
  /* RED WHEN: which account a page is shown depends on what other sites were given. */
  expect(await approvedBefore('n2')).toBe(MAIN_ACCOUNT);
});

it('shows the account that was picked, and no other', async () => {
  expect(await approvedBefore('n1', 2)).toBe(2);
  await waitFor(() => expect(document.querySelector('[data-shown-heading]')).not.toBeNull());
  expect(said()).toContain(displayNameOf(2, {}));
});

it('asks which account in a wallet that is already open, and sends nothing until it is picked and shown', async () => {
  const went = await opened('n1');
  await waitFor(() => expect(document.querySelector('[data-accounts-in-open-wallet]')).not.toBeNull());
  /* RED WHEN: the choice is described as one of who pays, though nothing is paid. */
  expect(said()).not.toMatch(/\bpays?\b/iu);
  const main = document.querySelector(`[data-pays-from-open="${MAIN_ACCOUNT}"]`);
  expect(main instanceof HTMLInputElement && main.checked).toBe(true);
  fireEvent.click(document.querySelector('[data-pays-from-open="1"]')!);
  fireEvent.click(document.querySelector('[data-pay-from-open]')!);
  const show = await waitFor(() => {
    const button = document.querySelector<HTMLButtonElement>('[data-show-addresses]');
    expect(button?.disabled).toBe(false);
    return button!;
  });
  expect(said()).toContain(displayNameOf(1, {}));
  expect(went()).toBeNull();
  fireEvent.click(show);
  await waitFor(() => expect(went()).toBe(1));
});

it('has the account picked in the window before the passkey, in words that speak of no payment', () => {
  const request = asked('n1');
  render(
    <SessionProvider>
      <ApproveWindow request={request} channel={recordingChannel([])} framing={{ of: 'top' }} looking={false} />
    </SessionProvider>
  );
  const picks = [...document.querySelectorAll<HTMLInputElement>('[data-pays-from]')];
  /* RED WHEN: the window names no account, or offers one that depends on what other sites were given. */
  expect(picks.length).toBeGreaterThan(1);
  expect(picks.filter(({ checked }) => checked)).toEqual([picks[0]]);
  expect(document.querySelector('[data-accounts-to-choose]')?.textContent).toContain(displayNameOf(MAIN_ACCOUNT, {}));
  expect(document.querySelector('[data-pays-from-offered]')).toBeNull();
  expect(said()).not.toMatch(/\bpays\b|coins/iu);
});
