// @vitest-environment jsdom
/** What a person is told and shown once their wallet is back: money found in every account with no press, and what is not here. */
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { Buffer as PolyfillBuffer } from 'buffer/';
import { secretFromWords } from 'midnight-identity';
import { walletIdOf } from 'midnight-identity/store';
import { testPasskey } from 'midnight-identity/store/browser-store.test-support';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from '../app.js';
import { BalanceEnginesContext } from '../chain/balance-context.js';
import type { BalanceEngine } from '../chain/balance-state.js';
import { arrivingFromWords } from '../session/arriving.js';
import { aPasskeyThatAnswers } from '../testing/a-passkey-that-answers.js';
import { aSession, reachesPhase } from '../testing/open-session.js';
import { act, cleanup, fireEvent, screen, waitFor } from '../testing/render.js';
import { aFreshBrowser, aWalletHere } from '../testing/wallets-here.js';

/* jsdom is its own realm, where Node's `Buffer` fails the crypto libraries' `instanceof Uint8Array`. */
Reflect.set(globalThis, 'Buffer', PolyfillBuffer);

/* No chain is read here: the companies have tests of their own. */
vi.mock('./companies-found-again.js', () => ({
  CompaniesFoundAgain: () => null,
  liveFind: () => new Promise<never>(() => undefined)
}));

beforeEach(async () => {
  await aFreshBrowser();
  vi.stubGlobal('PublicKeyCredential', class {});
  await aPasskeyThatAnswers();
  window.location.hash = '#/recover';
});
afterEach(() => {
  cleanup();
  window.location.hash = '';
  vi.unstubAllGlobals();
});

const holds =
  (night: Readonly<Record<number, bigint>>): BalanceEngine =>
  (_, account, tell) => {
    tell({ name: 'synced', night: night[account] ?? 0n, asOf: Date.now(), others: {} });
    return () => undefined;
  };
const ID = walletIdOf(secretFromWords(TEST_MNEMONIC));
const page = (): string => document.body.textContent;
/** Brings a wallet back by its words, in a page whose accounts are read by these. */
async function back(shielded: BalanceEngine, unshielded: BalanceEngine) {
  const now = aSession(
    <BalanceEnginesContext.Provider value={{ shielded, unshielded, dust: holds({}) }}>
      <App />
    </BalanceEnginesContext.Provider>
  );
  act(() => {
    now().arrives(arrivingFromWords(TEST_MNEMONIC));
  });
  await act(() => now().finishArriving());
  await reachesPhase(now, 'unlocked');
  return now;
}

