// @vitest-environment jsdom
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { Buffer as PolyfillBuffer } from 'buffer/';
import { identityFromWords, secretFromWords } from 'midnight-identity/keys/derivation';
import { EMAIL, GIVEN_NAME, REGISTRY } from 'midnight-identity/profile/attributes';
import type { ChannelWindow } from 'midnight-identity/profile/channel';
import { verify } from 'midnight-identity/profile/disclosure';
import { emptyProfile, grantTo, selfAssert } from 'midnight-identity/profile/model';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { NETWORK } from '../config.js';
import { disclosureIn, messageFrom } from '../testing/a-message.js';
import { aBrowserWith, afterTheSave, detailsOf, keepDetails } from '../testing/open-wallet.js';
import { cleanup, fireEvent, render, screen } from '../testing/render.js';
import type { WatchedOpener } from '../testing/settled-channel.js';
/* REOPENED — the answer is AWAITED rather than polled for. Both waits
 * that went red at 5,014ms were waiting for a real signature. */
import { afterTheAnswer, settled, watchedOpener } from '../testing/settled-channel.js';
import { Approve } from './approve.js';

/** A sign-in asks one question: whether this site may know that it is you. Every other rule of the approval screen
 * holds for it too. */

(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

const NOW = 1_755_000_000_000;
const identity = identityFromWords(TEST_MNEMONIC);
const SECRET = secretFromWords(TEST_MNEMONIC);
const ORIGIN = 'https://payroll-a.example';

/** The heading after the press, found by its attribute since it is made of two pieces of text. It is read once the
 * answer has crossed. */
let asking: WatchedOpener | null = null;

const afterTheSigning = async (): Promise<Element> => {
  if (!asking) throw new Error('nothing has been opened, so nothing can have been signed');
  await afterTheAnswer(asking);
  const found = document.querySelector('[data-signed-in-heading]');
  if (!found) {
    throw new Error(
      'the answer crossed and the signed-in heading is not on the screen. This is the ' +
        'defect, not a wait that needed longer.'
    );
  }
  return found;
};

beforeEach(async () => {
  await aBrowserWith(SECRET);
});
afterEach(() => {
  cleanup();
});

/** A sign-in on the wire — no `wants`, which is the whole shape of the kind. */
const signIn = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  schema: 'midnight-identity/disclosure-request/v1',
  kind: 'sign-in',
  requester: { name: 'Payroll A', rdns: 'example.payroll-a' },
  purpose: 'We need to know it is you before we show you your payslips.',
  nonce: 'n1',
  expiresAt: NOW + 600_000,
  ...over
});

const open = (data: unknown = signIn(), origin = ORIGIN) => {
  const opener = watchedOpener();
  asking = opener;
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
  render(<Approve identity={identity} secret={SECRET} view={view} now={() => NOW} embedder={origin} />);
  for (const h of handlers) {
    h(messageFrom(opener, origin, data));
  }
  /** The answer has crossed and the screen has caught up with it. */
  const answered = () => afterTheAnswer(opener);
  return { sent, answered };
};

const someone = async (): Promise<string[]> => {
  let profile = selfAssert(emptyProfile(NOW), REGISTRY, GIVEN_NAME, 'Sarah', 'legal', NOW);
  profile = selfAssert(profile, REGISTRY, EMAIL, 'sarah@work.example', 'work', NOW);
  await keepDetails(SECRET, profile);
  return profile.held.map((h) => h.id);
};

/** The button is written in the OBSERVED origin's words, so the label
 * follows it rather than being typed at each call site. */
const signInTo = (origin = ORIGIN): string => `Sign in to ${origin}`;

