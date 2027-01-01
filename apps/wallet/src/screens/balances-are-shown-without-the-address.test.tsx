// @vitest-environment jsdom
/** A page that asks only what a person holds is shown the balances, and the window says that no address goes with them. */
import { Buffer as PolyfillBuffer } from 'buffer/';
import { identityFromSecret, newSecret } from 'midnight-identity/keys/derivation';
import { NETWORK } from 'midnight-identity/network';
import { readBalancesAnswer } from 'midnight-identity/profile/addresses-and-balances';
import { parseAsk } from 'midnight-identity/profile/request';
import { beforeEach, expect, it, vi } from 'vitest';

import { ownedAddressFor } from '../accounts/owned-address.js';
import { BalanceEnginesContext } from '../chain/balance-context.js';
import type { BalanceEngine } from '../chain/balance-state.js';
import { SessionProvider } from '../session.js';
import { aBrowserWith } from '../testing/open-wallet.js';
import { recordingChannel } from '../testing/recording-channel.js';
import { cleanup, fireEvent, render, waitFor } from '../testing/render.js';
import { ApproveAddressesAndBalances } from './approve-addresses-and-balances.js';
import { ApproveWindow } from './approve-window.js';
import type { Giving } from './approve-written-first.js';

Object.assign(globalThis, { Buffer: PolyfillBuffer });

const ORIGIN = 'https://convert.pay.example';
const NOW = 1_755_000_000_000;
const OTHER = 'ab'.repeat(32);
const SECRET = newSecret();
const identity = identityFromSecret(SECRET);
const owned = ownedAddressFor(identity, 0, {}, NETWORK);

const ask = parseAsk(
  {
    schema: 'midnight-identity/disclosure-request/v1',
    kind: 'addresses-and-balances',
    requester: { name: 'Token Converter', rdns: 'example.pay.convert' },
    purpose: 'To list your tokens.',
    nonce: 'ab1',
    expiresAt: NOW + 600_000,
    withoutAddress: true
  },
  ORIGIN,
  NOW
);
if (ask.kind !== 'addresses-and-balances') throw new Error('that asks for no balances');
const request = ask;

const holds =
  (night: bigint, other: bigint): BalanceEngine =>
  (_identity, _account, tell) => {
    tell({ name: 'synced', night, asOf: NOW, others: { [OTHER]: other } });
    return () => undefined;
  };

beforeEach(async () => {
  cleanup();
  await aBrowserWith(SECRET);
});

it('lists what is held, sends exactly that, and names no address anywhere', async () => {
  const answers: unknown[] = [];
  const keepProfile = vi.fn<Giving['keepProfile']>();
  const giving: Giving = {
    keepProfile,
    setProblem: vi.fn(),
    setSentAt: vi.fn(),
    setChannelState: vi.fn(),
    answerOnce: (answer) => void answer()
  };
  render(
    <BalanceEnginesContext.Provider value={{ shielded: holds(0n, 7n), unshielded: holds(5n, 9n), dust: holds(0n, 0n) }}>
      <ApproveAddressesAndBalances
        request={request}
        identity={identity}
        owned={owned}
        channel={recordingChannel(answers)}
        consent={{ ok: true }}
        whoIsAsking={null}
        whichWallet={null}
        onDecline={vi.fn()}
        giving={giving}
        now={() => NOW}
      />
    </BalanceEnginesContext.Provider>
  );
  expect(document.querySelector('[data-headline]')?.textContent).toBe(`Show ${ORIGIN} what you hold`);
  expect(document.querySelector('[data-nothing-signed]')?.textContent).toMatch(
    /^The page sees your public and private balances.*Nothing is signed or paid\.$/u
  );
  const show = document.querySelector<HTMLButtonElement>('[data-show-addresses]');
  await waitFor(() => expect(show?.disabled).toBe(false));
  /* RED WHEN: the window lists an address that the page is not given, or gives one that it does not list. */
  expect(document.querySelector('[data-side-address]')).toBeNull();
  if (show !== null) fireEvent.click(show);
  await waitFor(() => expect(answers).toHaveLength(1));
  const [answer] = answers;
  const read = readBalancesAnswer(answer, { atOrigin: ORIGIN, expectingNonce: 'ab1' });
  expect(read.ok && read.shown.balances).toHaveLength(4);
  expect(JSON.stringify(answer)).not.toContain('mn_');
  await waitFor(() =>
    expect(document.querySelector('[data-shown-heading]')?.textContent).toBe(`You showed ${ORIGIN} what you hold`)
  );
  /* RED WHEN: the wallet writes down, or warns that it could not, that this page has an address it was never given. */
  expect(keepProfile).not.toHaveBeenCalled();
  expect(document.querySelector('[data-not-written-down]')).toBeNull();
  expect(document.body.textContent).not.toMatch(/mn_|private address/u);
});

it('says so before the passkey too, in words that are true of a page that was never given an address', () => {
  render(
    <SessionProvider>
      <ApproveWindow request={request} channel={recordingChannel([])} framing={{ of: 'top' }} looking={false} />
    </SessionProvider>
  );
  expect(document.querySelector('[data-headline]')?.textContent).toBe(`Show ${ORIGIN} what you hold`);
  const lede = document.querySelector('[data-what-it-does]')?.textContent;
  expect(lede).toMatch(
    /It is not given your addresses, but it could use an exact public amount to find your public address/u
  );
  /* RED WHEN: the page is said to have the public address already, as payroll's page does. */
  expect(lede).not.toMatch(/already has/u);
});
