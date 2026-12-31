// @vitest-environment jsdom
/** What Settings says of an open wallet's passkeys, and another one made beside them. */
import { testPasskey } from 'midnight-identity/store/browser-store.test-support';
import { useState } from 'react';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { promptClosed } from '../testing/a-passkey-that-answers.js';
import { anOpenSession, aSession } from '../testing/open-session.js';
import { cleanup, fireEvent, screen } from '../testing/render.js';
import { aFreshBrowser, aWalletHere, rowEdited } from '../testing/wallets-here.js';
import { Passkeys } from './settings-passkeys.js';

let browser: Awaited<ReturnType<typeof aFreshBrowser>>;
beforeEach(async () => {
  browser = await aFreshBrowser();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const says = (words: string): boolean => document.body.textContent.includes(words);
const rows = (): readonly Element[] => [...document.querySelectorAll('[data-slot="item"]')];
const press = (name: string): void => {
  fireEvent.click(screen.getByRole('button', { name }));
};
const kept = (id: string) =>
  walletStore()
    .passkeysOf(id)
    .map(({ credentialId }) => credentialId);

describe('the passkeys of an open wallet', () => {
  it('are each said with where they are, whether a cloud copies them, and whether they have opened it', async () => {
    const others = [
      testPasskey('cred-usb', { transports: ['usb'], syncsToACloud: false }),
      testPasskey('cred-cloud', { transports: ['internal', 'hybrid'], syncsToACloud: true, backedUpNow: true })
    ];
    await anOpenSession({ others, screens: <Passkeys /> });
    expect(rows().map((row) => row.textContent)).toEqual([
      expect.stringMatching(/On a phone or security key.*Not tried yet/u),
      expect.stringMatching(/On this device.*Copied to your cloud account/u),
      expect.stringMatching(/On this device.*Has opened this wallet/u)
    ]);
    /* RED WHEN: somebody counts on their cloud account to bring the wallet back on a new device. */
    expect(says('No passkey brings your wallet back on a new device, even one copied to your cloud account.')).toBe(
      true
    );
    expect(says('For that you need your 24 words, your recovery pieces, or a device that still has the wallet.')).toBe(
      true
    );
  });

  it('that cannot be read are counted, and none is hidden by them', async () => {
    const id = await aWalletHere();
    await rowEdited(browser, id, { passkeys: ['nonsense', testPasskey('cred-1')] });
    aSession(<Passkeys />);
    expect(screen.getByText('One passkey entry here cannot be read.')).toBeTruthy();
    expect(rows()).toHaveLength(1);
    /* RED WHEN: a person is sent to the locked screen for a button that is no longer there. */
    expect(says('lock the wallet')).toBe(false);
  });
});

/** The section, and another page to leave it for. */
function OnePage() {
  const [isHere, setIsHere] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setIsHere(!isHere)}>
        {isHere ? 'Another page' : 'Passkeys'}
      </button>
      {isHere && <Passkeys />}
    </>
  );
}

describe('another passkey', () => {
  it('is made after one that the wallet has, by a second press', async () => {
    const { walletId, prompt, makes } = await anOpenSession({ screens: <Passkeys /> });
    press('Make another passkey');
    await screen.findByRole('button', { name: 'Make it now' });
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(makes).not.toHaveBeenCalled();
    press('Make it now');
    expect(await screen.findByText('Your new passkey is made. It opens this wallet too.')).toBeTruthy();
    expect(kept(walletId)).toEqual(['cred-1', 'made-1']);
    expect(screen.getByRole('button', { name: 'Make another passkey' })).toBeTruthy();
  });

  it('is asked for anew by whoever comes back to the page', async () => {
    const { now, makes } = await anOpenSession({ screens: <OnePage /> });
    press('Make another passkey');
    await screen.findByRole('button', { name: 'Make it now' });
    press('Another page');
    expect(now().mayMakeAnother).toBe(false);
    press('Passkeys');
    /* RED WHEN: a press its owner left half done lets the next person make a passkey of theirs. */
    expect(screen.queryByRole('button', { name: 'Make it now' })).toBeNull();
    expect(makes).not.toHaveBeenCalled();
  });

  it('is not made when the first is not used, and may be asked for again', async () => {
    const { walletId, prompt, makes } = await anOpenSession({ screens: <Passkeys /> });
    prompt.mockImplementationOnce(promptClosed);
    press('Make another passkey');
    expect(await screen.findByText('Your passkey was not used, so nothing was made.')).toBeTruthy();
    expect(makes).not.toHaveBeenCalled();
    press('Make another passkey');
    expect(await screen.findByRole('button', { name: 'Make it now' })).toBeTruthy();
    expect(says('was not used')).toBe(false);
    expect(kept(walletId)).toEqual(['cred-1']);
  });

  it('that the person did not make is not said to be made', async () => {
    const { walletId, makes } = await anOpenSession({ screens: <Passkeys /> });
    makes.mockImplementationOnce(promptClosed);
    press('Make another passkey');
    fireEvent.click(await screen.findByRole('button', { name: 'Make it now' }));
    expect(await screen.findByRole('button', { name: 'Make another passkey' })).toBeTruthy();
    expect(says('Your new passkey is made')).toBe(false);
    expect(kept(walletId)).toEqual(['cred-1']);
  });
});
