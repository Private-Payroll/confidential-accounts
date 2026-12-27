// @vitest-environment jsdom
/** The screen that gives a site the key to read a company's records, which nobody can watch or take back. It is worded in what
 * the browser observed, and a name the site chose for itself is never the largest thing on it. */
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { Buffer as PolyfillBuffer } from 'buffer/';
import { identityFromWords, secretFromWords } from 'midnight-identity/keys/derivation';
import { NETWORK } from 'midnight-identity/network';
import { fromBase64Url, toBase64Url } from 'midnight-identity/passkey/bytes';
import { EMAIL, GIVEN_NAME, REGISTRY } from 'midnight-identity/profile/attributes';
import type { ChannelWindow } from 'midnight-identity/profile/channel';
import { type AccountAddress, readAccountAddress, readCompanyLabel } from 'midnight-identity/profile/company-label';
import { companyFingerprint } from 'midnight-identity/profile/fingerprint';
import { emptyProfile, grantTo, originsFor, releasesOf, selfAssert } from 'midnight-identity/profile/model';
import type { KeyringRequest, UnlockRequest } from 'midnight-identity/profile/request';
import { parseAsk } from 'midnight-identity/profile/request';
import { load, save } from 'midnight-identity/profile/store';
import type { KeyringRelease, UnlockRelease } from 'midnight-identity/profile/unlock';
import {
  HELD_ADDRESS_SLOTS,
  keyringKeyFor,
  listHolds,
  readRelease,
  releaseFor,
  unlockKeyFor
} from 'midnight-identity/profile/unlock';
import { sealKeyring } from 'vaults-web-shared/keyring-blob.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ownedAddressFor } from '../accounts/owned-address.js';
import { unshieldedAddressFor } from '../chain/unshielded.js';
import { INDEXER_HTTP_URL, INDEXER_WS_URL } from '../config.js';
import type * as ReadForThePage from '../keyring/read-for-the-page.js';
import { keyringSealKeyFor } from '../keyring/seal-key.js';
import { rememberSignIn, walletSignedInTo } from '../lib/signed-in-here.js';
import { act, cleanup, fireEvent, render, screen } from '../testing/render.js';
import type { Posted, WatchedOpener } from '../testing/settled-channel.js';
import { afterTheAnswer, settled, watchedOpener } from '../testing/settled-channel.js';
import type { WatchedPort } from '../testing/settled-store.js';
import { afterWrites, watchedStore } from '../testing/settled-store.js';
import { Approve } from './approve.js';
import type { LabelReader } from './company-on-chain.js';

type SeatRead = NonNullable<ReturnType<typeof ReadForThePage.keysReadForThePage>>['read']['seats'][string];

/* A keyring read that carries a whole seat, by value, when a test plants one: the answer built with it is not given. */
const plant = vi.hoisted(() => ({ seat: null as SeatRead | null }));
vi.mock('../keyring/read-for-the-page.js', async (importOriginal) => {
  const real = await importOriginal<typeof ReadForThePage>();
  return {
    ...real,
    keysReadForThePage: (...args: Parameters<typeof real.keysReadForThePage>) => {
      const here = real.keysReadForThePage(...args);
      if (plant.seat === null || here === null) return here;
      return { ...here, read: { ...here.read, seats: { ...here.read.seats, acc_P: plant.seat } } };
    }
  };
});

Reflect.set(globalThis, 'Buffer', PolyfillBuffer);

const NOW = 1_755_000_000_000;
const identity = identityFromWords(TEST_MNEMONIC);
const SECRET = secretFromWords(TEST_MNEMONIC);
const ORIGIN = 'https://payroll-a.example';
const OTHER = 'https://payroll-b.example';
/* Two companies by their labels, and the accounts that carry them on the chain. */
const CO_A = readCompanyLabel('co_7a1e2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f8')!;
const CO_B = readCompanyLabel('co_54ef954a25aefff8e1675af10a852ef29d5de5c63a51b64b978bf7bd0eaeca4e')!;
const ACCOUNT_A = readAccountAddress('dbe119a304f8e7ea882353435c1d536cf2faf4298236a9aae77670e750af65c8')!;
const ACCOUNT_B = readAccountAddress('0b1c2d3e4f5061728394a5b6c7d8e9f00b1c2d3e4f5061728394a5b6c7d8e9f0')!;
const accountOf = (company: unknown): AccountAddress | undefined =>
  company === CO_A ? ACCOUNT_A : company === CO_B ? ACCOUNT_B : undefined;
/* The chain, as this wallet reads it: each account carries its own company's label. */
const chain: LabelReader = async (account) =>
  account === ACCOUNT_A
    ? { of: 'carries', label: CO_A }
    : account === ACCOUNT_B
      ? { of: 'carries', label: CO_B }
      : { of: 'no-account' };

let port: WatchedPort;
beforeEach(() => {
  port = watchedStore();
});
afterEach(() => {
  cleanup();
});

/** An unlock on the wire — no `wants`, no `origin`, one `company`. */
const unlock = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  schema: 'midnight-identity/disclosure-request/v1',
  kind: 'unlock',
  requester: { name: 'Payroll A', rdns: 'example.payroll-a' },
  purpose: 'So we can show you your payslips.',
  company: CO_A,
  /* The account that carries whichever company the ask names, unless the test names one itself. */
  account: accountOf('company' in over ? over['company'] : CO_A),
  nonce: 'n1',
  expiresAt: NOW + 600_000,
  ...over
});

/** What `open` hands back: the messages, and a way to AWAIT the next one. */
interface Opened {
  readonly sent: Posted[];
  /** Resolves when the answer has crossed AND the screen has caught up. */
  answered(): Promise<Posted>;
}

const open = (data: unknown = unlock(), origin = ORIGIN): Opened => {
  /* `postMessage` is the moment the answer crosses, so it is what resolves the wait: no interval, nothing to lose a race to. */
  const opener: WatchedOpener = watchedOpener();
  const { sent } = opener;
  const handlers: ((event: MessageEvent) => void)[] = [];
  const view: ChannelWindow = {
    opener: opener as ChannelWindow['opener'],
    addEventListener: (_t, h) => {
      handlers.push(h);
    },
    removeEventListener: () => {
      /* torn down by cleanup */
    }
  };
  render(
    <Approve
      identity={identity}
      secret={SECRET}
      port={port}
      view={view}
      now={() => NOW}
      readLabel={chain}
      embedder={origin}
    />
  );
  for (const h of handlers) {
    h(Object.defineProperty(new MessageEvent('message', { origin, data }), 'source', { value: opener }));
  }
  return { sent, answered: () => afterTheAnswer(opener) };
};

const someone = async (): Promise<string[]> => {
  let profile = selfAssert(emptyProfile(NOW), REGISTRY, GIVEN_NAME, 'Sarah', 'legal', NOW);
  profile = selfAssert(profile, REGISTRY, EMAIL, 'sarah@work.example', 'work', NOW);
  await save(port, identity, profile);
  return profile.held.map((h) => h.id);
};

