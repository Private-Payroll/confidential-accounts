/** The page drawn whole over a stand-in for its wallets, its payments and its token list. */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { VERIFIED_SAYS } from 'vaults-core/core/converter-tokens.js';
import { KitProvider, languagesFrom } from 'vaults-ui';
import { expect, vi } from 'vitest';

import { App, type AppProps } from '../app.js';
import type { Conversions, ConversionState } from '../conversion.js';
import english from '../locales/en.json';
import type { Tokens } from '../screens/tokens-view.js';
import { pasted, rowsOf, type TokenNamed } from '../tokens.js';
import type { LacePresence } from '../wallets/lace-here.js';
import type { Connected, Conversion, Holdings, PageWallet, WalletName } from '../wallets/wallet.js';

export const ENGLISH: Record<string, string> = english;
export const TUSD = `7c1e${'0'.repeat(56)}90ab`;
export const ZED = `e03b${'0'.repeat(56)}51c4`;
export const UNKNOWN = `b19f${'0'.repeat(56)}3d60`;
const LANGUAGES = languagesFrom({ './locales/en.json': english });

const LISTED = [
  {
    token: TUSD,
    name: 'Test Dollar',
    symbol: 'tUSD',
    decimals: 6,
    verified: { issuer: 'us', how: 'minted', on: '2026-12-31' }
  },
  { token: ZED, name: 'Zed', symbol: 'ZED', decimals: 6 }
];

const named = (token: string): TokenNamed | null => {
  const found = LISTED.find((one) => one.token === token);
  if (found === undefined) return null;
  const { name, symbol, decimals, verified } = found;
  return { name, symbol, decimals, verified: verified !== undefined };
};

export const units = (whole: number): bigint => BigInt(whole) * 1_000_000n;

export const holdings = (more: Partial<Holdings> = {}): Holdings => ({
  public: {
    of: 'read',
    tokens: [
      { id: TUSD, amount: units(1250) },
      { id: ZED, amount: units(40) }
    ]
  },
  private: { of: 'read', tokens: [] },
  dust: 'not-told',
  ...more
});

export const connected = (more: Partial<Holdings> = {}): Connected => ({ of: 'connected', holdings: holdings(more) });

export function walletStandIn(name: WalletName, answer: Connected = connected()) {
  return {
    name,
    connect: vi.fn(async () => answer),
    holdings: vi.fn(async () => answer),
    convert: vi.fn<PageWallet['convert']>(),
    again: null,
    look: vi.fn<PageWallet['look']>(),
    clear: vi.fn<PageWallet['clear']>()
  } satisfies PageWallet;
}

export function conversionsStandIn(start: Partial<ConversionState> = {}) {
  let state: ConversionState = {
    now: { of: 'idle' },
    unfinished: { of: 'read', conversions: [], notRead: [] },
    converted: [],
    ...start
  };
  const watching = new Set<() => void>();
  const set = (more: Partial<ConversionState>) => {
    state = { ...state, ...more };
    for (const changed of watching) changed();
  };
  return {
    set,
    state: () => state,
    watch: (changed: () => void) => {
      watching.add(changed);
      return () => void watching.delete(changed);
    },
    read: vi.fn<Conversions['read']>(async () => undefined),
    start: vi.fn<Conversions['start']>(async () => undefined),
    next: vi.fn<Conversions['next']>(async () => undefined),
    stopWaiting: vi.fn<Conversions['stopWaiting']>(),
    done: vi.fn<Conversions['done']>(() => set({ now: { of: 'idle' } }))
  } satisfies Conversions & { set: typeof set };
}

export const kept = (more: Partial<Conversion> = {}): Conversion => ({
  id: 'ab'.repeat(32),
  wallet: 'ours',
  way: 'in',
  token: TUSD,
  amount: units(300),
  startedAt: new Date().setHours(14, 5, 0, 0),
  ...more
});

export interface Drawn {
  readonly state?: Partial<ConversionState>;
  readonly answer?: Connected;
  readonly lace?: LacePresence;
  readonly laceAnswer?: Connected;
  readonly search?: AppProps['asked'];
  readonly network?: AppProps['network'];
  readonly tokens?: AppProps['tokens'];
}

const TOKENS: Tokens = {
  verifiedSays: VERIFIED_SAYS,
  listed: named,
  rows: (held, way, also) => rowsOf(held, way, also, LISTED),
  pasted: (text, held, way) => pasted(text, held, way, LISTED)
};
/* Answers at once, so a test meets the page as it stands a moment after it opens. */
const loadTokens = (): PromiseLike<Tokens> => ({
  then: (done, failed) => {
    void done?.(TOKENS);
    return Promise.resolve(TOKENS).then(done, failed);
  }
});

export function draw(given: Drawn = {}) {
  const conversions = conversionsStandIn(given.state);
  const ours = walletStandIn('ours', given.answer);
  const lace = walletStandIn('lace', given.laceAnswer ?? given.answer);
  const view = render(
    createElement(
      KitProvider,
      { languages: LANGUAGES },
      createElement(App, {
        conversions,
        wallets: { ours, lace: { presence: () => given.lace ?? 'not-offered', load: async () => lace } },
        tokens: given.tokens ?? loadTokens,
        asked: given.search ?? { token: null, way: 'in' },
        network: given.network ?? { test: true, label: 'Midnight Preprod', listPath: '/tokens/preprod.json' },
        walletOrigin: 'https://wallet.example',
        sourceUrl: 'https://example.com/source'
      })
    )
  );
  return { view, conversions, ours, lace };
}

export const press = (name: string): void => void fireEvent.click(screen.getByRole('button', { name }));

/** The page with our wallet chosen and read. */
export async function withOurWallet(given: Drawn = {}) {
  const drawn = draw(given);
  press('Choose a token');
  press('Open Private Vaults');
  await screen.findByRole('button', { name: 'Private Vaults' });
  return drawn;
}

export const amountBox = (): HTMLElement => screen.getByRole('textbox', { name: 'Amount' });

export const type = (text: string): void => void fireEvent.change(amountBox(), { target: { value: text } });

/** Chooses Lace, once its code is loaded. */
export async function connectLace(): Promise<void> {
  press('Choose a token');
  await waitFor(() =>
    expect((screen.getByRole('button', { name: 'Connect Lace' }) as HTMLButtonElement).disabled).toBe(false)
  );
  press('Connect Lace');
}

/** Picks a token in the chooser of tokens. */
export function pick(name: RegExp): void {
  press('Choose a token');
  fireEvent.click(screen.getByRole('button', { name }));
}