describe('a sign-in asks one question and lists nothing', () => {
  it('the question names the site, and there is not a single attribute row', async () => {
    await someone();
    open();
    await settled();
    screen.getByText('Who is asking');
    /* The question names the origin the browser saw, never the asker's own name for itself. */
    expect(document.querySelector('[data-sign-in-question]')?.textContent).toBe(
      `Do you want ${ORIGIN} to know it is you?`
    );
    expect(document.querySelectorAll('[data-row]')).toHaveLength(0);
    expect(document.querySelector('[data-missing-required]')).toBeNull();
    expect(screen.getByText(signInTo())).toBeTruthy();
  });

  it('THE QUESTION AND THE BUTTON ARE THE OBSERVED ORIGIN, AND THE NAME IS NOT IN THEM', async () => {
    /* The question and the button name the origin, and never the name that the page chose for itself. */
    await someone();
    open();
    await settled();
    screen.getByText('Who is asking');
    const question = document.querySelector('[data-sign-in-question]')?.textContent ?? '';
    expect(question).toContain(ORIGIN);
    expect(question).not.toContain('Payroll A');
    const button = document.querySelector('[data-approve]')?.textContent ?? '';
    expect(button).toContain(ORIGIN);
    expect(button).not.toContain('Payroll A');
    /* The name is still shown — it is what a person recognises — as a claim. */
    expect(document.querySelector('[data-requester-name]')?.textContent).toBe('Payroll A');
  });

  it('A PAGE CALLING ITSELF SOMEBODY ELSE IS ASKED ABOUT BY WHERE IT CAME FROM', async () => {
    /* The abused case, one kind further along: served from B, calling itself
     * Payroll A. The wallet's own voice says B. */
    const OTHER = 'https://payroll-b.example';
    await someone();
    open(signIn(), OTHER);
    await settled();
    screen.getByText('Who is asking');
    expect(document.querySelector('[data-sign-in-question]')?.textContent).toBe(
      `Do you want ${OTHER} to know it is you?`
    );
    expect(screen.getByText(signInTo(OTHER))).toBeTruthy();
    expect(document.querySelector('[data-requester-origin]')?.textContent).toBe(OTHER);
    expect(document.querySelector('[data-requester-name]')?.textContent).toBe('Payroll A');
  });

  it("the origin is still the browser's, shown beside the name they chose", async () => {
    await someone();
    open();
    await settled();
    screen.getByText('Who is asking');
    expect(document.querySelector('[data-requester-name]')?.textContent).toBe('Payroll A');
    expect(document.querySelector('[data-requester-origin]')?.textContent).toBe(ORIGIN);
    expect(document.body.textContent).toContain('Your browser told this wallet that');
  });

  it('and it names the wallet that will answer, with its address on screen', async () => {
    await someone();
    open();
    await settled();
    screen.getByText('Who is asking');
    expect(document.querySelector('[data-address]')?.textContent ?? '').not.toBe('');
    expect(document.body.textContent).toContain('Which wallet answers');
  });

  it('a sign-in that carries attributes never reaches the button at all', async () => {
    await someone();
    open(signIn({ wants: [{ attribute: GIVEN_NAME, required: true }] }));
    await settled();
    screen.getByText('This request was refused before you saw it');
    expect(document.querySelector('[data-approve]')).toBeNull();
  });

  it('AND THE REFUSAL NAMES NO KIND, because a refused ask has no parsed kind', () => {
    /* A refused sign-in is called a sign-in: a heading for another kind of ask would say something nobody checked. */
    open(signIn({ wants: [] }));
    return settled().then(() => {
      const heading = document.querySelector('h1');
      if (!heading) throw new Error('the refused screen showed no heading at all');
      expect(heading.textContent).toBe('Nothing has been shared');
    });
  });

  it('an unknown kind never reaches the button either', async () => {
    await someone();
    open(signIn({ kind: 'approve' }));
    await settled();
    screen.getByText('This request was refused before you saw it');
    expect(document.querySelector('[data-approve]')).toBeNull();
  });
});