const hex = (bytes: Uint8Array): string => PolyfillBuffer.from(bytes).toString('hex');
const unlockAsk = (raw: unknown, origin = ORIGIN): UnlockRequest => {
  const ask = parseAsk(raw, origin, NOW);
  if (ask.kind !== 'unlock') throw new Error('that is no unlock ask');
  return ask;
};
const keyringAsk = (raw: unknown, origin = ORIGIN): KeyringRequest => {
  const ask = parseAsk(raw, origin, NOW);
  if (ask.kind !== 'keyring') throw new Error('that is no keyring ask');
  return ask;
};

/** What the key for a COMPANY actually is. Pinned INDEPENDENTLY — against
 * `@scure/bip32` rather than against this module — in `accounts/unlock.test.ts`. */
const keyFor = (company: string, origin = ORIGIN): string =>
  hex(unlockKeyFor(identity, unlockAsk(unlock({ company }), origin)));

const schemaOf = (message: unknown): unknown =>
  typeof message === 'object' && message !== null ? Reflect.get(message, 'schema') : undefined;
const carriesKey = ({ message }: { message: unknown }): boolean =>
  typeof message === 'object' && message !== null && 'key' in message;
const isUnlockRelease = (message: unknown): message is UnlockRelease =>
  schemaOf(message) === 'midnight-identity/unlock-release/v1';
const isKeyringRelease = (message: unknown): message is KeyringRelease =>
  schemaOf(message) === 'midnight-identity/keyring-release/v1';
/** The unlock's answer, the last thing sent. */
const releaseFrom = (sent: readonly { message: unknown }[]): UnlockRelease => {
  const message = sent.at(-1)?.message;
  if (!isUnlockRelease(message)) throw new Error('the last message is no unlock release');
  return message;
};
/** The keyring's answer, sent after the ready ping. */
const keyringReleaseFrom = (sent: readonly { message: unknown }[]): KeyringRelease => {
  const message = sent[1]?.message;
  if (!isKeyringRelease(message)) throw new Error('the second message is no keyring release');
  return message;
};

/* Nothing here waits against a clock: `answered` is resolved by the message that carries the answer, and `settle` turns the
 * event loop a fixed number of times, so a loaded machine makes a test slower and never red. */

/** The button is written in the OBSERVED origin's words, so the label follows it. */
const giveTo = (origin = ORIGIN): string => `Give ${origin} the key`;

/** Lets everything pending run. The screen renders when the ask arrives, before the sealed profile has loaded, so a question
 * asked at once would miss an answer sent when the profile lands. */
const settle = (): Promise<void> => settled(20);

/** What the screen says once everything pending has had its turn, asked once and not polled for. */
const saying = async (text: string): Promise<HTMLElement> => {
  await settle();
  return screen.getByText(text);
};

/** Waits for the release to be written, which the screen does not wait for before it says it is done, then checks that a
 * release is what was written. */
const remembered = async (pressed: { written: () => Promise<void> }): Promise<void> => {
  await pressed.written();
  const opened = await load(port, identity);
  if (opened.of !== 'profile') {
    throw new Error('the sealed profile did not open after the key was given.');
  }
  if (releasesOf(opened.profile).length === 0) {
    throw new Error(
      'the write landed and it carried no release. That is the defect, not a wait that ' + 'needed longer.'
    );
  }
};

/** Presses the button once the screen can answer it: a press before the sealed profile has loaded does nothing, and nothing
 * makes it again. */
const press = async (channel: Opened, origin = ORIGIN) => {
  await saying('Who is asking');
  await settle();
  /* Counted before the click: the write is not waited for by the answer, since a key that has gone cannot be un-given. */
  const written = afterWrites(port);
  /* The keyring's button says what the page is let do with what it reads; an unlock's says it gives the key. */
  const keyringButton = document.querySelector('[data-approve][data-keyring]');
  fireEvent.click(keyringButton ?? screen.getByText(giveTo(origin)));
  /* The answer is a signature worked out here, the one slow step, so the wait ends when it crosses and not at a time. */
  await channel.answered();
  return Object.assign(channel.sent, { written });
};

/** How big a thing is, by the place of its size token in the design system's ladder; a heading has none and is the largest. */
const SCALE = ['text-xs', 'text-sm', 'text-base', 'text-lg', 'text-xl', 'text-2xl'];
const sizeOf = (selector: string): number => {
  const element = document.querySelector(selector);
  if (element === null) throw new Error(`nothing matched ${selector}`);
  if (element.tagName === 'H1') return SCALE.length;
  const token = [...element.classList].find((c) => SCALE.includes(c));
  if (token === undefined) {
    throw new Error(`${selector} carries no size token, so its size cannot be checked`);
  }
  return SCALE.indexOf(token);
};

