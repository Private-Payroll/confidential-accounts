// @vitest-environment jsdom
import type * as Identity from 'midnight-identity';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { found } from '../testing/found.js';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '../testing/render.js';
import { verifiedAs } from '../testing/session-probe.js';
import { assertionFixture } from '../testing/session-probe.js';

/* Settings: almost every test here holds a sentence, since a wrong one costs a person their money or their trust. */

vi.mock('midnight-identity/browser', () => ({
  ensureBuffer: (): void => undefined,
  passkeysAvailable: (): boolean => true,
  createPasskey: vi.fn(),
  usePasskey: vi.fn()
}));

vi.mock('midnight-identity', async (importOriginal) => {
  const actual = await importOriginal<typeof Identity>();
  return { ...actual, verifyAssertion: vi.fn() };
});

import { Buffer as PolyfillBuffer } from 'buffer/';
import type { Placement, Secret } from 'midnight-identity';
import { identityFromSecret, newSecret, splitSecret, verifyAssertion } from 'midnight-identity';
import { usePasskey } from 'midnight-identity/browser';

(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

import type { Passkey } from 'midnight-identity/passkey/verify';
import { walletIdOf } from 'midnight-identity/store';
import type { TestBrowser } from 'midnight-identity/store/browser-store.test-support';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { placePieces } from '../accounts/pieces.js';
import { nameAccount, openAccount } from '../accounts/wallet-names.js';
import { App } from '../app.js';
import { NODE_RPC_URL } from '../chain/facade.js';
import { recordTermsSeen } from '../chain/terms.js';
import { INDEXER_HOST, NETWORK } from '../config.js';
import { SessionProvider } from '../session.js';
import { aFreshBrowser, aWalletHere, rowEdited } from '../testing/wallets-here.js';
import { Settings } from './settings.js';

let browser: TestBrowser;

const PLACEMENTS: readonly Placement[] = [
  { label: 'My Google account', holder: 'google:me' },
  { label: 'Printed card', holder: 'paper' },
  { label: 'Old laptop', holder: 'device:old' }
];

/* Three homes: paper can never be asked, the account was asked, and the laptop could be and was not. */
const VERIFICATION = {
  'google:me': Date.UTC(2026, 7, 20),
  paper: null,
  'device:old': 'never'
} as const;

const passkeyFixture = (over: Partial<Passkey> = {}): Passkey => ({
  credentialId: 'cred-abcdefghijklmnop',
  personHandle: 'person-1',
  publicKeySpki: new Uint8Array([1, 2, 3]),
  algorithm: -7,
  signCount: 0,
  provenBySignIn: false,
  rpId: 'localhost',
  syncsToACloud: false,
  backedUpNow: false,
  transports: [],
  ...over
});

const settings = (secret: Secret): void => {
  render(
    <SessionProvider>
      <Settings secret={secret} />
    </SessionProvider>
  );
};

/** The real app, unlocked with a real passkey ceremony, standing on Settings. */
async function unlockedOnSettings(secret: Secret): Promise<void> {
  await aWalletHere({ secret: secret, passkeys: [passkeyFixture({ credentialId: 'cred-1' })] });
  vi.mocked(usePasskey).mockResolvedValue(assertionFixture('cred-1'));
  vi.mocked(verifyAssertion).mockResolvedValue(verifiedAs(passkeyFixture({ credentialId: 'cred-1' })));
  window.location.hash = '#/';
  render(
    <SessionProvider>
      <App />
    </SessionProvider>
  );
  fireEvent.click(screen.getByText('Unlock with your passkey'));
  await screen.findByText('Every wallet');
  act(() => {
    window.location.hash = '#/settings';
    /* jsdom does not fire `hashchange` on assignment — the measurement is in
     * `reachability.test.tsx`. */
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
  await screen.findByRole('heading', { name: 'Settings', level: 1 });
}

const sectionNamed = (name: string): HTMLElement => {
  const heading = screen.getByRole('heading', { name, level: 2 });
  const section = heading.closest('section');
  if (!section) throw new Error(`the "${name}" heading is not inside a <section>`);
  return section;
};

beforeEach(async () => {
  cleanup();
  vi.clearAllMocks();
  window.location.hash = '#/';
  browser = await aFreshBrowser();
});

describe('this wallet, this device', () => {
  it.each([
    [true, 'It agreed not to clear your wallet by itself. Clearing this site’s data still deletes it.'],
    [false, 'It may clear your wallet when space runs low, so keep recovery pieces'],
    [null, 'This browser does not say']
  ])('says whether the browser agreed to keep the wallet: %s', async (agreed, words) => {
    const persisted = () => (agreed === null ? Promise.reject(new Error('not here')) : Promise.resolve(agreed));
    Object.defineProperty(navigator, 'storage', { configurable: true, value: { persisted } });
    const secret = newSecret();
    await aWalletHere({ secret });
    settings(secret);
    // RED WHEN: a person whose browser may clear the wallet reads nothing about it.
    expect(await screen.findByText(words)).toBeTruthy();
    expect(screen.getByText('Kept by this browser')).toBeTruthy();
  });

  it('says which wallet is open, by the name the person gave it', async () => {
    const secret = newSecret();
    await nameAccount(await aWalletHere({ secret }), 0, 'Rent money');
    settings(secret);
    expect(within(sectionNamed('This wallet, this device')).getByText('Rent money')).toBeTruthy();
  });

  it('says CREATED HERE when this browser made the account', async () => {
    const secret = newSecret();
    await aWalletHere({ secret: secret });
    settings(secret);
    expect(screen.getByText(/Created here on/)).toBeTruthy();
    expect(screen.queryByText(/^Linked on/)).toBeNull();
  });

  it('says LINKED when the account arrived by pairing', async () => {
    const secret = newSecret();
    await aWalletHere({ secret: secret, arrived: 'paired' });
    settings(secret);
    expect(screen.getByText(/^Linked on/)).toBeTruthy();
    expect(screen.queryByText(/Created here on/)).toBeNull();
  });

  /** A wallet put back from pieces is older than this browser, so no date is better than a wrong one. */
  it('says NEITHER when there is no record — a recovery stamps nothing', () => {
    const secret = newSecret();
    settings(secret);
    expect(screen.getByText(/No record of when it arrived/)).toBeTruthy();
    expect(screen.queryByText(/Created here on/)).toBeNull();
  });

  it('shows nothing borrowed from ANOTHER account’s record', async () => {
    const mine = newSecret();
    await aWalletHere({ secret: newSecret() });
    settings(mine);
    expect(screen.getByText(/No record of when it arrived/)).toBeTruthy();
  });

  /** Nothing links paired devices, so none can be thrown off: the screen says so, and what works instead. */
  it('says plainly that a device cannot be thrown off, and points at moving the money', () => {
    const secret = newSecret();
    settings(secret);
    const section = sectionNamed('This wallet, this device');
    expect(within(section).getByText(/There is no way to throw a device off/)).toBeTruthy();
    expect(within(section).getByText(/no register of them, no channel between them/)).toBeTruthy();
    const answer = within(section).getByText('move the money');
    expect(answer.closest('a')?.getAttribute('href')).toBe('#/send');
  });

  it('never counts devices — there is no roster and no number to build one from', async () => {
    const secret = newSecret();
    await aWalletHere({ secret: secret, arrived: 'paired' });
    settings(secret);
    const words = document.body.textContent ?? '';
    expect(words).not.toMatch(/\b\d+ devices?\b/);
    expect(screen.queryByText(/Devices \(/)).toBeNull();
  });
});

describe('the theme is one control behind two doors', () => {
  /** Both pickers are one control: a choice made here moves the one in the sidebar. */
  it('choosing a theme in Settings moves the sidebar’s picker with it', async () => {
    await unlockedOnSettings(newSecret());
    const pickers = () => [...document.querySelectorAll('[data-theme-choice]')];
    expect(pickers().length).toBeGreaterThanOrEqual(2);
    for (const picker of pickers()) expect(picker.getAttribute('data-theme-choice')).toBe('system');

    /* Through Settings' own picker — the one inside the section. */
    const inSettings = within(sectionNamed('This wallet, this device')).getByRole('button', { name: /^Theme:/ });
    /* Radix opens on `pointerdown`, which is what `rail.test.tsx` does too. */
    fireEvent.pointerDown(inSettings, { button: 0, ctrlKey: false });
    fireEvent.click(inSettings);
    await screen.findByText('Follow this machine');
    /* A CLOSED menu renders no content, so the only options in the document
     * are the open one's — Settings' own. */
    const light = document.querySelector('[data-theme-option="light"]');
    expect(light).not.toBeNull();
    fireEvent.click(found(light));

    await waitFor(() => {
      const drawn = pickers();
      expect(drawn.length).toBeGreaterThanOrEqual(2);
      for (const picker of drawn) expect(picker.getAttribute('data-theme-choice')).toBe('light');
    });
  });
});

describe('the backup, in full', () => {
  const secure = async (secret: Secret, partial = false): Promise<void> => {
    await aWalletHere({ secret });
    await placePieces(secret, await splitSecret(secret, PLACEMENTS, 2), VERIFICATION, { partial });
  };

  it('states the quorum off the pieces themselves', async () => {
    const secret = newSecret();
    await secure(secret);
    settings(secret);
    expect(within(sectionNamed('Security')).getByText('Any 2 of 3')).toBeTruthy();
  });

  /** The day the pieces were last proved is a past fact, and is never said as being safe now. */
  it('shows when it was last PROVED, and refuses to make that a claim about today', async () => {
    const secret = newSecret();
    await secure(secret);
    settings(secret);
    const section = sectionNamed('Security');
    expect(within(section).getByText('Last proved')).toBeTruthy();
    expect(within(section).getByText(/actually rebuilt from real pieces/)).toBeTruthy();
    expect(within(section).getByText(/dated past fact and nothing more/)).toBeTruthy();
    expect(within(section).getByText(/not a statement about today/)).toBeTruthy();
    expect(section.textContent).not.toMatch(/you are safe/i);
  });

  /** Three homes, three different sentences, none of them "fine". */
  it('says a different thing for each of the three verification states', async () => {
    const secret = newSecret();
    await secure(secret);
    settings(secret);
    const section = sectionNamed('Security');
    expect(within(section).getAllByText(/unknown — can’t be checked/)).toHaveLength(1);
    expect(within(section).getAllByText(/not yet checked/)).toHaveLength(1);
    expect(within(section).getAllByText(/^checked /)).toHaveLength(1);
  });

  /** A partial map says so rather than implying completeness. */
  it('says out loud when the map names only the pieces this browser saw', async () => {
    const secret = newSecret();
    await secure(secret, true);
    settings(secret);
    expect(screen.getByText(/names only the pieces this browser has seen/)).toBeTruthy();
  });

  it('does NOT say that when the map is complete', async () => {
    const secret = newSecret();
    await secure(secret, false);
    settings(secret);
    expect(screen.queryByText(/names only the pieces this browser has seen/)).toBeNull();
  });

  /** The sentence people get wrong. */
  it('says a replaced set still works, and that re-cutting removes nothing at all', async () => {
    const secret = newSecret();
    await secure(secret);
    await aWalletHere({ secret });
    await placePieces(
      secret,
      await splitSecret(
        secret,
        [
          { label: 'A new card', holder: 'paper' },
          { label: 'My laptop', holder: 'device:new' },
          { label: 'My Google account', holder: 'google:me' }
        ],
        2
      ),
      { paper: null, 'device:new': 'never', 'google:me': 'never' }
    );
    settings(secret);
    expect(screen.getByText(/its pieces still work/)).toBeTruthy();
    /* The sentence is broken across elements by its own emphasis, so it is
     * read off the section rather than matched as one text node. */
    expect(sectionNamed('Security').textContent).toMatch(/adds a way in and never removes one/);
    expect(screen.getByText(/A new card/)).toBeTruthy();
  });

  it('with nothing on record it says so and offers the ceremony, not a tick', () => {
    const secret = newSecret();
    settings(secret);
    const section = sectionNamed('Security');
    expect(within(section).getByText(/holds no record of any pieces/)).toBeTruthy();
    expect(within(section).queryByText(/Last proved/)).toBeNull();
    expect(within(section).getByText('Cut this account into pieces').getAttribute('href')).toBe('#/secure');
  });

  it('refuses a record cut from a DIFFERENT secret', async () => {
    const mine = newSecret();
    const other = newSecret();
    await aWalletHere({ secret: other });
    await placePieces(other, await splitSecret(other, PLACEMENTS, 2), VERIFICATION);
    settings(mine);
    expect(within(sectionNamed('Security')).getByText(/holds no record of any pieces/)).toBeTruthy();
  });
});

describe('the passkeys', () => {
  it('says THIS DEVICE ONLY for a credential that cannot sync, and why it matters', async () => {
    const secret = newSecret();
    await aWalletHere({ secret, passkeys: [passkeyFixture({ syncsToACloud: false, backedUpNow: false })] });
    settings(secret);
    const section = sectionNamed('Passkeys');
    /* Twice on purpose: the row's own state, and the sentence beneath that
     * explains what that state means. */
    expect(within(section).getAllByText('this device only')).toHaveLength(2);
    expect(within(section).getByText(/If this device disappears, nothing above comes back with it/)).toBeTruthy();
    /* In those terms, not WebAuthn's. */
    expect(section.textContent).not.toMatch(/backup eligib|\bBE\b flag|\bBS\b flag/i);
  });

  it('says a cloud-backed credential is copied, and drops the warning', async () => {
    const secret = newSecret();
    await aWalletHere({ secret, passkeys: [passkeyFixture({ syncsToACloud: true, backedUpNow: true })] });
    settings(secret);
    const section = sectionNamed('Passkeys');
    expect(within(section).getByText('copied to your cloud account')).toBeTruthy();
    expect(within(section).queryByText(/If this device disappears/)).toBeNull();
  });

  /** The middle state is its own sentence: it COULD sync and has not yet. */
  it('distinguishes “can sync” from “is synced”', async () => {
    const secret = newSecret();
    await aWalletHere({ secret, passkeys: [passkeyFixture({ syncsToACloud: true, backedUpNow: false })] });
    settings(secret);
    const section = sectionNamed('Passkeys');
    expect(within(section).getByText('no cloud copy yet')).toBeTruthy();
    expect(within(section).queryByText('this device only')).toBeNull();
    expect(within(section).queryByText('copied to your cloud account')).toBeNull();
  });

  /** A passkey that never signed in has never shown that anybody holds it. */
  it('shows the difference between a credential that has signed in and one that has not yet', async () => {
    const secret = newSecret();
    await aWalletHere({
      secret,
      passkeys: [
        passkeyFixture({ credentialId: 'cred-never-signed-in' }),
        passkeyFixture({
          credentialId: 'cred-has-signed-in',
          provenBySignIn: true,
          signCount: 7
        })
      ]
    });
    settings(secret);
    const section = sectionNamed('Passkeys');
    expect(within(section).getByText('never signed in')).toBeTruthy();
    expect(within(section).getByText(/has signed in · counter at 7/)).toBeTruthy();
    expect(within(section).getByText(/Making a passkey proves nothing about it/)).toBeTruthy();
  });

  /** Zero means the authenticator does not count — so it is not printed. */
  it('never prints a sign-in counter of zero over a credential that HAS signed in', async () => {
    const secret = newSecret();
    await aWalletHere({ secret, passkeys: [passkeyFixture({ provenBySignIn: true, signCount: 0 })] });
    settings(secret);
    const section = sectionNamed('Passkeys');
    expect(within(section).getByText('has signed in')).toBeTruthy();
    expect(section.textContent).not.toMatch(/counter at 0/);
  });

  it('gives every credential its own row, and each row its own identity', async () => {
    const secret = newSecret();
    await aWalletHere({
      secret,
      passkeys: [
        passkeyFixture({ credentialId: 'cred-aaaaaaaaaaaaaaaa' }),
        passkeyFixture({ credentialId: 'cred-bbbbbbbbbbbbbbbb' })
      ]
    });
    settings(secret);
    const section = sectionNamed('Passkeys');
    expect(within(section).getByText('cred-aa…aaaaaa')).toBeTruthy();
    expect(within(section).getByText('cred-bb…bbbbbb')).toBeTruthy();
  });

  it('says there is no way to remove one yet, rather than leaving a tester hunting', async () => {
    const secret = newSecret();
    await aWalletHere({ secret, passkeys: [passkeyFixture()] });
    settings(secret);
    const section = sectionNamed('Passkeys');
    expect(within(section).getByText(/no way to remove a passkey here yet/)).toBeTruthy();
    /* SHOW, DO NOT REMOVE — there is no control, in any row. */
    expect(within(section).queryByRole('button', { name: /remove|forget|delete/i })).toBeNull();
  });

  /** An entry that cannot be read is counted: left out, a person would think they had no passkey. */
  it('shows the storage’s own sentence over a damaged record, never an empty list', async () => {
    const secret = newSecret();
    await rowEdited(browser, await aWalletHere({ secret }), { passkeys: ['nonsense'] });
    settings(secret);
    const section = sectionNamed('Passkeys');
    expect(within(section).getByText(/One passkey entry here cannot be read/)).toBeTruthy();
    expect(within(section).queryByText(/No passkeys are recorded/)).toBeNull();
  });

  it('says plainly when there are none, which is a different sentence again', () => {
    const secret = newSecret();
    settings(secret);
    expect(within(sectionNamed('Passkeys')).getByText(/No passkeys are recorded in this browser/)).toBeTruthy();
  });

  /* The browser fixes a passkey's label when it is made, so one without a name can be deleted by mistake. The
   * screen says so. */
  it('says the label is fixed by the browser, and names pieces as the remedy', async () => {
    const secret = newSecret();
    await aWalletHere({ secret, passkeys: [passkeyFixture()] });
    settings(secret);
    const section = sectionNamed('Passkeys');
    expect(within(section).getByText(/was fixed when the\s+credential was made/)).toBeTruthy();
    expect(within(section).getByText(/nothing in this wallet\s+can change it afterwards/)).toBeTruthy();
    /* The remedy, as its own assertion. */
    expect(within(section).getByText(/Cutting recovery pieces is what does that/)).toBeTruthy();
  });

  /** No wallet page can rename a passkey, so nothing offers to. */
  it('makes no offer to rename a credential', async () => {
    const secret = newSecret();
    await aWalletHere({ secret, passkeys: [passkeyFixture()] });
    settings(secret);
    const section = sectionNamed('Passkeys');
    expect(within(section).queryByRole('button', { name: /rename|name|edit|change/i })).toBeNull();
    expect(within(section).queryByRole('textbox')).toBeNull();
  });

  /** Said only where there is a passkey to see: elsewhere the person has a different problem. */
  it('is not said over an empty list or a damaged record', async () => {
    const secret = newSecret();
    settings(secret);
    expect(sectionNamed('Passkeys').textContent).not.toMatch(/Cutting recovery pieces is what does that/);
    cleanup();

    await rowEdited(browser, await aWalletHere({ secret }), { passkeys: ['nonsense'] });
    settings(secret);
    expect(sectionNamed('Passkeys').textContent).not.toMatch(/Cutting recovery pieces is what does that/);
  });
});

describe('network and hosts, read-only', () => {
  it('names the network and every host, off the constants themselves', () => {
    const secret = newSecret();
    settings(secret);
    const section = sectionNamed('Network and hosts');
    expect(within(section).getByText(NETWORK)).toBeTruthy();
    expect(within(section).getByText(INDEXER_HOST)).toBeTruthy();
    expect(within(section).getByText(new URL(NODE_RPC_URL).host)).toBeTruthy();
    expect(within(section).getByText(window.location.origin)).toBeTruthy();
    expect(within(section).getByText(window.location.hostname)).toBeTruthy();
  });

  /** A row cuts its text short, so the whole of what is given up is said where nothing cuts it. */
  it('says the whole privacy trade somewhere nothing clips it', () => {
    const secret = newSecret();
    settings(secret);
    const section = sectionNamed('Network and hosts');
    expect(within(section).getByText(/Reading a balance tells the indexer this wallet’s address/)).toBeTruthy();
    expect(within(section).getByText(/no third party is asked to prove anything/)).toBeTruthy();
    /* And nothing on the screen ends in the clip character. */
    expect(section.textContent).not.toMatch(/\u2026(\s|$)/);
  });

  /** Nothing in the section can be typed into or chosen from. */
  it('offers nothing that could change any of it', () => {
    const secret = newSecret();
    settings(secret);
    const section = sectionNamed('Network and hosts');
    expect(section.querySelectorAll('input')).toHaveLength(0);
    expect(section.querySelectorAll('select')).toHaveLength(0);
    expect(section.querySelectorAll('button')).toHaveLength(0);
    expect(within(section).getByText(/no network switcher and no indexer field/)).toBeTruthy();
  });

  it('says the terms have not been fetched, rather than showing an empty hash', () => {
    const secret = newSecret();
    settings(secret);
    expect(within(sectionNamed('Network and hosts')).getByText(/Not fetched yet/)).toBeTruthy();
  });

  it('shows the terms hash once this browser has seen them', async () => {
    const secret = newSecret();
    await recordTermsSeen({ hash: 'abc123def456', url: 'https://terms.example/doc' });
    settings(secret);
    const section = sectionNamed('Network and hosts');
    expect(within(section).getByText('abc123def456')).toBeTruthy();
    expect(within(section).getByText('The terms document').getAttribute('href')).toBe('https://terms.example/doc');
  });
});

describe('the rooms that are not built', () => {
  /** The address book is a link here: an input that took a contact and dropped it would be worse. */
  it('the address book is a door and never an input that would drop a contact', () => {
    const secret = newSecret();
    settings(secret);
    const section = sectionNamed('Contacts');
    expect(within(section).getByText('Manage your contacts').closest('a')?.getAttribute('href')).toBe('#/address-book');
    expect(section.querySelectorAll('input')).toHaveLength(0);
    expect(section.querySelectorAll('textarea')).toHaveLength(0);
    expect(within(section).getByText(/never stand in place of one/)).toBeTruthy();
  });

  it('advanced is a door, and says what is behind it', () => {
    const secret = newSecret();
    settings(secret);
    const section = sectionNamed('Advanced');
    expect(
      within(section)
        .getByText(/recovery phrase/)
        .closest('a')
        ?.getAttribute('href')
    ).toBe('#/advanced');
    expect(within(section).getByText(/Anyone who reads the phrase owns the account/)).toBeTruthy();
  });

  /** There is no route behind the agent, so there is no link — a dead one
   * would be worse than a row that says what is coming. */
  it('the agent is a row with no door, and names the property that is expensive to retrofit', () => {
    const secret = newSecret();
    settings(secret);
    const section = sectionNamed('The agent');
    expect(section.querySelectorAll('a[href]')).toHaveLength(0);
    expect(within(section).getByText(/bearer credential/)).toBeTruthy();
    expect(within(section).getByText(/sealed storage/)).toBeTruthy();
    expect(within(section).getByText(/never approves/)).toBeTruthy();
  });
});

describe('the danger section', () => {
  const forgetButton = (): HTMLButtonElement =>
    screen.getByRole('button', { name: 'Forget this wallet' }) as HTMLButtonElement;

  it('is the last thing on the page', () => {
    const secret = newSecret();
    settings(secret);
    const sections = [...document.querySelectorAll('main section, section')];
    const last = sections[sections.length - 1];
    expect(last?.getAttribute('data-tone')).toBe('danger');
    /* And it is drawn apart, in the destructive colour, not as one more card. */
    expect(last?.closest('[data-danger-frame]')?.className).toContain('border-destructive');
  });

  /** A button that is off is no stop for the keyboard, so nothing is there to land on until the name is typed. */
  it('is not pressable, and not even a tab stop, until the wallet’s name is typed', async () => {
    const secret = newSecret();
    await nameAccount(await aWalletHere({ secret }), 0, 'Rent money');
    settings(secret);
    expect(forgetButton().disabled).toBe(true);

    fireEvent.change(screen.getByLabelText(/Type/), { target: { value: 'rent money' } });
    expect(forgetButton().disabled).toBe(true);

    fireEvent.change(screen.getByLabelText(/Type/), { target: { value: 'Rent money' } });
    expect(forgetButton().disabled).toBe(false);
  });

  /** A wallet with no pieces has no way back, and its warning must not hint at one. */
  it('warns an UNSECURED wallet that there is nothing to put it back with', () => {
    const secret = newSecret();
    settings(secret);
    const section = sectionNamed('Forget this wallet');
    expect(within(section).getByText(/no record of recovery pieces/)).toBeTruthy();
    expect(within(section).getByText(/loses the money in every account/)).toBeTruthy();
    /* And it must NOT offer the secured wallet's reassurance. */
    expect(section.textContent).not.toMatch(/Your recovery pieces put this wallet back/);
  });

  it('tells a SECURED wallet the truth instead — the pieces are not in this browser', async () => {
    const secret = newSecret();
    await aWalletHere({ secret });
    await placePieces(secret, await splitSecret(secret, PLACEMENTS, 2), VERIFICATION);
    settings(secret);
    const section = sectionNamed('Forget this wallet');
    expect(within(section).getByText(/Your recovery pieces put this wallet back/)).toBeTruthy();
    expect(section.textContent).not.toMatch(/no record of recovery pieces/);
  });

  /** Forgetting a wallet leaves the theme alone, and the screen says so. */
  it('says what it clears AND what it does not, including the theme', () => {
    const secret = newSecret();
    settings(secret);
    const section = sectionNamed('Forget this wallet');
    expect(within(section).getByText(/this wallet, with every account in it/)).toBeTruthy();
    expect(within(section).getByText(/the record of where your pieces are/)).toBeTruthy();
    expect(within(section).getByText(/the pieces themselves, wherever you placed them/)).toBeTruthy();
    expect(within(section).getByText(/anything on the chain/)).toBeTruthy();
    expect(within(section).getByText(/your theme and sidebar/)).toBeTruthy();
    /* And the theme control itself lives in the first section, not in here. */
    expect(section.querySelectorAll('[data-theme-choice]')).toHaveLength(0);
  });

  /** Pressed through the real session, since what matters is that it really forgets. */
  it('really forgets, through the real session', async () => {
    const secret = newSecret();
    await unlockedOnSettings(secret);
    expect(walletStore().wallets()).toHaveLength(1);

    fireEvent.change(screen.getByLabelText(/Type/), { target: { value: 'Main wallet' } });
    fireEvent.click(screen.getByRole('button', { name: 'Forget this wallet' }));

    await waitFor(() => {
      expect(walletStore().wallets()).toEqual([]);
    });
    /* And the browser lands where a browser with nothing in it lands. */
    expect(await screen.findAllByText(/Move it onto this machine/)).not.toHaveLength(0);
  });

  /** The name typed is the whole wallet's, because all of it goes, never that of the account that is open. */
  it('on a SUBWALLET it asks for the MAIN account’s name, never the open one’s', async () => {
    const secret = newSecret();
    const id = await aWalletHere({ secret });
    await nameAccount(id, 0, 'Everything');
    await nameAccount(id, 3, 'Savings');
    openAccount(id, 3);
    settings(secret);

    /* The open wallet is named on the page, because it is says which
     * wallet is open and that has not changed. */
    const open = sectionNamed('This wallet, this device');
    expect(within(open).getByText('Savings')).toBeTruthy();

    /* And the guard asks for the other one, labelled as the ACCOUNT. */
    const danger = sectionNamed('Forget this wallet');
    const label = screen.getByLabelText(/Type/);
    expect(within(danger).getByText(/your main account’s name/u)).toBeTruthy();
    expect(within(danger).getByText('Everything')).toBeTruthy();
    expect(danger.textContent).not.toMatch(/Type your main account’s name, Savings/u);

    /* Typing the OPEN wallet's name does nothing at all… */
    fireEvent.change(label, { target: { value: 'Savings' } });
    expect(forgetButton().disabled).toBe(true);
    /* …and typing the account's name is what arms it. */
    fireEvent.change(label, { target: { value: 'Everything' } });
    expect(forgetButton().disabled).toBe(false);
  });

  /** And when nobody has renamed anything, the string still exists:
   * `displayNameOf` falls back to the slot's own fixed name. */
  it('an unrenamed account is still askable — the fallback name is a real string', () => {
    const secret = newSecret();
    openAccount(walletIdOf(secret), 4);
    settings(secret);
    const danger = sectionNamed('Forget this wallet');
    expect(within(danger).getByText('Main wallet')).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Type/), { target: { value: 'Subwallet 3' } });
    expect(forgetButton().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/Type/), { target: { value: 'Main wallet' } });
    expect(forgetButton().disabled).toBe(false);
  });

  it('does nothing at all while the name is wrong', async () => {
    const secret = newSecret();
    await aWalletHere({ secret: secret });
    settings(secret);
    fireEvent.change(screen.getByLabelText(/Type/), { target: { value: 'Main wallett' } });
    fireEvent.click(forgetButton());
    expect(walletStore().wallets()).toHaveLength(1);
  });
});

describe('what Settings must never do', () => {
  /** No second reader of money: the section shows no balance and asks no indexer. */
  it('shows no money and asks nobody for any', async () => {
    const secret = newSecret();
    await aWalletHere({ secret, passkeys: [passkeyFixture()] });
    await placePieces(secret, await splitSecret(secret, PLACEMENTS, 2), VERIFICATION);
    settings(secret);
    const words = document.body.textContent ?? '';
    expect(words).not.toMatch(/STAR|SPECK|tNIGHT|DUST/);
    expect(words).not.toMatch(/Check the balance/);
  });

  /** An address is never drawn here, so none can show without the account it belongs to. */
  it('renders no address at all', async () => {
    const secret = newSecret();
    settings(secret);
    const words = document.body.textContent ?? '';
    expect(words).not.toMatch(/mn_shield-addr|mn_addr/);
    void identityFromSecret(secret);
  });
});
