// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://identity.payroll.example/"}
/** What a person with no way back is told where money is about to come, and that nothing is ever refused by it. */
import { Buffer as PolyfillBuffer } from 'buffer/';
import { newSecret } from 'midnight-identity';
import { WalletKinds } from 'midnight-identity/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env['VITE_APP_ORIGIN'] = 'https://payroll.example';
});

/** What the chain says of the company, or that it says nothing of what it asks for. */
let read: LabelOnAccount;
vi.mock('../chain/view-doors.js', async (importOriginal) => ({
  ...(await importOriginal<typeof ViewDoors>()),
  labelOnAccount: async () => read
}));

import { App } from '../app.js';
import type { LabelOnAccount } from '../chain/view-doors.js';
import type * as ViewDoors from '../chain/view-doors.js';
import { messageFrom } from '../testing/a-message.js';
import { aPasskeyThatAnswers } from '../testing/a-passkey-that-answers.js';
import { companyNamed, depositInto, payeeClaims, payeeJoins, publicDepositInto } from '../testing/asks-of-a-company.js';
import { anOpenSession, aSession, reachesPhase } from '../testing/open-session.js';
import { act, cleanup, fireEvent, screen, waitFor } from '../testing/render.js';
import { aFreshBrowser, aWalletHere, rowKept, rowPut } from '../testing/wallets-here.js';
import { waysBackOf } from '../testing/ways-back-of.js';

/* jsdom is its own realm, where Node's `Buffer` fails the crypto libraries' `instanceof Uint8Array`. */
Reflect.set(globalThis, 'Buffer', PolyfillBuffer);

const ASKER = 'https://payroll.example';
const posted: unknown[] = [];
const opener = { postMessage: (message: unknown) => void posted.push(message) };
const carries = (seats: number, approvals: number | null, own?: number, policyBar: number | null = null): void => {
  read = {
    of: 'carries',
    label: companyNamed.label,
    seats: {
      committee: [
        { tag: 'schnorr', value: 'aa' },
        { tag: 'schnorr', value: 'bb' }
      ],
      threshold: 2,
      seats: Array.from({ length: seats }, (_, i) => String(i))
    },
    governance:
      approvals === null
        ? null
        : {
            approvals,
            policyBar,
            seatBar: approvals,
            vaultThresholds: own === undefined ? [] : [{ vault: companyNamed.vault, threshold: own }]
          }
  };
};
beforeEach(async () => {
  await aFreshBrowser();
  posted.length = 0;
  carries(3, 2);
  Object.defineProperty(window, 'opener', { configurable: true, value: opener });
  window.location.hash = '#/approve';
});
afterEach(() => {
  cleanup();
  Object.defineProperty(window, 'opener', { configurable: true, value: null });
  window.location.hash = '';
  vi.unstubAllGlobals();
});

const says = (words: string): boolean => document.body.textContent.includes(words);
const asks = (ask: object): void => act(() => void window.dispatchEvent(messageFrom(opener, ASKER, ask)));
const TITLE = 'Your pay will come to a wallet with no way back yet.';
const DEPOSIT = 'Without your wallet this vault cannot get enough approvals, and your wallet has no way back yet.';
const JUST_MADE = 'Your wallet is ready. It has no way back yet.';
const MAYBE = 'Your wallet has no way back yet, and this vault may not get enough approvals without it.';
const lockedHere = async (arrived: 'made' | 'paired' = 'made'): Promise<string> => {
  vi.stubGlobal('PublicKeyCredential', class {});
  const { passkey } = await aPasskeyThatAnswers();
  return aWalletHere({ passkeys: [passkey], arrived, name: 'Mine' });
};
/** A wallet made in the window where the page asks, which then asks it again. */
const madeFor = async (ask: () => object): Promise<void> => {
  vi.stubGlobal('PublicKeyCredential', class {});
  await aPasskeyThatAnswers();
  const now = aSession(<App />);
  asks(ask());
  fireEvent.click(await screen.findByRole('button', { name: 'Create your wallet' }));
  await reachesPhase(now, 'unlocked');
  asks(ask());
};
const goOn = (): HTMLElement => {
  const press = document.querySelector('[data-approve]');
  if (!(press instanceof HTMLElement)) throw new Error('nothing goes on');
  return press;
};

