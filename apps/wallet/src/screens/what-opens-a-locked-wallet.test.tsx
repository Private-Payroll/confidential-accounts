// @vitest-environment jsdom
/** The locked screen: a passkey it has, the words or the pieces, and nothing that makes a passkey. */
import { WalletKinds } from 'midnight-identity/store';
import { testPasskey } from 'midnight-identity/store/browser-store.test-support';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { openWalletId } from '../accounts/wallets-held.js';
import { aPasskeyThatAnswers, type PasskeyThatAnswers, promptClosed } from '../testing/a-passkey-that-answers.js';
import { aSession, reachesPhase } from '../testing/open-session.js';
import { cleanup, fireEvent, screen } from '../testing/render.js';
import { aFreshBrowser, aWalletHere, rowEdited, rowPut } from '../testing/wallets-here.js';
import { Unlock } from './unlock.js';

let browser: Awaited<ReturnType<typeof aFreshBrowser>>;
let authenticator: PasskeyThatAnswers;
beforeEach(async () => {
  browser = await aFreshBrowser();
  vi.stubGlobal('PublicKeyCredential', class {});
  authenticator = await aPasskeyThatAnswers();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const says = (words: string): boolean => document.body.textContent.includes(words);
const link = (name: string): string | null => screen.getByRole('link', { name }).getAttribute('href');
const NO_WAY_BACK = 'We have no record here that you kept its words or enough pieces.';

describe('the locked screen', () => {
  it('of a wallet that can come back offers its passkey, and its words or pieces when that is lost', async () => {
    const id = await aWalletHere({ passkeys: [authenticator.passkey], name: 'Company' });
    await rowPut(id, WalletKinds.words, { at: 1 });
    const now = aSession(<Unlock />);
    expect(says('Company') && says('Passkey lost?')).toBe(true);
    expect(says(NO_WAY_BACK)).toBe(false);
    expect(link('Use my words or pieces')).toBe('#/recover');
    fireEvent.click(screen.getByRole('button', { name: 'Unlock with your passkey' }));
    await reachesPhase(now, 'unlocked');
  });

  it('says in place, when the passkey was not used, that nothing was opened', async () => {
    await aWalletHere({ passkeys: [authenticator.passkey] });
    aSession(<Unlock />);
    authenticator.prompt.mockImplementationOnce(promptClosed);
    fireEvent.click(screen.getByRole('button', { name: 'Unlock with your passkey' }));
    expect(await screen.findByText('Your passkey was not used. Nothing was opened.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(document.querySelector('.error')).toBeNull();
  });

  it('of a wallet with no way back on record says what losing its passkey means', async () => {
    await aWalletHere({ passkeys: [authenticator.passkey] });
    aSession(<Unlock />);
    /* RED WHEN: a person learns only after losing the passkey that nothing else opens the wallet. */
    expect(says(NO_WAY_BACK)).toBe(true);
    expect(link('Add it from another device')).toBe('#/add-device');
  });

  it.each([
    ['none on record', []],
    ['only a damaged one', [{ credentialId: 5 }]]
  ])('of a wallet with %s offers no unlock and makes no passkey, and names what opens it', async (_, passkeys) => {
    const id = await aWalletHere({ passkeys: [testPasskey('cred-8')] });
    await rowEdited(browser, id, { passkeys });
    const now = aSession(<Unlock />);
    expect(now().phase.name).toBe('locked');
    expect(says('This browser no longer knows a passkey for this wallet.')).toBe(true);
    expect(screen.queryByRole('button', { name: /unlock/iu })).toBeNull();
    expect(link('Use my words or pieces')).toBe('#/recover');
    expect(link('Add it from another device')).toBe('#/add-device');
    expect(screen.queryByRole('button', { name: 'Open another wallet' })).toBeNull();
    for (const button of screen.getAllByRole('button')) fireEvent.click(button);
    /* RED WHEN: a passer-by gives a locked wallet a passkey from their own phone. */
    expect(authenticator.makes).not.toHaveBeenCalled();
    expect(authenticator.prompt).not.toHaveBeenCalled();
  });

  it('of a wallet with one damaged passkey still opens by the other', async () => {
    const id = await aWalletHere({ passkeys: [authenticator.passkey] });
    const row = await browser.raw<{ passkeys: unknown[] }>('midnight-wallet', 'wallets', 'readonly', (s) => s.get(id));
    await rowEdited(browser, id, { passkeys: [{ credentialId: 5 }, ...row.passkeys] });
    const now = aSession(<Unlock />);
    fireEvent.click(screen.getByRole('button', { name: 'Unlock with your passkey' }));
    await reachesPhase(now, 'unlocked');
  });

  it('of a wallet with no passkey still leads to the others here, and asks for none that would open any wallet', async () => {
    const other = await aWalletHere({ passkeys: [authenticator.passkey], name: 'Other' });
    const lost = await aWalletHere({ passkeys: [testPasskey('cred-8')], name: 'Lost' });
    await rowEdited(browser, lost, { passkeys: [] });
    const now = aSession(<Unlock />);
    expect(openWalletId()).toBe(lost);
    fireEvent.click(screen.getByRole('button', { name: 'Open another wallet' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lost' }));
    /* RED WHEN: a press on a wallet with no passkey lets any passkey of this site answer. */
    expect(authenticator.prompt).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Other' }));
    await reachesPhase(now, 'unlocked');
    expect(openWalletId()).toBe(other);
  });
});