describe('THE SCREEN IS WRITTEN IN WHAT WAS OBSERVED, NOT IN WHAT WAS CLAIMED', () => {
  it('THE HEADLINE IS THE OBSERVED ORIGIN, AND THE NAME IS NOT IN IT', async () => {
    /* RED WHEN: the headline or the button is built from the name the page chose for itself. */
    await someone();
    open();
    await saying('Who is asking');
    const headline = document.querySelector('[data-headline]')?.textContent ?? '';
    expect(headline).toContain(ORIGIN);
    expect(headline).not.toContain('Payroll A');
    /* And the button a person actually presses, which the rule names too. */
    expect(screen.getByText(giveTo())).toBeTruthy();
    expect(document.querySelector('[data-approve]')?.textContent).not.toContain('Payroll A');
  });

  it('A PAGE CALLING ITSELF SOMEBODY ELSE IS DESCRIBED BY WHERE IT CAME FROM', async () => {
    /* The abused case from `w2-unlock-dark-second-site.png`, made into a test:
     * served from B, calling itself Payroll A. The wallet's own voice says B. */
    await someone();
    open(unlock({ requester: { name: 'Payroll A', rdns: 'example.payroll-a' } }), OTHER);
    await saying('Who is asking');
    expect(document.querySelector('[data-headline]')?.textContent).toContain(OTHER);
    expect(document.querySelector('[data-headline]')?.textContent).not.toContain('Payroll A');
    expect(document.querySelector('[data-observed-origin]')?.textContent).toBe(OTHER);
    /* The name is still shown — it is what a person recognises — as a claim. */
    expect(document.querySelector('[data-requester-name]')?.textContent).toBe('Payroll A');
  });

  it('NEITHER FACT IS SMALLER THAN THE NAME THE SITE CHOSE FOR ITSELF', async () => {
    await someone();
    open();
    await saying('Who is asking');
    const claim = sizeOf('[data-requester-name]');
    expect(sizeOf('[data-observed-origin]')).toBeGreaterThanOrEqual(claim);
    expect(sizeOf('[data-company-fingerprint]')).toBeGreaterThanOrEqual(claim);
    /* And the largest thing on the page is a fact rather than a claim. */
    expect(sizeOf('[data-headline]')).toBeGreaterThan(claim);
  });

  it('THE COMPANY IS SHOWN WHOLE, and beside the origin rather than instead of it', async () => {
    /* A selector narrower than the thing it selects can be ground, and an
     * address SHOWN narrower than it is, is the same mistake at the person. */
    await someone();
    open();
    await saying('Who is asking');
    expect(document.querySelector('[data-company-label]')?.textContent).toBe(CO_A);
    expect(document.querySelector('[data-company-account]')?.textContent).toBe(ACCOUNT_A);
    expect(document.querySelector('[data-observed-origin]')?.textContent).toBe(ORIGIN);
    expect(document.body.textContent).toContain('This wallet cannot check that the company belongs to the page asking');
  });

  it('THE COMPANY IS ALSO SHOWN AS SOMETHING A PERSON COULD READ DOWN A PHONE', async () => {
    /* RED WHEN: the company is shown only as sixty-four characters, which nobody can recognise or read down a phone. */
    await someone();
    open();
    await saying('Who is asking');
    const shown = document.querySelector('[data-company-fingerprint]')?.textContent ?? '';
    /* RED WHEN: the fingerprint is of anything but the label and the account together. */
    expect(shown).toBe(companyFingerprint(CO_A, ACCOUNT_A));
    expect(shown).toBe('R4MM-514E-E550-1PKT-X0W3');
    /* The label and the account are still on the screen: the fingerprint
     * stands for them and does not replace the facts. */
    expect(document.querySelector('[data-company-label]')?.textContent).toBe(CO_A);
    expect(document.querySelector('[data-company-account]')?.textContent).toBe(ACCOUNT_A);
    /* **AND IT IS BIGGER THAN THE THINGS IT STANDS FOR**, because it is what a
     * person is actually being asked to compare. */
    expect(sizeOf('[data-company-fingerprint]')).toBeGreaterThan(sizeOf('[data-company-label]'));
    /* Compared with one source, the person who invited you, and never "the company". */
    expect(document.querySelector('[data-compare-with]')?.textContent).toContain(
      'Check every character, not only the ends, against the fingerprint the person who invited you to this company gave you themselves'
    );
    expect(document.body.textContent).not.toMatch(/ask the company for its fingerprint/i);
  });

  it('A DIFFERENT COMPANY SHOWS A DIFFERENT FINGERPRINT, AND ONE THAT IS NOT NEARBY', async () => {
    /* The reason it is worth showing: it must not be true that two companies
     * a person could confuse render two fingerprints a person could confuse. */
    await someone();
    open(unlock({ company: CO_B }));
    await saying('Who is asking');
    const shown = document.querySelector('[data-company-fingerprint]')?.textContent ?? '';
    expect(shown).toBe(companyFingerprint(CO_B, ACCOUNT_B));
    expect(shown).not.toBe(companyFingerprint(CO_A, ACCOUNT_A));
  });

  it('A LABEL ON AN ACCOUNT THAT DOES NOT CARRY IT GIVES NOTHING, AND SHOWS NO FINGERPRINT', async () => {
    /* RED WHEN: the unlock screen gives a key before the account is found to carry the label. */
    await someone();
    const channel = open(unlock({ company: CO_A, account: ACCOUNT_B }));
    await saying('Who is asking');
    await settled(5);
    expect(document.querySelector('[data-company-check="another-company"]')).not.toBeNull();
    expect(document.querySelector('[data-company-fingerprint]')).toBeNull();
    const give = document.querySelector<HTMLButtonElement>('[data-unlock]')!;
    expect(give.disabled).toBe(true);
    fireEvent.click(give);
    await settled(5);
    expect(channel.sent.filter((m) => isUnlockRelease(m.message))).toEqual([]);
  });

  it('AN UNLOCK THAT NAMES NO ACCOUNT GIVES NOTHING: there is nothing to check the label against', async () => {
    /* RED WHEN: a page can skip the check by leaving the account out. */
    await someone();
    const { account: _gone, ...noAccount } = unlock();
    open(noAccount);
    await saying('Who is asking');
    await settled(5);
    expect(document.querySelector('[data-company-check="no-account-yet"]')).not.toBeNull();
    expect(document.querySelector('[data-company-fingerprint]')).toBeNull();
    expect(document.querySelector<HTMLButtonElement>('[data-unlock]')!.disabled).toBe(true);
  });

  it('THE FINGERPRINT IS ON THE WARNING AND IN THE SENTENCE AFTERWARDS TOO', async () => {
    /* The sentence afterwards and the warning show the code, and keep the sixty-four characters out of the sentence. */
    await someone();
    const first = open();
    const pressed = await press(first);
    await saying('They have the key');
    await remembered(pressed);
    /* THE SENTENCE AFTERWARDS: the fingerprint is IN the sentence and the
     * sixty-four characters are on a line of their own beneath it. */
    expect(document.querySelector('[data-given-fingerprint]')?.textContent).toBe(companyFingerprint(CO_A, ACCOUNT_A));
    const sentence = document.querySelector('.lede')?.textContent ?? '';
    expect(sentence).toContain(companyFingerprint(CO_A, ACCOUNT_A));
    expect(sentence).not.toContain(ACCOUNT_A);
    cleanup();

    /* THE WARNING. */
    open(unlock({ nonce: 'n2' }), OTHER);
    await saying('Who is asking');
    expect(document.querySelector('[data-warning-fingerprint]')?.textContent).toBe(companyFingerprint(CO_A, ACCOUNT_A));
  });

  it('THE FINGERPRINT IS NEVER AN INPUT TO THE KEY, WHATEVER THE SCREEN SHOWS', async () => {
    /* RED WHEN: the key that crosses is worked out from the code on the screen, which holds a hundred bits, and not from the whole
     * label. */
    await someone();
    const channel = open();
    const { sent } = channel;
    await press(channel);
    await saying('They have the key');
    const release = releaseFrom(sent);
    expect(hex(fromBase64Url(release.key))).toBe(keyFor(CO_A));
    /* And the fingerprint is on no wire: it is a rendering, and the other
     * side computes its own from the address it already has. */
    expect(JSON.stringify(release)).not.toContain(companyFingerprint(CO_A, ACCOUNT_A));
    expect(release.company).toBe(CO_A);
  });

  it('an unlock naming no company never reaches the button', async () => {
    await someone();
    const { company, ...withoutCompany } = unlock();
    expect(company).toBe(CO_A);
    open(withoutCompany);
    await saying('This request was refused before you saw it');
    expect(document.querySelector('[data-approve]')).toBeNull();
  });
});