describe('a payee who accepts to be paid', () => {
  it('by its address is told too', async () => {
    await lockedHere();
    aSession(<App />);
    asks(payeeClaims());
    expect(await screen.findByText(TITLE)).toBeTruthy();
    expect(goOn().textContent).toBe('Accept anyway');
  });

  it('is told in the window of a locked wallet, with the words in a tab and one press to go on', async () => {
    const id = await lockedHere();
    aSession(<App />);
    asks(payeeJoins());
    expect(await screen.findByText(TITLE)).toBeTruthy();
    expect(says('or clear this browser’s data, you may lose this money for good.')).toBe(true);
    const link = screen.getByRole('link', { name: 'Write down my words in a new tab' });
    expect([link.getAttribute('href'), link.getAttribute('target')]).toEqual([
      `https://identity.payroll.example/#/words/${id}/waiting`,
      '_blank'
    ]);
    expect(goOn().textContent).toBe('Accept anyway');
    /* RED WHEN: the way on that may cost the money is the one that draws the eye. */
    expect([goOn().dataset['variant'], link.dataset['variant']]).toEqual(['outline', 'default']);
    expect(screen.getByRole('button', { name: 'Decline' })).toBeTruthy();
    /* RED WHEN: a company learns which of its people cannot get their wallet back. */
    expect(JSON.stringify(posted)).not.toMatch(/way back|canComeBack|words/iu);
  });

  it('sees Approve alone once the words are kept in the other tab, in the ask that still waits', async () => {
    const id = await lockedHere();
    aSession(<App />);
    asks(payeeJoins());
    await screen.findByText(TITLE);
    await rowPut(id, WalletKinds.words, { at: Date.now() });
    expect(await screen.findByText('You can get this wallet back.')).toBeTruthy();
    expect(says('You kept its 24 words.')).toBe(true);
    expect(says(TITLE)).toBe(false);
    expect(goOn().textContent).toBe('Approve');
  });

  it.each([
    ['who kept the words before', 'made', true],
    ['whose wallet came from another device, which may know of a way back', 'paired', false]
  ] as const)('%s is asked nothing more', async (_, arrived, kept) => {
    const id = await lockedHere(arrived);
    if (kept) await rowPut(id, WalletKinds.words, { at: Date.now() });
    aSession(<App />);
    asks(payeeJoins());
    await waitFor(() => expect(goOn().textContent).toBe('Approve'));
    expect(says(TITLE) || says('You kept its 24 words.')).toBe(false);
  });

  it('is told in the window where the wallet was made a moment ago too', async () => {
    await madeFor(payeeJoins);
    /* RED WHEN: the one person sure to have no way back yet is the one who is not told. */
    expect(await screen.findByText(TITLE)).toBeTruthy();
    expect(goOn().textContent).toBe('Accept anyway');
    /* RED WHEN: the same thing is said twice, one notice above the other. */
    expect(says(JUST_MADE)).toBe(false);
  });
});

