import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import type { KeysRead } from 'midnight-identity/profile/unlock';
import { afterEach, describe, expect, it } from 'vitest';

import {
  companiesThatPayYou,
  forgetLocally,
  signedInByAnotherScreen,
  takeTheRead,
  takeWhatTheActionLeft
} from './keyring.js';

/** What a person's wallet read from their saved keys, naming these as the companies that pay them. */
const readNaming = (holder: string, paidBy: unknown): KeysRead => ({
  seats: {},
  viewing: {},
  metadata: { counter: 1, paidBy },
  holder,
  resealed: null,
  unread: [],
  readOnly: false
});
const signIn = (id: string) => signedInByAnotherScreen({ user: { id, email: null, name: id }, address: `addr_${id}` });

const [ACME, GLOBEX] = [drawCompanyLabel(), drawCompanyLabel()];

afterEach(() => {
  forgetLocally();
});

describe('the companies that pay you are the ones your own saved keys name', () => {
  // RED WHEN: a label is lost or listed twice, the order changes, or something that is no company's label is shown.
  it('lists each well-formed label once, in the order the saved keys hold them', () => {
    signIn('usr_a');
    takeTheRead(readNaming('holder_a', [GLOBEX, ACME, 'not a label', 7, GLOBEX, 'ab'.repeat(32)]), true, 1);
    expect(companiesThatPayYou()).toEqual([GLOBEX, ACME]);
  });

  // RED WHEN: a list is made up for saved keys that name no company, or whose list does not read.
  it('lists none when the saved keys name none, or hold something that is not a list', () => {
    signIn('usr_a');
    for (const paidBy of [undefined, [], 'not a list', { 0: ACME }]) {
      takeTheRead(readNaming('holder_a', paidBy), true, 1);
      expect(companiesThatPayYou(), JSON.stringify(paidBy)).toEqual([]);
    }
  });

  // RED WHEN: a list is shown to nobody, or before the wallet has read the saved keys in this tab.
  it('lists none with nobody signed in, and none until the wallet has read the saved keys', () => {
    takeTheRead(readNaming('holder_a', [ACME]), true, 1);
    expect(companiesThatPayYou()).toEqual([]);
    signIn('usr_a');
    expect(companiesThatPayYou()).toEqual([]);
    /* What an action left, in a tab the wallet has not read for, is not that read. */
    takeWhatTheActionLeft({ of: 'done', steps: 1, keys: readNaming('holder_a', [GLOBEX]) }, null);
    expect(companiesThatPayYou()).toEqual([]);
    takeTheRead(readNaming('holder_a', [ACME]), true, 1);
    expect(companiesThatPayYou()).toEqual([ACME]);
  });

  // RED WHEN: a sign-in or a sign-out leaves the last person's companies on the page.
  it("never shows the last person's companies to the next one", () => {
    signIn('usr_a');
    takeTheRead(readNaming('holder_a', [ACME]), true, 1);
    signIn('usr_b');
    expect(companiesThatPayYou()).toEqual([]);
    takeTheRead(readNaming('holder_b', [GLOBEX]), true, 1);
    expect(companiesThatPayYou()).toEqual([GLOBEX]);
    forgetLocally();
    expect(companiesThatPayYou()).toEqual([]);
  });
});
