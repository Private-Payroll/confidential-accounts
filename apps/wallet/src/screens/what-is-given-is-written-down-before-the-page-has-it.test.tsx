// @vitest-environment jsdom
/** The page may close this window as its answer arrives, so what is given is written down first, and no disk holds an answer up. */
import { Buffer as PolyfillBuffer } from 'buffer/';
import { identityFromSecret, newSecret } from 'midnight-identity/keys/derivation';
import { GIVEN_NAME, REGISTRY } from 'midnight-identity/profile/attributes';
import type { ChannelWindow } from 'midnight-identity/profile/channel';
import { emptyProfile, releasesOf, selfAssert } from 'midnight-identity/profile/model';
import { WalletKinds } from 'midnight-identity/store';
import type { TestBrowser } from 'midnight-identity/store/browser-store.test-support';
import { accountAddressFrom, companyLabelFrom } from 'vaults-core/testing/branded-ids.js';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { unshieldedAddressFor } from '../chain/public-address.js';
import { messageFrom } from '../testing/a-message.js';
import { found } from '../testing/found.js';
import { aBrowserWith, detailsOf, keepDetails } from '../testing/open-wallet.js';
import { cleanup, fireEvent, render } from '../testing/render.js';
import { settled, watchedOpener } from '../testing/settled-channel.js';
import { Approve } from './approve.js';
import type { LabelReader } from './company-on-chain.js';

Reflect.set(globalThis, 'Buffer', PolyfillBuffer);

const NOW = 1_755_000_000_000;
const ORIGIN = 'https://payroll-a.example';
vi.stubEnv('VITE_APP_ORIGIN', ORIGIN);
const SECRET = newSecret();
const identity = identityFromSecret(SECRET);
const COMPANY = companyLabelFrom('co_1f2e3d4c5b6a79880a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f6071');
const ACCOUNT = accountAddressFrom('dbe119a304f8e7ea882353435c1d536cf2faf4298236a9aae77670e750af65c8');
const carries: LabelReader = async () => ({ of: 'carries', label: COMPANY });

const KINDS = {
  'sign-in': {},
  unlock: { company: COMPANY, account: ACCOUNT },
  keyring: { company: COMPANY, account: ACCOUNT, person: 'usr_a', signedInAs: unshieldedAddressFor(identity, 0) },
  /* An ask with no kind is one for details. */
  disclosure: { kind: undefined, wants: [{ attribute: GIVEN_NAME, required: false, reason: 'To greet you.' }] }
} as const;
type Asked = keyof typeof KINDS;
const EACH: Asked[] = ['sign-in', 'unlock', 'keyring', 'disclosure'];

let browser: TestBrowser;
beforeEach(async () => {
  browser = await aBrowserWith(SECRET);
  await keepDetails(SECRET, selfAssert(emptyProfile(NOW), REGISTRY, GIVEN_NAME, 'Sarah', 'legal', NOW));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** What happens in the order it happens: each save of the wallet's details once it is kept, and each answer. */
function inOrder(): string[] {
  const order: string[] = [];
  const store = walletStore();
  const of = store.of.bind(store);
  vi.spyOn(store, 'of').mockImplementation((id) => {
    const records = of(id);
    const change: typeof records.change = async (names, decide, worth) => {
      const answer = await records.change(names, decide, worth);
      if (names.some(({ kind }) => kind === WalletKinds.profile)) order.push('kept');
      return answer;
    };
    return { ...records, change };
  });
  return order;
}

/** The approval screen with `kind` asked of the open wallet, ready to be pressed. */
async function asked(kind: Asked, order: string[] = []) {
  const opener = watchedOpener();
  const post = opener.postMessage.bind(opener);
  opener.postMessage = (message, target) => {
    order.push('answered');
    post(message, target);
  };
  const handlers: ((event: MessageEvent) => void)[] = [];
  const view: ChannelWindow = {
    opener: opener as ChannelWindow['opener'],
    addEventListener: (_t, h) => {
      handlers.push(h);
    },
    removeEventListener: () => undefined
  };
  render(
    <Approve identity={identity} secret={SECRET} view={view} now={() => NOW} readLabel={carries} embedder={ORIGIN} />
  );
  // The ready ping is no answer.
  order.length = 0;
  const ask = {
    schema: 'midnight-identity/disclosure-request/v1',
    kind,
    requester: { name: 'Payroll A', rdns: 'example.payroll-a' },
    purpose: 'A test.',
    nonce: `n-${kind}`,
    expiresAt: NOW + 600_000,
    ...KINDS[kind]
  };
  for (const h of handlers) h(messageFrom(opener, ORIGIN, ask));
  await settled(20);
  const button = (which: string): HTMLButtonElement => found(document.querySelector<HTMLButtonElement>(which));
  return { opener, order, approve: () => button('[data-approve]'), decline: () => button('[data-decline]') };
}

const said = (): string => document.body.textContent ?? '';

/** How many lines the wallet keeps of what this page was given or shown. */
async function linesKept(): Promise<number> {
  const details = await detailsOf(SECRET);
  return details.grants.flatMap((g) => g.disclosures).length + releasesOf(details).length;
}

describe.each(EACH)('the answer to a page that asks for a %s', (kind) => {
  it('goes only once the wallet has written down that it does', async () => {
    const { opener, order, approve } = await asked(kind, inOrder());
    fireEvent.click(approve());
    await opener.posted(2);
    /* RED WHEN: the page is answered first, so a person who closes the window at once loses the line. */
    expect(order).toEqual(['kept', 'answered']);
    expect(await linesKept()).toBe(1);
  });

  it('goes though the disk is full, and the person is told that nothing was written down', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { opener, approve } = await asked(kind);
    browser.fill('for-good');
    fireEvent.click(approve());
    await opener.posted(2);
    await settled();
    /* RED WHEN: a full disk stops a person from answering, or a line that was not kept is not said to be missing. */
    expect(said()).toMatch(/could not (write down that it was|note that it answered)/u);
    expect(await linesKept()).toBe(0);
  });

  it('waits a few seconds at most for a disk that says nothing, and cannot be pressed twice or declined meanwhile', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { opener, approve, decline } = await asked(kind);
    const letGo = await browser.stopATab('midnight-wallet', ['records']);
    const from = Date.now();
    fireEvent.click(approve());
    await settled(5);
    /* RED WHEN: a second press, or a no, is taken while the line that says yes is being written. */
    expect(approve().matches(':disabled')).toBe(true);
    expect(decline().matches(':disabled')).toBe(true);
    expect(opener.sent).toHaveLength(1);
    await opener.posted(2);
    /* RED WHEN: a disk that never answers holds the person's answer for longer than a few seconds. */
    expect(Date.now() - from).toBeLessThan(4_500);
    await settled();
    expect(said()).toMatch(/could not (write down that it was|note that it answered)/u);
    letGo();
  });
});