describe('the money', () => {
  it('is found in every account with no press, each kind named', async () => {
    await back(holds({ 0: 1_000_000n }), holds({ 0: 2_000_000n, 5: 7_000_000n }));
    await waitFor(() => expect(page()).toContain('We looked in 11 accounts.'));
    const rows = [...document.querySelectorAll('[data-came-back-account]')].map((row) => row.textContent);
    /* RED WHEN: a person's public money in a later account is never shown, and nothing says so. */
    expect(rows).toEqual([
      expect.stringMatching(/Main wallet.*3 tNIGHT, public and private/u),
      expect.stringMatching(/Subwallet 5.*7 tNIGHT, public/u)
    ]);
  });

  it('that is nowhere is said to be nowhere only once every account was read', async () => {
    const letsGo: (() => void)[] = [];
    const slow: BalanceEngine = (who, account, tell) => {
      if (account === 5) letsGo.push(() => holds({})(who, account, tell));
      else holds({})(who, account, tell);
      return () => undefined;
    };
    await back(slow, holds({}));
    await waitFor(() => expect(page()).toContain('5 of 11 checked. This can take a few minutes.'));
    expect(page()).not.toContain('No money found');
    act(() => letsGo[0]?.());
    await waitFor(() => expect(page()).toContain('No money found in 11 accounts.'));
  });

  it('of an account that was not read may be there, is named, and is looked for again on a press', async () => {
    let answers = false;
    const refuses: BalanceEngine = (who, account, tell) => {
      if (account === 4 && !answers) tell({ name: 'failed', message: 'gone' });
      else holds({ 4: 5_000_000n })(who, account, tell);
      return () => undefined;
    };
    await back(holds({}), refuses);
    expect(await screen.findByText('Subwallet 4 was not read yet')).toBeTruthy();
    expect(page()).toContain('The network did not answer. There may be money in it');
    await waitFor(() => expect(page()).not.toContain('checked. This can take'));
    /* RED WHEN: it is said that the wallet was looked through while an account of it was not. */
    expect(page()).not.toContain('We looked in 11 accounts.');
    expect(page()).not.toContain('No money found');
    answers = true;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(page()).toContain('We looked in 11 accounts.'));
    expect(page()).toContain('5 tNIGHT, public');
  });

  it('goes on being looked for after a lock and the next unlock, and after this page is left', async () => {
    const letsGo: (() => void)[] = [];
    const asked: number[] = [];
    const waits: BalanceEngine = (who, account, tell) => {
      asked.push(account);
      if (account === 2) letsGo.push(() => holds({})(who, account, tell));
      else holds({ 3: 9_000_000n })(who, account, tell);
      return () => undefined;
    };
    const now = await back(waits, holds({}));
    await waitFor(() => expect(letsGo).toHaveLength(1));
    act(() => {
      now().lock();
    });
    await reachesPhase(now, 'locked');
    await act(() => now().unlock());
    await reachesPhase(now, 'unlocked');
    expect(screen.getByText('Your wallet is back on this device.')).toBeTruthy();
    await waitFor(() => expect(letsGo).toHaveLength(2));
    fireEvent.click(screen.getByRole('link', { name: 'Go to your wallet' }));
    expect(await screen.findByText('Every wallet')).toBeTruthy();
    act(() => letsGo[1]?.());
    /* RED WHEN: a lock or a step to Home ends the only look at the accounts nobody has opened yet. */
    await waitFor(() => expect(asked.at(-1)).toBe(10));
    expect(await screen.findByText(/9 tNIGHT, private/u)).toBeTruthy();
    expect(asked).toEqual([0, 1, 2, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });
});

it('is not said over another wallet that is opened meanwhile, and waits for its own', async () => {
  const other = await aPasskeyThatAnswers('cred-9');
  await aWalletHere({ passkeys: [other.passkey], name: 'Company' });
  const refuses: BalanceEngine = (who, account, tell) => {
    if (account === 3) tell({ name: 'failed', message: 'gone' });
    else holds({})(who, account, tell);
    return () => undefined;
  };
  const now = await back(holds({}), refuses);
  await screen.findByText('Subwallet 3 was not read yet');
  act(() => {
    now().lock();
  });
  await reachesPhase(now, 'locked');
  /* The authenticator answers with its newest, so the older one is asked for by name. */
  act(
    () =>
      void now().switchTo(
        walletStore()
          .wallets()
          .find(({ id }) => id !== ID)?.id ?? ''
      )
  );
  await act(() => now().unlock({ onlyTheOpenWallet: true }));
  await reachesPhase(now, 'unlocked');
  /* RED WHEN: a person reads that one wallet is empty while another's accounts were looked at. */
  expect(page()).not.toContain('Your wallet is back on this device.');
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  expect(screen.getByText('Every wallet')).toBeTruthy();
  act(() => {
    now().lock();
  });
  await reachesPhase(now, 'locked');
  act(() => void now().switchTo(ID));
  await act(() => now().unlock({ onlyTheOpenWallet: true }));
  await reachesPhase(now, 'unlocked');
  expect(await screen.findByText('Subwallet 3 was not read yet')).toBeTruthy();
});

it('locked on this page, the words and the pieces can still be reached', async () => {
  const now = await back(holds({}), holds({}));
  act(() => {
    now().lock();
  });
  await reachesPhase(now, 'locked');
  fireEvent.click(screen.getByRole('link', { name: 'Use my words or pieces' }));
  /* RED WHEN: somebody whose new passkey does not work is led round in a circle until they load the page again. */
  expect(await screen.findByLabelText('Your 24 words, in order')).toBeTruthy();
  expect(now().cameBack).toBeNull();
});

it('a wallet that arrives over an open one says so, and is finished after a lock', async () => {
  const mine = await aPasskeyThatAnswers('cred-9');
  await aWalletHere({ passkeys: [mine.passkey], name: 'Company' });
  const now = aSession(<App />);
  act(() => {
    now().arrives(arrivingFromWords(TEST_MNEMONIC));
  });
  await act(() => now().unlock());
  await reachesPhase(now, 'unlocked');
  expect(page()).toContain('A wallet is open in this tab. Lock it first, and this one goes on.');
  expect(screen.queryByRole('button', { name: 'Make a passkey' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Lock it' }));
  await reachesPhase(now, 'locked');
  fireEvent.click(await screen.findByRole('button', { name: 'Make a passkey' }));
  await reachesPhase(now, 'unlocked');
  expect(await screen.findByText('Your wallet is back on this device.')).toBeTruthy();
});

describe('what is said beside it', () => {
  it('is what does not come back, a payment sent lately, and a company that may wait', async () => {
    await back(holds({}), holds({}));
    expect(page()).toContain('The names you gave things, your details, and where your recovery pieces are.');
    expect(page()).toContain('Deposits still on their way from your old device may not show here.');
    expect(page()).toContain('Sent money in the last hour?');
    expect(page()).toContain('Wait an hour, then check whether it arrived before you send it again.');
    expect(page()).toContain('Was a company waiting?');
    /* RED WHEN: somebody who saved a file is told what is missing and not that the file has it. */
    expect(page()).toContain('If you saved your records to a file, open it here.');
    expect(screen.getByRole('link', { name: 'Open a saved file' }).getAttribute('href')).toBe('#/saved-records');
  });

  it('names nothing as lost for a wallet that was here all along, which keeps its records', async () => {
    await aWalletHere({ secret: secretFromWords(TEST_MNEMONIC), passkeys: [testPasskey('cred-9')], name: 'Rent' });
    await back(holds({}), holds({}));
    expect(page()).not.toContain('The names you gave things');
  });
});