describe('a deposit into a vault', () => {
  it.each([
    ['by its only signer', 1, 1, undefined],
    ['where every signer must approve', 3, 3, undefined],
    ['that asks for more than its company does', 2, 1, 2]
  ])('%s is told that the vault needs this wallet', async (_, seats, approvals, own) => {
    await lockedHere();
    carries(seats, approvals, own);
    aSession(<App />);
    asks(depositInto());
    expect(await screen.findByText(DEPOSIT)).toBeTruthy();
    expect(says('this money may never be paid out. We cannot do it for you.')).toBe(true);
    expect(goOn().textContent).toBe('Put the money in anyway');
  });

  it('is told so in the window where the wallet was made a moment ago too', async () => {
    carries(1, 1);
    await madeFor(depositInto);
    const picks = await screen.findByRole('button', { name: 'Pay from this account' });
    /* RED WHEN: a wallet just made says nothing of its words while no other notice does. */
    expect(says(JUST_MADE)).toBe(true);
    fireEvent.click(picks);
    expect(await screen.findByText(DEPOSIT)).toBeTruthy();
    expect(says(JUST_MADE)).toBe(false);
    expect(says('One approval is enough for this vault.')).toBe(true);
    expect(goOn().textContent).toBe('Put the money in anyway');
  });

  it('that is public is told as one that is private is', async () => {
    await lockedHere();
    carries(1, 1);
    aSession(<App />);
    asks(publicDepositInto());
    expect(await screen.findByText(DEPOSIT)).toBeTruthy();
    expect(goOn().textContent).toBe('Put the money in anyway');
  });

  it('is told where a policy may ask for more approvals than this vault would have left', async () => {
    await lockedHere();
    carries(2, 1, undefined, 2);
    aSession(<App />);
    asks(depositInto());
    /* RED WHEN: a vault is called safe by its own number, while a spending policy asks for one that two signers alone can meet. */
    expect(await screen.findByText(MAYBE)).toBeTruthy();
    expect(says('could not be checked')).toBe(false);
    expect(goOn().textContent).toBe('Put the money in anyway');
    /* RED WHEN: one approval is said to be enough where every payment may need two. */
    expect(says('One approval is enough for this vault.')).toBe(false);
    expect(says('One approval may be enough for this vault.')).toBe(true);
  });

  it('that others can still approve without this wallet is asked nothing more', async () => {
    await lockedHere();
    carries(3, 2);
    aSession(<App />);
    asks(depositInto());
    await waitFor(() => expect(goOn().hasAttribute('disabled')).toBe(false));
    expect(says(DEPOSIT)).toBe(false);
    expect(goOn().textContent).toBe('Approve');
  });

  it('whose numbers could not be read is told that this could not be checked, and may go on', async () => {
    await lockedHere();
    carries(3, null);
    aSession(<App />);
    asks(depositInto());
    /* RED WHEN: a number that did not read is taken for a safe one, or for a reason to refuse. */
    expect(
      await screen.findByText(
        'Your wallet has no way back yet, and this vault may not get enough approvals without it.'
      )
    ).toBeTruthy();
    expect(says('How many approvals this vault asks for could not be checked.')).toBe(true);
    expect(goOn().textContent).toBe('Put the money in anyway');
    expect(goOn().hasAttribute('disabled')).toBe(false);
  });
});

/** What stands in the window from top to bottom, of these. */
const inOrder = (...words: string[]): string[] => {
  const at = (each: string): number => document.body.textContent.indexOf(each);
  return words.filter(says).sort((a, b) => at(a) - at(b));
};

describe('the warning is seen before the press that goes on without it', () => {
  it.each([
    ['locked', 'the end of a long window, under buttons that are always in sight'],
    ['made a moment ago', 'the end of a long window']
  ])('it stands under the headline of a wallet %s, never at %s', async (which) => {
    carries(1, 1);
    if (which === 'locked') {
      await lockedHere();
      aSession(<App />);
      asks(depositInto());
    } else {
      await madeFor(depositInto);
      fireEvent.click(await screen.findByRole('button', { name: 'Pay from this account' }));
    }
    await screen.findByText(DEPOSIT);
    const ONE = 'One approval is enough for this vault.';
    const LONG = 'What it acts on';
    expect(inOrder(LONG, ONE, DEPOSIT)).toEqual([DEPOSIT, ONE, LONG]);
    expect(document.querySelector('[data-headline]')?.nextElementSibling?.textContent).toContain(DEPOSIT);
    /* RED WHEN: a second amber box takes the eye off the one that is about this person's own money. */
    expect(screen.getByText(ONE).closest('[data-tone]')?.getAttribute('data-tone')).toBe('info');
  });

  it('says once that nothing could be read', async () => {
    await lockedHere();
    carries(3, null);
    aSession(<App />);
    asks(depositInto());
    expect(await screen.findByText(/could not be checked/u)).toBeTruthy();
    expect(says('could not be read')).toBe(false);
  });
});