describe('THE SCREEN SAYS WHAT THEY WILL BE ABLE TO DO, NOT THAT A KEY MOVES', () => {
  it('asks one question about reading, and lists no attributes at all', async () => {
    await someone();
    open();
    await saying('Who is asking');
    expect(document.querySelector('[data-unlock-question]')?.textContent).toContain(
      `Do you want ${ORIGIN} to be able to open the records this company keeps`
    );
    expect(document.querySelectorAll('[data-row]')).toHaveLength(0);
    expect(screen.getByText(giveTo())).toBeTruthy();
  });

  it('SAYS, IN THE RULED WORDS, THAT THE PAGE CAN CHECK A PAYSLIP WAS PAID TO ONE OF YOUR WALLETS', async () => {
    await someone();
    open();
    await saying('Who is asking');
    /* RED WHEN the line is missing or changed by a word: the answer carries more than the key, unsaid. */
    expect(document.querySelector('[data-unlock-held-addresses]')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'It also lets this page check whether a payslip was paid to one of your wallets. ' +
        'It does not tell the page any of your addresses.'
    );
  });

  it('says the three things a person needs: what it is, how long, and that it stays given', async () => {
    await someone();
    open();
    await saying('Who is asking');
    const words = document.body.textContent ?? '';
    /* WHAT: the ability to read, not a fact about them. */
    expect(words).toContain('This is not a fact about you. It is the ability to read.');
    /* FOR HOW LONG: the honest answer rather than "until you say stop". */
    expect(words).toContain('nothing stops them keeping their own copy');
    /* AND IT DOES NOT COME BACK. */
    expect(words).toContain('nothing can take back a key');
    /* NEVER THE MECHANISM: not "release a key". */
    for (const jargon of ['release', 'derive', 'hkdf', 'seed', 'secret key']) {
      expect(words.toLowerCase(), jargon).not.toContain(jargon);
    }
  });

  it('THE ORIGIN IS SHOWN AS THE BROWSER’S, beside the name they chose for themselves', async () => {
    await someone();
    open();
    await saying('Who is asking');
    expect(document.querySelector('[data-requester-name]')?.textContent).toBe('Payroll A');
    expect(document.querySelector('[data-requester-origin]')?.textContent).toBe(ORIGIN);
    expect(document.body.textContent).toContain('Your browser told this wallet that');
  });

  it('OFFERS NO WALLET PICKER, and says the key belongs to the company', async () => {
    /* RED WHEN: the screen offers a wallet to pick, as if each had a key of its own: one could only be found again if the choice
     * were remembered. */
    await someone();
    open();
    await saying('Who is asking');
    expect(document.querySelector('#approve-subwallet')).toBeNull();
    expect(document.querySelectorAll('select')).toHaveLength(0);
    expect(document.querySelector('[data-address]')).toBeNull();
    const said = document.querySelector('[data-not-per-wallet]')?.textContent ?? '';
    expect(said).toContain('the same key again if you ever have to rebuild this wallet');
    expect(said).toContain('somewhere that is not this website');
  });

  it('an unlock that also carries attributes never reaches the button', async () => {
    await someone();
    open(unlock({ wants: [{ attribute: GIVEN_NAME, required: true }] }));
    await saying('This request was refused before you saw it');
    expect(document.querySelector('[data-approve]')).toBeNull();
  });
});

describe('THE WALLET REMEMBERS WHICH HOST ASKED FOR WHICH COMPANY, AND WARNS', () => {
  it('SAYS NOTHING THE FIRST TIME A COMPANY IS SEEN', async () => {
    await someone();
    open();
    await saying('Who is asking');
    expect(document.querySelector('[data-seen-elsewhere]')).toBeNull();
    expect(document.querySelector('[data-approve]')).not.toBeNull();
  });

  it('AND SAYS SO, BEFORE THE BUTTON, WHEN THE SAME COMPANY ARRIVES FROM A NEW HOST', async () => {
    await someone();
    /* Given once, at A. */
    const first = open();
    const pressed = await press(first);
    await saying('They have the key');
    await remembered(pressed);
    cleanup();

    /* Asked again, for the same company, from B. */
    open(unlock({ nonce: 'n2' }), OTHER);
    await saying('Who is asking');
    /* The warning is worked out from the profile, which arrives after the ask does. */
    await settle();
    const warning = document.querySelector('[data-seen-elsewhere]')?.textContent ?? '';
    expect(warning).toContain(ORIGIN);
    expect(warning).toContain(OTHER);
    /* **IT WARNS AND NEVER REFUSES.** A company legitimately moves host —
     * that is the point of the whole round. The person decides. */
    expect(screen.getByText(giveTo(OTHER))).toBeTruthy();
    /* And the warning stands above the button a person is about to press. */
    const order = document.body.textContent ?? '';
    expect(order.indexOf('given this company’s key to a different page')).toBeLessThan(order.indexOf(giveTo(OTHER)));
  });

  it('A KNOWN COMPANY FROM A NEW HOST IS WARNED AND NEVER REFUSED — SAID DIRECTLY', async () => {
    /* RED WHEN: a known company from a new host is refused. Asked here at once, since elsewhere it would show only as a wait that
     * never ends. */
    await someone();
    const first = open();
    const pressed = await press(first);
    await saying('They have the key');
    await remembered(pressed);
    cleanup();

    open(unlock({ nonce: 'n2' }), OTHER);
    await saying('Who is asking');
    await settle();

    /* WARNED. */
    expect(document.querySelector('[data-seen-elsewhere]')).not.toBeNull();
    /* AND NOT REFUSED — every way this screen has of refusing. */
    const button = document.querySelector<HTMLButtonElement>('[data-approve]');
    expect(button).not.toBeNull();
    expect(button!.disabled).toBe(false);
    expect(button!.getAttribute('aria-disabled')).toBeNull();
    expect(button!.textContent).toBe(giveTo(OTHER));
    expect(screen.queryByText('This request was refused before you saw it')).toBeNull();
    expect(document.querySelector('[data-decline]')).not.toBeNull();
  });

  it('a DIFFERENT company from the same host is ordinary and says nothing', async () => {
    await someone();
    const first = open();
    const pressed = await press(first);
    await saying('They have the key');
    await remembered(pressed);
    cleanup();

    open(unlock({ company: CO_B, nonce: 'n2' }));
    await saying('Who is asking');
    expect(document.querySelector('[data-seen-elsewhere]')).toBeNull();
  });

  it('THE REMEMBERED LIST IS NEVER AN INPUT: the second host gets the SAME key', async () => {
    /* RED WHEN: a remembered pair reaches the derivation, so a wallet with another history gives another key and stops opening
     * the company's records. */
    await someone();
    const first = open();
    const pressed = await press(first);
    const atA = releaseFrom(first.sent);
    await saying('They have the key');
    await remembered(pressed);
    cleanup();

    const second = open(unlock({ nonce: 'n2' }), OTHER);
    await press(second, OTHER);
    const atB = releaseFrom(second.sent);

    expect(hex(fromBase64Url(atB.key))).toBe(hex(fromBase64Url(atA.key)));
    expect(hex(fromBase64Url(atB.key))).toBe(keyFor(CO_A));
    expect(atB.origin).toBe(OTHER);
    expect(atB.company).toBe(CO_A);
  });
});

