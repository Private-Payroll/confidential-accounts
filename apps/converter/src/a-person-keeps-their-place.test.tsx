// @vitest-environment jsdom
import { act, cleanup, fireEvent, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useWallet } from './screens/use-wallet.js';
import { useWallets } from './screens/use-wallets.js';
import {
  amountBox,
  connected,
  connectLace,
  draw,
  type Drawn,
  kept,
  press,
  TUSD,
  type,
  units,
  UNKNOWN,
  walletStandIn,
  withOurWallet
} from './testing/stand-ins.js';
import type { Connected } from './wallets/wallet.js';
import type { Conversion, ConversionEnd, PageWallet } from './wallets/wallet.js';

/** Where a person is left after each press and each ending: what they typed, the wallet they chose, and the focus. */

afterEach(cleanup);

const end = (state: ConversionEnd['state'], more: Partial<ConversionEnd> = {}): ConversionEnd => ({
  state,
  why: null,
  landed: null,
  says: null,
  next: [],
  ...more
});

const ended = (
  state: ConversionEnd['state'],
  more: Partial<ConversionEnd> = {},
  what: Conversion = kept(),
  given: Drawn = {}
) => draw({ ...given, state: { now: { of: 'ended', what, end: end(state, more) } } });

const heading = (name: string): HTMLElement => screen.getByRole('heading', { name });

describe('after an ending', () => {
  /* RED WHEN: "Try again" empties what was typed, or starts a payment by itself. */
  it('"Try again" keeps the token and the amount, and starts nothing', async () => {
    const { conversions } = ended('not-sent', { why: 'not-made', next: ['new'] });
    press('Try again');
    expect(amountBox()).toHaveProperty('value', '300');
    expect(conversions.start).not.toHaveBeenCalled();
  });

  /* RED WHEN: the one press that gives the payment up leaves it in the form. */
  it('"Cancel this" empties the form', () => {
    ended('not-sent', { why: 'not-made', next: ['new'] });
    press('Cancel this');
    expect(amountBox()).toHaveProperty('value', '');
  });

  /* RED WHEN: "Read my balance again" reads no wallet, as after a reload. */
  it('"Read my balance again" leaves the ending and asks the wallet the payment names', async () => {
    const { ours } = ended('no-record', { next: ['clear', 'look'] });
    press('Read my balance again');
    expect(ours.connect).toHaveBeenCalled();
    expect(screen.queryByRole('heading', { name: 'Your wallet has no record of this' })).toBeNull();
    await screen.findByRole('button', { name: /^Private Vaults/u });
  });

  /* RED WHEN: the pressed control goes and the focus is left on nothing. */
  it('puts the focus on the heading that says how it ended', () => {
    ended('never-landed', { next: ['new'] });
    expect(document.activeElement).toBe(heading('It did not arrive, and now it cannot'));
  });

  /* RED WHEN: a payment this page cannot tell of is said not to have started. */
  it('of a look that found another payment, says that nobody knows of this one', () => {
    ended('another-open', { why: 'another-open', next: ['look', 'clear'] });
    heading('Your wallet has no record of this');
    screen.getByText(/If you started it in the last hour, wait before you clear it\./u);
    expect(screen.queryByText(/was not started|Nothing was sent just now\. Check the earlier/u)).toBeNull();
  });

  /* RED WHEN: a first ask that was held back says nothing of what to do. */
  it('of a first ask held back by an earlier payment, says to wait and try again', () => {
    ended('another-open', { why: 'another-open', next: ['new'] });
    screen.getByText(/Wait a little, then try again; your wallet checks it first\./u);
  });

  /* RED WHEN: a token with no name is called "units" as though that were its name. */
  it('of a token with no name, says tokens', () => {
    ended('never-landed', { next: ['new'] }, kept({ token: UNKNOWN, amount: 7n }));
    screen.getByText('Your tokens have not moved. A new payment is safe.');
  });

  /* RED WHEN: a balance of another account than the one that paid is promised to the person. */
  it('with our wallet, names the account that paid; with Lace, the private balance', () => {
    ended('landed', { next: ['new'] });
    screen.getByText(/the private balance of the account you picked in your wallet/u);
    cleanup();
    ended('landed', { next: ['new'] }, kept({ wallet: 'lace' }));
    screen.getByText(/^It is in your private balance\./u);
  });

  /* RED WHEN: the transaction must be copied out by hand. */
  it('lets the transaction be copied', () => {
    ended('landed', { landed: '4fd2a817', next: ['new'] });
    screen.getByRole('button', { name: 'Copy' });
  });
});