describe('where one key is enough for the vault that money goes into', () => {
  const ONE = 'One approval is enough for this vault.';
  it('it is said above the buttons, and not where the vault asks for two', async () => {
    const id = await lockedHere();
    await rowPut(id, WalletKinds.words, { at: 1 });
    carries(3, 1);
    aSession(<App />);
    asks(depositInto());
    expect(await screen.findByText(ONE)).toBeTruthy();
    cleanup();
    carries(3, 2);
    aSession(<App />);
    asks(depositInto());
    await waitFor(() => expect(goOn().hasAttribute('disabled')).toBe(false));
    expect(says(ONE)).toBe(false);
    /* RED WHEN: a number that the network does not hold super admins to is taken for safety. */
    expect(says('any one of them can change the company’s rules alone.')).toBe(true);
    expect(says('take money out of every vault, whatever the number of approvals.')).toBe(true);
  });

  it('it names the super admins where one of them is enough, and says so when nothing could be read', async () => {
    const id = await lockedHere();
    await rowPut(id, WalletKinds.words, { at: 1 });
    carries(3, 2);
    if (read.of === 'carries' && read.seats !== undefined) read = { ...read, seats: { ...read.seats, threshold: 1 } };
    aSession(<App />);
    asks(depositInto());
    expect(await screen.findByText('One super admin can change this company’s rules alone.')).toBeTruthy();
    cleanup();
    carries(3, null);
    aSession(<App />);
    asks(depositInto());
    /* RED WHEN: silence is read as safe. */
    expect(await screen.findByText('How many approvals this vault asks for could not be read.')).toBeTruthy();
  });
});

describe('Receive, the first time', () => {
  const opens = async () => {
    const session = await anOpenSession({ secret: newSecret(), screens: <App /> });
    act(() => {
      window.location.hash = '#/';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    fireEvent.click(await screen.findByText('Receive'));
    return session;
  };
  const addresses = (): number => document.querySelectorAll('[data-addr]').length;

  it('shows how the wallet may be lost in place of the addresses, which one press then shows', async () => {
    const { walletId } = await opens();
    expect(addresses()).toBe(0);
    expect(says('Write down your 24 words first, or show your address without them.')).toBe(true);
    expect(screen.getByRole('link', { name: 'Write down my words first' }).getAttribute('href')).toBe(
      `#/words/${walletId}`
    );
    fireEvent.click(screen.getByRole('button', { name: 'Show my address anyway' }));
    /* RED WHEN: a person cannot reach their own address. */
    await waitFor(() => expect(addresses()).toBe(2));
    expect(await rowKept(walletId, WalletKinds.toldNoWayBack)).toEqual({ at: expect.any(Number) });
    const panel = document.querySelector('[role="dialog"]')?.textContent ?? '';
    expect(panel).toContain('This wallet has no way back yet.');
    expect(waysBackOf(walletId).words).toBeNull();
  });

  it('opens at once the next time, with one line above the addresses, and with none once the words are kept', async () => {
    const { walletId } = await opens();
    fireEvent.click(screen.getByRole('button', { name: 'Show my address anyway' }));
    await waitFor(() => expect(addresses()).toBe(2));
    fireEvent.click(screen.getByRole('button', { name: /close/iu }));
    fireEvent.click(await screen.findByText('Receive'));
    expect(addresses()).toBe(2);
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Write down my words');
    await rowPut(walletId, WalletKinds.words, { at: 1 });
    await waitFor(() =>
      expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('This wallet has no way back yet.')
    );
  });
});