describe('NO SILENT SIGN-IN, EVER', () => {
  it('NOTHING IS ANSWERED UNTIL A PERSON PRESSES SOMETHING', async () => {
    await someone();
    const { sent } = open();
    await settled();
    screen.getByText('Who is asking');
    /* The only thing that has crossed is the ready ping. */
    expect(sent).toHaveLength(1);
    expect(sent[0]!.message).toMatchObject({ schema: 'midnight-identity/wallet-ready/v1' });
  });

  it('AND A REMEMBERED GRANT DOES NOT SKIP THE PRESS — it pre-ticks nothing', async () => {
    /* A site that could sign a person in without a press is a site that can act
     * as them, which is a strictly larger power than reading one attribute. */
    const ids = await someone();
    const opened = await detailsOf(SECRET);
    await keepDetails(
      SECRET,
      grantTo(opened, { origin: ORIGIN, name: 'Payroll A', rdns: 'example.payroll-a' }, 0, ids, NOW)
    );

    const { sent } = open();
    await settled();
    screen.getByText('Who is asking');
    expect(sent).toHaveLength(1);
    expect(document.querySelectorAll('input[type="radio"]')).toHaveLength(0);
    expect(document.querySelector('[data-approve]')).not.toBeNull();
  });

  it('declining says only that it was declined, at the observed origin', async () => {
    await someone();
    const { sent } = open();
    await settled();
    screen.getByText('Who is asking');
    fireEvent.click(screen.getByText('Do not sign in'));
    const answer = sent[sent.length - 1]!;
    expect(answer.message).toEqual({
      schema: 'midnight-identity/disclosure-refused/v1',
      reason: 'declined'
    });
    expect(answer.target).toBe(ORIGIN);
  });
});

describe('what crosses back, and what it is bound to', () => {
  const pressIt = async () => {
    const { sent, answered } = open();
    await settled();
    screen.getByText('Who is asking');
    fireEvent.click(screen.getByText(signInTo()));
    await answered();
    return sent;
  };

  it('THE ANSWER IS A SIGNATURE OVER NOTHING DISCLOSED, AND IT VERIFIES', async () => {
    await someone();
    const sent = await pressIt();
    expect(sent[sent.length - 1]!.target).toBe(ORIGIN);
    const response = disclosureIn(sent);
    expect(response.payload.disclosed).toEqual([]);
    expect(response.payload.declined).toEqual([]);
    expect(
      verify(response, {
        atOrigin: ORIGIN,
        expectingNonce: 'n1',
        payingAddress: response.payload.address,
        networkId: NETWORK,
        now: NOW
      })
    ).toEqual({ ok: true });
  });

  it('AND THE SAME SIGN-IN IS REFUSED AT A SECOND SITE', async () => {
    await someone();
    const sent = await pressIt();
    const response = disclosureIn(sent);
    expect(
      verify(response, {
        atOrigin: 'https://payroll-b.example',
        expectingNonce: 'n1',
        payingAddress: response.payload.address,
        networkId: NETWORK,
        now: NOW
      })
    ).toMatchObject({ ok: false, code: 'origin-mismatch' });
  });

  it('the address it is signed by is the one the screen showed', async () => {
    await someone();
    const { sent, answered } = open();
    await settled();
    const address = document.querySelector('[data-address]');
    if (!address) throw new Error('the screen never showed the address it would sign as');
    const shown = address.textContent ?? '';
    fireEvent.click(screen.getByText(signInTo()));
    await answered();
    expect(disclosureIn(sent).payload.address).toBe(shown);
  });
});

