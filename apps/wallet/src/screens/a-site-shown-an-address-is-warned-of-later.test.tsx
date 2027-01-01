// @vitest-environment jsdom
/** A site shown a private address is in the history, so the next site given the same account is told of. */
import { Buffer as PolyfillBuffer } from 'buffer/';
import { identityFromSecret, newSecret } from 'midnight-identity/keys/derivation';
import { NETWORK } from 'midnight-identity/network';
import type { ChannelWindow } from 'midnight-identity/profile/channel';
import { emptyProfile } from 'midnight-identity/profile/model';
import type { TestBrowser } from 'midnight-identity/store/browser-store.test-support';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { ownedAddressFor } from '../accounts/owned-address.js';
import { type BalanceEngines, BalanceEnginesContext } from '../chain/balance-context.js';
import type { BalanceEngine } from '../chain/balance-state.js';
import { messageFrom } from '../testing/a-message.js';
import { found } from '../testing/found.js';
import { aBrowserWith, detailsOf, keepDetails } from '../testing/open-wallet.js';
import { cleanup, fireEvent, render } from '../testing/render.js';
import { settled, watchedOpener } from '../testing/settled-channel.js';
import { Approve } from './approve.js';
import { ProfileScreen } from './profile.js';

Reflect.set(globalThis, 'Buffer', PolyfillBuffer);

const NOW = Date.UTC(2026, 0, 5, 12);
const DAY = 86_400_000;
const SITE = 'https://payroll-a.example';
const NEXT = 'https://payroll-b.example';
const SECRET = newSecret();
const identity = identityFromSecret(SECRET);

const read: BalanceEngine = (_identity, _account, onState) => {
  onState({ name: 'synced', night: 5n, asOf: NOW + 1000 * DAY, others: {} });
  return () => undefined;
};
const engines: BalanceEngines = { shielded: read, unshielded: read, dust: read };

let browser: TestBrowser;
beforeEach(async () => {
  browser = await aBrowserWith(SECRET);
  await keepDetails(SECRET, emptyProfile(NOW));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

let asks = 0;
/** The approval screen with this kind asked by `origin`, ready to be pressed. */
async function asked(origin: string, kind: 'addresses-and-balances' | 'sign-in', at = NOW) {
  cleanup();
  const opener = watchedOpener();
  const handlers: ((event: MessageEvent) => void)[] = [];
  const view: ChannelWindow = {
    opener: opener as ChannelWindow['opener'],
    addEventListener: (_t, h) => {
      handlers.push(h);
    },
    removeEventListener: () => undefined
  };
  const now = () => at;
  vi.stubEnv('VITE_APP_ORIGIN', origin);
  render(
    <BalanceEnginesContext.Provider value={engines}>
      <Approve identity={identity} secret={SECRET} view={view} now={now} embedder={origin} />
    </BalanceEnginesContext.Provider>
  );
  const ask = {
    schema: 'midnight-identity/disclosure-request/v1',
    kind,
    requester: { name: 'Payroll', rdns: 'example.payroll' },
    purpose: 'A test.',
    nonce: `ask-${(asks += 1)}`,
    expiresAt: at + 600_000
  };
  for (const h of handlers) h(messageFrom(opener, origin, ask));
  await settled(20);
  const approve = (): HTMLButtonElement => found(document.querySelector<HTMLButtonElement>('[data-approve]'));
  const account = (): HTMLSelectElement => found(document.querySelector<HTMLSelectElement>('#approve-subwallet'));
  return { opener, approve, account };
}

/** Shows `origin` the address of the account offered, and answers which account that was. */
async function shown(origin: string, at = NOW): Promise<number> {
  const { opener, approve, account } = await asked(origin, 'addresses-and-balances', at);
  const offered = Number(account().value);
  fireEvent.click(approve());
  await opener.posted(2);
  await settled();
  return offered;
}

it('has its line before it has the address, and one line however often it asks', async () => {
  const { opener, approve, account } = await asked(SITE, 'addresses-and-balances');
  const offered = Number(account().value);
  const letGo = await browser.stopATab('midnight-wallet', ['records']);
  fireEvent.click(approve());
  await settled(5);
  /* RED WHEN: the page has the address before the wallet has written down that it does, or a second press is taken. */
  expect(opener.sent).toHaveLength(1);
  expect(approve().matches(':disabled')).toBe(true);
  letGo();
  await opener.posted(2);
  await settled();
  expect(document.querySelector('[data-shown-heading]')).not.toBeNull();
  /* RED WHEN: a site that asks at every visit is offered another account, or fills the history. */
  expect(await shown(SITE, NOW + DAY)).toBe(offered);
  const { grants } = await detailsOf(SECRET);
  const { bech32 } = ownedAddressFor(identity, offered, {}, NETWORK).address;
  expect(grants.map((g) => [g.recipient.origin, g.subwallet, g.shown])).toEqual([
    [SITE, offered, [{ address: bech32, first: NOW, last: NOW + DAY }]]
  ]);
});

it('is named to the person when another site is given the same account, which is no longer the one offered', async () => {
  const given = await shown(SITE);
  const { account } = await asked(NEXT, 'sign-in');
  /* RED WHEN: a site shown an address leaves nothing behind, so the next site is offered the same one with no word. */
  expect(Number(account().value)).not.toBe(given);
  expect(document.querySelector('[data-wallet-shared]')).toBeNull();
  fireEvent.change(account(), { target: { value: String(given) } });
  expect(document.querySelector('[data-wallet-shared]')?.textContent).toContain(SITE);
});

it('is in the history the person reads, with the address and its days', async () => {
  const given = await shown(SITE);
  await shown(SITE, NOW + 3 * DAY);
  cleanup();
  render(<ProfileScreen secret={SECRET} />);
  await settled(20);
  const line = document.querySelector('[data-address-shown]')?.textContent ?? '';
  /* RED WHEN: the person cannot find which site was shown which address, or is told that nothing was sent to it. */
  expect(line).toContain(ownedAddressFor(identity, given, {}, NETWORK).address.bech32);
  expect(line).toMatch(/January 5, 2026.*January 8, 2026/u);
  expect(document.body.textContent).not.toContain('nothing has been sent yet');
});

it('has its answer though the disk is full, and the person is told that nothing was written down', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  browser.fill('for-good');
  await shown(SITE);
  /* RED WHEN: a full disk stops the answer, or a warning that will not come is not said to be missing. */
  expect(document.querySelector('[data-shown-heading]')).not.toBeNull();
  expect(document.querySelector('[data-not-written-down]')).not.toBeNull();
  expect((await detailsOf(SECRET)).grants).toEqual([]);
});