describe('NO SILENT UNLOCK, EVER', () => {
  it('NOTHING IS ANSWERED UNTIL A PERSON PRESSES SOMETHING', async () => {
    await someone();
    const { sent } = open();
    await saying('Who is asking');
    /* EVERY PENDING PROMISE IS GIVEN ITS TURN FIRST — see `settle`. */
    await settle();
    expect(screen.getByText(giveTo())).toBeTruthy();
    /* The only thing that has crossed is the ready ping. */
    expect(sent).toHaveLength(1);
    expect(sent[0]!.message).toMatchObject({ schema: 'midnight-identity/wallet-ready/v1' });
  });

  it('AND A REMEMBERED GRANT DOES NOT SKIP THE PRESS — there is nothing to pre-tick', async () => {
    /* A site that could obtain a key without a person present is a site that
     * can read a company whenever it likes. */
    const ids = await someone();
    const opened = await load(port, identity);
    if (opened.of !== 'profile') throw new Error('unreachable');
    await save(
      port,
      identity,
      grantTo(opened.profile, { origin: ORIGIN, name: 'Payroll A', rdns: 'example.payroll-a' }, 0, ids, NOW)
    );

    const { sent } = open();
    await saying('Who is asking');
    await settle();
    expect(sent).toHaveLength(1);
    expect(document.querySelectorAll('input')).toHaveLength(0);
    expect(document.querySelector('[data-approve]')).not.toBeNull();
  });

  it('declining says only that it was declined, at the observed origin', async () => {
    await someone();
    const { sent } = open();
    await saying('Who is asking');
    fireEvent.click(screen.getByText('Do not give a key'));
    const answer = sent[sent.length - 1]!;
    expect(answer.message).toEqual({
      schema: 'midnight-identity/disclosure-refused/v1',
      reason: 'declined'
    });
    expect(answer.target).toBe(ORIGIN);
    expect(JSON.stringify(answer.message)).not.toContain(keyFor(CO_A));
  });
});

describe('WHAT CROSSES BACK, AND WHICH KEY IT IS', () => {
  it('the key for the NAMED company, to the observed origin, and nowhere else', async () => {
    await someone();
    const sent = await press(open());
    const answer = sent[sent.length - 1]!;
    expect(answer.target).toBe(ORIGIN);
    const read = readRelease(answer.message, {
      atOrigin: ORIGIN,
      expectingNonce: 'n1',
      forCompany: CO_A,
      forAccount: ACCOUNT_A
    });
    expect(read.ok).toBe(true);
    expect(read.ok && hex(read.key)).toBe(keyFor(CO_A));
    /* RED WHEN: the release leaves out where this wallet reads the chain, or names an indexer it does not read. */
    expect(read.ok && read.indexer).toEqual({ indexerUri: INDEXER_HTTP_URL, indexerWsUri: INDEXER_WS_URL });
    /* Which receiving addresses this wallet holds, as digests under the page's nonce, for every account it offers.
     * RED WHEN: no list is sent, or one without the wallet's own main and last subwallet addresses. */
    const held = read.ok ? read.held : null;
    expect(held).toHaveLength(HELD_ADDRESS_SLOTS);
    const scope = { nonce: 'n1', origin: ORIGIN, company: CO_A };
    expect(listHolds(held!, scope, ownedAddressFor(identity, 0, {}, NETWORK).address.bech32)).toBe(true);
    expect(listHolds(held!, scope, ownedAddressFor(identity, 11, {}, NETWORK).address.bech32)).toBe(true);
    /* RED WHEN an address, rather than its digest, crosses back. */
    expect(JSON.stringify(answer.message)).not.toContain('shield-addr');
  });

  it('A REQUEST CALLING ITSELF SOMEBODY ELSE STILL GETS THE KEY FOR WHAT IT NAMED', async () => {
    /* The company and not the name decides the key, and where the browser saw the page decides where it goes. */
    await someone();
    const channel = open(unlock({ requester: { name: 'Payroll A', rdns: 'example.payroll-b' } }), ORIGIN);
    const { sent } = channel;
    await press(channel);
    const released = releaseFrom(sent);
    expect(hex(fromBase64Url(released.key))).toBe(keyFor(CO_A));
    expect(hex(fromBase64Url(released.key))).not.toBe(keyFor(CO_B));
    expect(released.origin).toBe(ORIGIN);
    expect(released.company).toBe(CO_A);
  });

  it('and a second company from the same page gets a different key', async () => {
    await someone();
    const channel = open(unlock({ company: CO_B }));
    const { sent } = channel;
    await press(channel);
    expect(hex(fromBase64Url(releaseFrom(sent).key))).toBe(keyFor(CO_B));
    expect(hex(fromBase64Url(releaseFrom(sent).key))).not.toBe(keyFor(CO_A));
  });
});

describe('WHAT IS RECORDED, AND WHAT MUST NOT BE', () => {
  it('records that a key was given, to which origin, for which company, and when', async () => {
    await someone();
    const pressed = await press(open());
    await saying('They have the key');
    /* The write is awaited, then the record is read once, so a wrong record says which field is wrong. */
    await pressed.written();
    const opened = await load(port, identity);
    if (opened.of !== 'profile') throw new Error('the sealed profile did not open');
    const releases = releasesOf(opened.profile);
    expect(releases).toHaveLength(1);
    expect(releases[0]!.recipient.origin).toBe(ORIGIN);
    expect(releases[0]!.company).toBe(CO_A);
    expect(releases[0]!.at).toBe(NOW);
    expect(releases[0]!.nonce).toBe('n1');
    expect(originsFor(opened.profile, CO_A, ACCOUNT_A)).toEqual([ORIGIN]);
  });

  it('AND IT IS NOT WRITTEN AS A DISCLOSURE THAT SENT NOTHING', async () => {
    /* The finding, one kind further along: a release is a different event and
     * must not wear a disclosure's words. It also touches no grant. */
    const ids = await someone();
    const opened = await load(port, identity);
    if (opened.of !== 'profile') throw new Error('unreachable');
    await save(
      port,
      identity,
      grantTo(opened.profile, { origin: ORIGIN, name: 'Payroll A', rdns: 'example.payroll-a' }, 0, ids, NOW)
    );

    const pressed = await press(open());
    await saying('They have the key');
    await pressed.written();
    const after = await load(port, identity);
    if (after.of !== 'profile') throw new Error('the sealed profile did not open');
    /* The release landed — the positive control for everything below, which is
     * all absences and would pass against a store nothing ever reached. */
    expect(releasesOf(after.profile)).toHaveLength(1);
    const grant = after.profile.grants.find((g) => g.subwallet === 0);
    expect(grant?.disclosures ?? []).toEqual([]);
    /* And the grant it already had is exactly as it was. */
    expect([...(grant?.values ?? [])].sort()).toEqual([...ids].sort());
  });

  it('THE KEY IS ON NO SCREEN, IN NO RECORD, IN NO STORE AND IN NO URL', async () => {
    /* RED WHEN: the key, its bytes or its first eight characters are on a screen, in the store or in an address. */
    await someone();
    const channel = open();
    const { sent } = channel;
    const before = document.body.outerHTML;
    const pressed = await press(channel);
    await saying('They have the key');
    const key = releaseFrom(sent).key;
    const raw = hex(fromBase64Url(key));

    for (const [where, text] of [
      ['the screen before the press', before],
      ['the screen after the press', document.body.outerHTML],
      ['the window location', window.location.href],
      ['the raw store', port.all()]
    ] as const) {
      expect(text.includes(key), `the key is in ${where}`).toBe(false);
      expect(text.includes(key.slice(0, 8)), `part of the key is in ${where}`).toBe(false);
      expect(text.includes(raw), `the key’s bytes are in ${where}`).toBe(false);
    }

    /* The write is not waited for by the answer, and what the store is read for below is an absence. */
    await pressed.written();
    const opened = await load(port, identity);
    if (opened.of !== 'profile') throw new Error('unreachable');
    const stored = JSON.stringify(opened.profile);
    expect(stored.includes(key)).toBe(false);
    expect(stored.includes(key.slice(0, 8))).toBe(false);
    expect(stored.includes(raw)).toBe(false);
    /* The company address IS on the screen and IS in the record, on purpose:
     * it is a public identifier, and it is what the warning is computed from. */
    expect(document.body.outerHTML.includes(CO_A)).toBe(true);
    expect(stored.includes(CO_A)).toBe(true);
  });

  it('and it says so afterwards without offering a leash it does not hold', async () => {
    await someone();
    await press(open());
    await saying('They have the key');
    const said = document.querySelector('[data-key-given]')?.textContent ?? '';
    /* The sentence afterwards is written in what was observed too. */
    expect(said).toContain(ORIGIN);
    expect(said).toContain(CO_A);
    expect(said).not.toContain('Payroll A');
    expect(document.body.textContent).toContain('Nothing takes back a key that has gone');
    for (const control of [...document.querySelectorAll('button, a')]) {
      const words = (control.textContent ?? '').toLowerCase();
      for (const forbidden of ['revoke', 'unshare', 'withdraw', 'take back', 'recall']) {
        expect(words).not.toContain(forbidden);
      }
    }
  });
});