describe('what the wallet writes down about it', () => {
  it('THE HISTORY RECORDS IT AS A SIGN-IN, not as a disclosure that sent nothing', async () => {
    await someone();
    const { sent } = open();
    await settled();
    screen.getByText('Who is asking');
    const written = afterTheSave(SECRET);
    fireEvent.click(screen.getByText(signInTo()));
    await afterTheSigning();
    await written();
    const opened = await detailsOf(SECRET);
    const entry = opened.grants[0]!.disclosures[0]!;
    expect(entry.kind).toBe('sign-in');
    expect(entry.sent).toEqual([]);
    expect(entry.declined).toEqual([]);
    expect(entry.signed).not.toBeNull();
    expect(opened.grants[0]!.recipient.origin).toBe(ORIGIN);
    expect(sent.length).toBeGreaterThan(1);
  });

  it('THE SENTENCE AFTERWARDS IS THE OBSERVED ORIGIN TOO, AND THE NAME IS NOT IN IT', async () => {
    /* The sentence afterwards is what a person comes back to check, so it names the origin and never the page's own
     * name. */
    await someone();
    const { sent } = open();
    await settled();
    screen.getByText('Who is asking');
    const written = afterTheSave(SECRET);
    fireEvent.click(screen.getByText(signInTo()));
    await afterTheSigning();
    await written();

    const said = document.querySelector('[data-signed-in]')?.textContent ?? '';
    expect(said).toContain(ORIGIN);
    expect(said).not.toContain('Payroll A');
    /* And the paragraph under it, which says what they keep. */
    const keeps = document.body.textContent ?? '';
    expect(keeps).toContain(`${ORIGIN} now holds a signed statement`);
    expect(keeps).not.toContain('Payroll A now holds a signed statement');
    expect(sent.length).toBeGreaterThan(1);
  });

  it('A SIGN-IN DOES NOT ERASE WHAT THE PERSON ALREADY AGREED THAT SITE MAY SEE', async () => {
    /* A sign-in brings no list of details, so it must not empty the list that the person agreed to for this site
     * before. */
    const ids = await someone();
    const opened = await detailsOf(SECRET);
    await keepDetails(
      SECRET,
      grantTo(opened, { origin: ORIGIN, name: 'Payroll A', rdns: 'example.payroll-a' }, 0, ids, NOW)
    );

    open();
    await settled();
    screen.getByText('Who is asking');
    const written = afterTheSave(SECRET);
    fireEvent.click(screen.getByText(signInTo()));
    await afterTheSigning();
    await written();
    const after = await detailsOf(SECRET);
    const grant = after.grants.find((g) => g.subwallet === 0);
    if (!grant) throw new Error('the sign-in left no grant for this subwallet');
    expect([...grant.values].sort()).toEqual([...ids].sort());
  });

  it('and it says so afterwards without offering a leash it does not hold', async () => {
    await someone();
    open();
    await settled();
    screen.getByText('Who is asking');
    fireEvent.click(screen.getByText(signInTo()));
    await afterTheSigning();
    expect(document.body.textContent).toContain('Nothing can take back what has gone');
    for (const control of [...document.querySelectorAll('button, a')]) {
      const words = (control.textContent ?? '').toLowerCase();
      for (const forbidden of ['revoke', 'unshare', 'withdraw', 'take back', 'recall']) {
        expect(words).not.toContain(forbidden);
      }
    }
  });
});

/** The wallet says what it did and never what came of it: whether the page accepted the answer is not seen from
 * here. */
describe('what this wallet says it DID, and never what it achieved', () => {
  it('THE HEADING NAMES THE ACT AND THE SITE, AND IS NOT A BARE "SIGNED IN"', async () => {
    await someone();
    open();
    await settled();
    screen.getByText('Who is asking');
    fireEvent.click(screen.getByText(signInTo()));

    const heading = await afterTheSigning();
    expect(heading.tagName).toBe('H1');
    expect(heading.textContent).toBe(`You signed in to ${ORIGIN}`);

    /* The defect itself, pinned: a heading that announces an outcome on
     * somebody else's behalf. Nothing on this screen may read as one. */
    for (const h of [...document.querySelectorAll('h1')]) {
      expect(h.textContent?.trim()).not.toBe('Signed in');
    }
  });

  it('AND IT NAMES THE ORIGIN THE BROWSER OBSERVED, not the name the asker chose', async () => {
    /* The rule reaching the heading too. `Payroll A` is what the ask
     * calls itself and it is the one field the asker fills in. */
    await someone();
    open();
    await settled();
    screen.getByText('Who is asking');
    fireEvent.click(screen.getByText(signInTo()));

    const heading = await afterTheSigning();
    expect(heading.textContent).toContain(ORIGIN);
    expect(heading.textContent).not.toContain('Payroll A');
  });
});
