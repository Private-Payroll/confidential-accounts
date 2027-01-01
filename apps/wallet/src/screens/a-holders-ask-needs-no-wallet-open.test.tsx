// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { render, waitFor } from '../testing/render.js';
import { aFreshBrowser } from '../testing/wallets-here.js';

/* A holders answer is public chain facts this wallet reads itself, so a locked wallet, a browser with no wallet in it
 * and a wallet in a frame nobody sees all answer it the same, without a press. */
vi.mock('midnight-identity/browser', () => ({
  ensureBuffer: (): void => undefined,
  passkeysAvailable: (): boolean => true,
  createPasskey: vi.fn(),
  usePasskey: vi.fn()
}));

import { Buffer as PolyfillBuffer } from 'buffer/';

(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

import type { ChannelWindow } from 'midnight-identity/profile/channel';
import { HOLDERS_ANSWER_SCHEMA } from 'midnight-identity/profile/records-key';
import { accountAddressFrom, companyLabelFrom } from 'vaults-core/testing/branded-ids.js';

import type { Phase } from '../session.js';
import { SessionProvider } from '../session.js';
import type { HoldersReader } from './answer-holders.js';
import { ApproveEntry } from './approve-entry.js';

const NOW = 1_755_000_000_000;
const ASKER = 'https://payroll.example';
vi.stubEnv('VITE_APP_ORIGIN', ASKER);
const CO = companyLabelFrom('co_1f2e3d4c5b6a79880a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f6071');
const ACCOUNT = accountAddressFrom('dbe119a304f8e7ea882353435c1d536cf2faf4298236a9aae77670e750af65c8');
const HOLDERS = {
  committee: [{ tag: 'schnorr', value: '11'.repeat(32) }],
  threshold: 1,
  seats: ['5a'.repeat(32)],
  approvals: 1,
  vaultThresholds: [],
  policyBar: null,
  seatBar: 1,
  adoptedVaults: [],
  founding: '5a'.repeat(32),
  foundingCommittee: [{ tag: 'schnorr', value: '11'.repeat(32) }]
};
const reader: HoldersReader = async () => ({ of: 'read', holders: HOLDERS, foundingSealed: false });
const holdersAsk = {
  schema: 'midnight-identity/disclosure-request/v1',
  kind: 'holders',
  requester: { name: 'Payroll', rdns: 'example.payroll' },
  purpose: 'Who holds the company.',
  nonce: 'h1',
  expiresAt: NOW + 60_000,
  company: CO,
  account: ACCOUNT
};

/** A window the wallet listens on, with the page that asked as its opener or its parent, and what that page received. */
/** Whether a message the page received is a holders answer. */
const isHoldersAnswer = (m: unknown): boolean =>
  typeof m === 'object' && m !== null && 'schema' in m && m.schema === HOLDERS_ANSWER_SCHEMA;

const asked = (framed: boolean) => {
  const handlers: ((event: MessageEvent) => void)[] = [];
  const received: unknown[] = [];
  const page = {
    postMessage: (message: unknown) => {
      received.push(message);
    }
  };
  const view: ChannelWindow = {
    opener: framed ? null : page,
    ...(framed ? { parent: page, location: { ancestorOrigins: [ASKER] } } : {}),
    get self() {
      return view;
    },
    addEventListener: (_t: string, h: (e: MessageEvent) => void) => {
      handlers.push(h);
    },
    removeEventListener: () => undefined
  };
  const send = () => {
    const event = new MessageEvent('message', { origin: ASKER, data: holdersAsk });
    /* The page that sent it, as the browser names it; jsdom takes no plain object as a source. */
    Object.defineProperty(event, 'source', { value: page });
    for (const h of handlers) h(event);
  };
  return { view, received, send };
};

const shown = (phase: Phase, framed: boolean) => {
  const a = asked(framed);
  const r = render(
    <SessionProvider>
      <ApproveEntry
        phase={phase}
        entry={<p data-entry-screen>Unlock your wallet</p>}
        view={a.view}
        now={() => NOW}
        embedder={ASKER}
        readHolders={reader}
      />
    </SessionProvider>
  );
  a.send();
  return { ...a, r };
};

describe('A HOLDERS ASK NEEDS NO WALLET OPEN', () => {
  beforeEach(async () => {
    await aFreshBrowser();
  });

  it('A LOCKED WALLET ANSWERS IT WITHOUT ASKING TO BE UNLOCKED, AND OFFERS NOTHING TO PRESS', async () => {
    const { received, r } = shown({ name: 'locked' }, false);
    /* RED WHEN: a locked wallet shows its unlock screen for a holders ask instead of answering it. */
    await waitFor(() => expect(received.some(isHoldersAnswer)).toBe(true));
    expect(r.container.querySelector('[data-entry-screen]')).toBeNull();
    expect(r.container.querySelector('button')).toBeNull();
  });

  it('A BROWSER WITH NO WALLET, IN A FRAME, ANSWERS IT THE SAME', async () => {
    const { received, r } = shown({ name: 'welcome' }, true);
    /* RED WHEN: a framed wallet answers a holders ask only once it is on screen, unlocked, or after a dwell. */
    await waitFor(() => expect(received.some(isHoldersAnswer)).toBe(true));
    expect(r.container.querySelector('button')).toBeNull();
    expect(r.container.textContent).not.toMatch(/You have no wallet yet/);
  });

  it.each<Phase>([{ name: 'opening' }, { name: 'closed', code: 'held-up' }])(
    'A BROWSER WHOSE WALLETS ARE NOT READ ANSWERS IT WITHOUT WAITING: $name',
    async (phase) => {
      const { received, r } = shown(phase, false);
      /* RED WHEN: an ask that needs no wallet waits for the wallets to be read, or for ones that cannot be. */
      await waitFor(() => expect(received.some(isHoldersAnswer)).toBe(true));
      expect(r.container.querySelector('[data-entry-screen]')).toBeNull();
    }
  );
});