describe('while a payment runs', () => {
  /* RED WHEN: the page gives no idea how long our wallet takes, and reads as stuck. */
  it('with our wallet says about how long it takes, for each way', () => {
    draw({ state: { now: { of: 'running', what: kept({ way: 'back' }), step: 'proving' } } });
    screen.getByText('Your wallet is open. This takes about two and a half minutes. Keep this page open.');
  });

  /* RED WHEN: only a hidden icon says which step of Lace's is finished. */
  it('says in words which steps are done and which have not started', () => {
    draw({ state: { now: { of: 'running', what: kept({ wallet: 'lace' }), step: 'asking' } } });
    screen.getByText('Done');
    screen.getByText('Not started');
  });
});

describe('the form', () => {
  /* RED WHEN: something may be started before what is unfinished has been read. */
  it('is closed while the record of payments is being read', () => {
    draw({ state: { unfinished: { of: 'reading' } } });
    expect(amountBox()).toHaveProperty('disabled', true);
  });

  /* RED WHEN: a no said of one token stays beside another. */
  it('drops the note of a no once another token is chosen', async () => {
    const answer = connected();
    const { conversions } = await withOurWallet({ answer, search: { token: TUSD, way: 'in' } });
    type('300');
    act(() => conversions.set({ now: { of: 'ended', what: kept(), end: end('not-sent', { why: 'declined' }) } }));
    screen.getByText('You said no, so nothing was sent');
    press('tUSD, choose another token');
    fireEvent.click(screen.getByRole('button', { name: /ZED, Zed/u }));
    expect(screen.queryByText('You said no, so nothing was sent')).toBeNull();
  });
});

describe('the one Lace of the page', () => {
  /* RED WHEN: the Lace that was connected is replaced by one that never was. */
  it('is loaded once, however often it is wanted', async () => {
    const load = vi.fn(async (): Promise<PageWallet> => walletStandIn('lace'));
    const wallets = { ours: walletStandIn('ours'), lace: { presence: () => 'here' as const, load } };
    const hook = renderHook(({ wanted }) => useWallets(wallets, wanted), { initialProps: { wanted: true } });
    await act(async () => undefined);
    const first = hook.result.current.named('lace');
    hook.rerender({ wanted: false });
    hook.rerender({ wanted: true });
    await act(async () => undefined);
    expect(hook.result.current.named('lace')).toBe(first);
    expect(load).toHaveBeenCalledTimes(1);
  });
});

describe('a wallet and an amount', () => {
  /* RED WHEN: connecting Lace loses what was typed. */
  it('keeps what was typed when Lace is chosen', async () => {
    draw({ lace: 'here', laceAnswer: connected({ public: { of: 'read', tokens: [{ id: TUSD, amount: units(5) }] } }) });
    type('3');
    await connectLace();
    expect(amountBox()).toHaveProperty('value', '3');
  });
});

/* RED WHEN: what one wallet says late stands as what the other holds, or as what is held after a payment. */
it('an answer to an earlier ask is dropped', async () => {
  const late: ((answer: Connected) => void)[] = [];
  const answersLate = async (): Promise<Connected> => new Promise((resolve) => late.push(resolve));
  const lace = { ...walletStandIn('lace'), connect: answersLate };
  const ours = { ...walletStandIn('ours', connected({ dust: 'none' })), holdings: answersLate };
  const { result } = renderHook(() => useWallet());
  act(() => result.current.connect(lace));
  await act(async () => result.current.connect(ours));
  await act(async () => late[0]?.(connected({ dust: 'some' })));
  expect([result.current.wallet?.name, result.current.seen.holdings?.dust]).toEqual(['ours', 'none']);
  act(() => result.current.read());
  act(() => result.current.outdate());
  await act(async () => late[1]?.(connected()));
  expect(result.current.seen).toMatchObject({ holdings: null, stale: true });
});