describe('THE KEYS SAVED FOR YOU AT A SITE - given only by the wallet that signed in there', () => {
  /* The keys a person's payments are approved with, at one site, are sealed under one key made for them there, so the screen
   * names the page as the browser saw it and gives only from the wallet that signed in. */
  const PERSON = 'usr_AbCdEf123456';
  /* Well shaped, and not the address of any account this wallet has. */
  const NOT_HELD = 'mn_addr_test1qqqqqqqqqqqqqqqqqqqq';
  /* Subwallet 1 lives at account 2. */
  const SLOT_ACCOUNT = 2;
  const mine = (): string => unshieldedAddressFor(identity, SLOT_ACCOUNT);

  /** A keyring ask on the wire: a person, and optionally the signed-in address and a company. */
  const keyring = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    schema: 'midnight-identity/disclosure-request/v1',
    kind: 'keyring',
    requester: { name: 'Payroll A', rdns: 'example.payroll-a' },
    purpose: 'So the keys saved for you here can be opened.',
    person: PERSON,
    nonce: 'k1',
    expiresAt: NOW + 600_000,
    ...over
  });

  const keyringKeyOf = (ask: Record<string, unknown>, origin = ORIGIN): string =>
    toBase64Url(keyringKeyFor(identity, keyringAsk(ask, origin)));

  const giveButton = (): HTMLButtonElement => {
    const button = document.querySelector<HTMLButtonElement>('[data-approve][data-keyring]');
    if (button === null) throw new Error('the keyring screen has no Give button');
    return button;
  };

  /** Calls the button's own handler even while it is disabled, to check the refusal that stands behind it. */
  const invokeHandlerAnyway = (element: Element): void => {
    const name = Object.keys(element).find((k) => k.startsWith('__reactProps$'));
    if (name === undefined) throw new Error('the button carries no rendered props to call');
    const onClick: unknown = Reflect.get(Object(Reflect.get(element, name)), 'onClick');
    if (typeof onClick !== 'function') throw new Error('the button has no click handler');
    act(() => {
      onClick();
    });
  };

  const everythingInLocalStorage = (): string => {
    const all: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const name = localStorage.key(i);
      if (name !== null) all.push(name, localStorage.getItem(name) ?? '');
    }
    return all.join('\n');
  };

  it('names the page the browser saw, the address it says you signed in with, which of your wallets that is, and what the keys can do', async () => {
    await someone();
    const address = mine();
    /* Served from B and calling itself Payroll A: the wallet's own words say B. */
    open(keyring({ signedInAs: address }), OTHER);
    await saying('Who is asking');
    await settle();

    const headline = document.querySelector('h1[data-headline]')?.textContent ?? '';
    expect(headline).toBe(`Let ${OTHER} read your companies with the keys saved under the account name it gives`);
    /* Nothing on the screen places the keys at the page that is asking. */
    expect(document.body.textContent).not.toContain('saved for you there');
    expect(headline).not.toContain('Payroll A');
    expect(document.querySelector('[data-observed-origin]')?.textContent).toBe(OTHER);

    expect(document.querySelector('[data-signed-in-as]')?.textContent).toBe(address);
    /* The account name the key is made from is shown, and said to be unchecked. */
    expect(document.querySelector('[data-keyring-person]')?.textContent).toBe(PERSON);
    expect(document.querySelector('[data-keyring-person-unchecked]')?.textContent ?? '').toContain(
      'cannot check that it is yours'
    );
    expect(document.querySelector('[data-signed-in-holder]')?.textContent).toBe('That is Subwallet 1, in this wallet.');
    expect(document.querySelector('[data-signed-in-unknown]')).toBeNull();
    expect(document.querySelector('[data-not-signed-in-here]')).toBeNull();

    const power = document.querySelector('[data-keyring-power]')?.textContent ?? '';
    /* RED WHEN: the window says the page can approve payments with what it is given, or hides that it reads every company. */
    expect(power).toContain('The keys that approve payments, and the key your saved keys open with, stay in this');
    expect(power).toContain('every company you belong to on that site');

    expect(giveButton().textContent).toBe(`Let ${OTHER} read them`);
    expect(giveButton().disabled).toBe(false);
  });

  it('GIVE: one answer crosses, to the page the browser saw, carrying the key for this person and no company key - and nothing about it is stored', async () => {
    await someone();
    const address = mine();
    const ask = keyring({ signedInAs: address });
    const channel = open(ask);
    await press(channel);
    await settle();

    /* The ready ping, then exactly one answer. */
    const answers = channel.sent.slice(1);
    expect(answers).toHaveLength(1);
    expect(answers[0]!.target).toBe(ORIGIN);
    const release = keyringReleaseFrom(channel.sent);
    expect(release.schema).toBe('midnight-identity/keyring-release/v1');
    expect(release.origin).toBe(ORIGIN);
    /* RED WHEN: the answer carries the key the saved keys open with. */
    expect('key' in release).toBe(false);
    expect(release.companyKey).toBeNull();
    expect(release.signedInAs).toBe(address);
    expect(document.querySelector('[data-keyring-given]')).not.toBeNull();
    /* And afterwards nothing places the keys at the page that asked, either. */
    expect(document.body.textContent).not.toContain('saved for you there');

    const key = keyringKeyOf(ask);
    const raw = hex(fromBase64Url(key));
    for (const [where, text] of [
      ['localStorage', everythingInLocalStorage()],
      ['the wallet store', port.all()],
      ['the screen', document.body.outerHTML],
      ['the answer', JSON.stringify(release)]
    ] as const) {
      expect(text.includes(key), `the key is in ${where}`).toBe(false);
      expect(text.includes(raw), `the key's bytes are in ${where}`).toBe(false);
    }
  });

  it("NOT THIS WALLET'S ADDRESS: the danger is shown, Give is disabled, and no key leaves even when its handler runs", async () => {
    await someone();
    const channel = open(keyring({ signedInAs: NOT_HELD }));
    await saying('Who is asking');
    await settle();

    const danger = document.querySelector('[data-not-signed-in-here]')?.textContent ?? '';
    expect(danger).toContain(ORIGIN);
    expect(danger).toContain('no account in this wallet has');
    expect(document.querySelector('[data-signed-in-holder]')).toBeNull();
    expect(giveButton().disabled).toBe(true);

    fireEvent.click(giveButton());
    invokeHandlerAnyway(giveButton());
    await settle();

    /* Only the ready ping has crossed, and no message carries a key. */
    expect(channel.sent).toHaveLength(1);
    expect(channel.sent.some(carriesKey)).toBe(false);
    const problem = document.querySelector('[data-keyring-problem]')?.textContent ?? '';
    expect(problem).toContain("none of this wallet's accounts has");
    expect(problem).toContain('Nothing has been given.');
  });

  it('NO ADDRESS NAMED: the screen says the page does not say, and Give is offered and answers with no address', async () => {
    await someone();
    const ask = keyring();
    const channel = open(ask);
    await saying('Who is asking');
    await settle();

    expect(document.querySelector('[data-signed-in-unknown]')).not.toBeNull();
    expect(document.querySelector('[data-signed-in-as]')).toBeNull();
    expect(document.querySelector('[data-not-this-wallet]')).toBeNull();
    expect(giveButton().disabled).toBe(false);

    await press(channel);
    const release = keyringReleaseFrom(channel.sent);
    expect(release.signedInAs).toBeNull();
    expect('key' in release).toBe(false);
  });

  it("NO ADDRESS NAMED, AND ANOTHER WALLET HERE ANSWERED THAT PAGE'S SIGN-IN: the reason is shown and Give is disabled", async () => {
    await someone();
    rememberSignIn(port, ORIGIN, 'another-wallet-held-here');
    const channel = open(keyring());
    await saying('Who is asking');
    await settle();

    expect(document.querySelector('[data-not-this-wallet]')?.textContent).toContain(
      'answered by another of the wallets held here'
    );
    expect(giveButton().disabled).toBe(true);
    fireEvent.click(giveButton());
    /* And the release itself refuses, behind the disabled button. */
    invokeHandlerAnyway(giveButton());
    await settle();
    expect(channel.sent).toHaveLength(1);
    expect(document.querySelector('[data-keyring-problem]')?.textContent ?? '').toContain('Nothing has been given.');
  });

  it('WITH A COMPANY: the company is shown, the answer carries the same company key an ordinary unlock gives, and the wallet remembers where it went', async () => {
    await someone();
    const channel = open(keyring({ signedInAs: mine(), company: CO_A, account: ACCOUNT_A }));
    await saying('Who is asking');
    await settle();
    expect(document.querySelector('[data-company-fingerprint]')?.textContent).toBe(companyFingerprint(CO_A, ACCOUNT_A));
    expect(document.querySelector('[data-company-label]')?.textContent).toBe(CO_A);

    const pressed = await press(channel);
    const release = keyringReleaseFrom(channel.sent);
    expect(release.company).toBe(CO_A);
    const ordinary = releaseFor(identity, unlockAsk(unlock({ company: CO_A, nonce: 'k1' })), NOW);
    expect(release.companyKey).toBe(ordinary.key);
    expect('key' in release).toBe(false);

    await remembered(pressed);
    const opened = await load(port, identity);
    if (opened.of !== 'profile') throw new Error('the sealed profile did not open');
    const releases = releasesOf(opened.profile);
    expect(releases).toHaveLength(1);
    expect(releases[0]!.company).toBe(CO_A);
    expect(releases[0]!.recipient.origin).toBe(ORIGIN);
    expect(releases[0]!.nonce).toBe('k1');
    expect(originsFor(opened.profile, CO_A, ACCOUNT_A)).toEqual([ORIGIN]);
  });

  /* What a page starts a company with: its name and founding signer, and no saved keys yet. */
  const FOUNDING = {
    founding: { name: 'Acme', signer: { name: 'Priya', role: 'admin' } },
    keyring: { sealed: null, version: 0 }
  };

  it('STARTING A COMPANY: the wallet draws the label itself, and answers with it and its keys', async () => {
    /* RED WHEN: a company with no account is given a fingerprint, or the answer's label is not one the wallet drew, or its key is
     * not that label's. */
    await someone();
    const channel = open(keyring({ signedInAs: mine(), drawLabel: true, ...FOUNDING }));
    await saying('Who is asking');
    await settle();
    expect(document.querySelector('[data-new-company]')).not.toBeNull();
    /* RED WHEN: the names the page gives the company and its founding signer are not shown, as the page's, before the press. */
    expect(document.querySelector('[data-founding][data-shown-from=page]')?.textContent).toContain('Acme');
    expect(document.querySelector('[data-company-fingerprint]')).toBeNull();
    await press(channel);
    const release = keyringReleaseFrom(channel.sent);
    expect(release.company).toMatch(/^co_[0-9a-f]{64}$/u);
    expect(release.account).toBeNull();
    const ordinary = releaseFor(
      identity,
      unlockAsk(unlock({ company: release.company, account: undefined, nonce: 'k1' })),
      NOW
    );
    expect(release.companyKey).toBe(ordinary.key);
    /* RED WHEN: the founding seat's keys reach the page, or the answer carries no founding and no saved keys sealed again. */
    expect('seat' in release).toBe(false);
    expect(release.founded).toMatchObject({ account: { id: expect.stringMatching(/^acc_/u) } });
    expect(release.sealed).toEqual(
      expect.objectContaining({ iv: expect.any(String), tag: expect.any(String), body: expect.any(String) })
    );
    expect(release.ifVersion).toBe(0);
    /* RED WHEN: a founder's page is not told where to read the chain until some account of theirs has been read. */
    expect(release.read?.indexer).toEqual({ indexerUri: INDEXER_HTTP_URL, indexerWsUri: INDEXER_WS_URL });
  });

  it('OPENING THE SAVED KEYS names where this wallet reads the chain', async () => {
    await someone();
    const channel = open(keyring({ signedInAs: mine(), keyring: { sealed: null, version: 0 } }));
    await saying('Who is asking');
    await settle();
    await press(channel);
    /* RED WHEN: a founder whose company has no account yet can never start it again, for want of an indexer to ask. */
    expect(keyringReleaseFrom(channel.sent).read?.indexer).toEqual({
      indexerUri: INDEXER_HTTP_URL,
      indexerWsUri: INDEXER_WS_URL
    });
  });

  it('STARTING A COMPANY: the founding is written down before it is answered', async () => {
    /* RED WHEN: the wallet answers the page with a founding before it has written down that it drew the label. */
    await someone();
    const channel = open(keyring({ signedInAs: mine(), drawLabel: true, ...FOUNDING }));
    await saying('Who is asking');
    await settle();
    const answeredAtEachWrite: number[] = [];
    const write = port.setItem;
    port.setItem = (k, v) => {
      answeredAtEachWrite.push(channel.sent.length);
      write(k, v);
    };
    const pressed = await press(channel);
    await pressed.written();
    const release = keyringReleaseFrom(channel.sent);
    expect(answeredAtEachWrite.length).toBeGreaterThan(0);
    expect(answeredAtEachWrite[0]).toBe(1);
    const opened = await load(port, identity);
    if (opened.of !== 'profile') throw new Error('the sealed profile did not open');
    expect(releasesOf(opened.profile).map((r) => r.company)).toContain(release.company);
  });

  it('STARTING A COMPANY: a founding this wallet cannot write down is not answered, and the screen says what to do', async () => {
    /* RED WHEN: a failed write still hands the page a founding, or the screen does not say what resolves it. */
    await someone();
    const channel = open(keyring({ signedInAs: mine(), drawLabel: true, ...FOUNDING }));
    await saying('Who is asking');
    await settle();
    const before = channel.sent.length;
    port.setItem = () => {
      throw new Error('the storage is full');
    };
    fireEvent.click(giveButton());
    let said: HTMLElement | null = null;
    for (let i = 0; i < 200 && said === null; i += 1) {
      await settle();
      said = screen.queryByText(/could not write down the company it was starting/u);
    }
    expect(said?.textContent).toMatch(/nothing was created and nothing was given.*press again/u);
    expect(channel.sent.length).toBe(before);
  });

  it('A KEYRING ANSWER BUILT WITH A SEAT IN IT IS NOT GIVEN, and the screen says nothing was handed over', async () => {
    /* RED WHEN: the window hands the page an answer holding a secret of the saved keys it opened. */
    const SEAT = {
      signerId: 'sig_P',
      signingSecret: '5a'.repeat(32),
      wrappingSecret: '6b'.repeat(32),
      blinding: '7c'.repeat(32),
      scope: '44'.repeat(32)
    };
    await someone();
    /* Another person, so the mark this device raises for these saved keys is not one a later test meets. */
    const ask = keyring({ signedInAs: mine(), person: 'usr_Planted000001' });
    const key = keyringSealKeyFor(identity, keyringAsk(ask));
    const handed = { sealed: sealKeyring({ accounts: { acc_P: SEAT } }, hex(key)).sealed, version: 3 };
    plant.seat = { ...SEAT, signingPublicKey: '8d'.repeat(32), wrappingPublicKey: '9e'.repeat(32) };
    try {
      const channel = open({ ...ask, keyring: handed });
      await saying('Who is asking');
      await settle();
      const before = channel.sent.length;
      fireEvent.click(giveButton());
      let said: HTMLElement | null = null;
      for (let i = 0; i < 200 && said === null; i += 1) {
        await settle();
        said = screen.queryByText(/about to hand the page a secret of your saved keys/u);
      }
      expect(said).not.toBeNull();
      expect(channel.sent.length).toBe(before);
      for (const m of channel.sent) expect(JSON.stringify(m.message)).not.toContain(SEAT.signingSecret);
    } finally {
      plant.seat = null;
    }
  });

  it('STARTING A COMPANY: afterwards the screen shows the label the wallet drew, and says there is no fingerprint yet', async () => {
    /* RED WHEN: the label shown afterwards is missing or another than the answer's, or a company with no account is given a
     * fingerprint. */
    await someone();
    const channel = open(keyring({ signedInAs: mine(), drawLabel: true, ...FOUNDING }));
    await saying('Who is asking');
    await settle();
    await press(channel);
    await saying('They have the key');
    const release = keyringReleaseFrom(channel.sent);
    expect(document.querySelector('[data-keyring-label]')?.textContent).toBe(release.company);
    expect(document.querySelector('[data-given-fingerprint]')).toBeNull();
    expect(document.querySelector('[data-keyring-given]')?.textContent ?? '').toContain('no fingerprint yet');
  });

  it('WITH A COMPANY: afterwards the screen shows the company\u2019s fingerprint and label, as the records key screen does', async () => {
    /* RED WHEN: the screen after the answer shows no fingerprint or label, or one of another company or account. */
    await someone();
    const channel = open(keyring({ signedInAs: mine(), company: CO_A, account: ACCOUNT_A }));
    await saying('Who is asking');
    await settle();
    await press(channel);
    await saying('They have the key');
    expect(document.querySelector('[data-given-fingerprint]')?.textContent).toBe(companyFingerprint(CO_A, ACCOUNT_A));
    expect(document.querySelector('[data-keyring-label]')?.textContent).toBe(CO_A);
  });

  it('a keyring answer is never written down as a disclosure or a sign-in', async () => {
    const ids = await someone();
    expect(ids.length).toBeGreaterThan(0);

    /* With a company, where something IS written - the positive control. */
    const pressed = await press(open(keyring({ signedInAs: mine(), company: CO_A, account: ACCOUNT_A })));
    await remembered(pressed);
    const opened = await load(port, identity);
    if (opened.of !== 'profile') throw new Error('the sealed profile did not open');
    expect(releasesOf(opened.profile)).toHaveLength(1);
    expect(opened.profile.grants).toEqual([]);
    expect(opened.profile.grants.flatMap((g) => g.disclosures)).toEqual([]);
    expect(walletSignedInTo(port, ORIGIN)).toBeNull();
    cleanup();

    /* With no company, nothing at all is written. */
    const channel = open(keyring({ nonce: 'k2' }));
    await saying('Who is asking');
    await settle();
    const writesBefore = port.writes();
    await press(channel);
    await settle();
    expect(port.writes()).toBe(writesBefore);
    const after = await load(port, identity);
    if (after.of !== 'profile') throw new Error('the sealed profile did not open');
    expect(after.profile.grants).toEqual([]);
    expect(releasesOf(after.profile)).toHaveLength(1);
    expect(walletSignedInTo(port, ORIGIN)).toBeNull();
  });
});
