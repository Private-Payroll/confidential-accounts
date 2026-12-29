// @vitest-environment jsdom
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { gcm } from '@noble/ciphers/aes.js';
import { x25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { Buffer as PolyfillBuffer } from 'buffer/';
import { identityFromWords, secretFromWords } from 'midnight-identity/keys/derivation';
import { NETWORK } from 'midnight-identity/network';
import { GIVEN_NAME, RECEIVING_ADDRESS, REGISTRY } from 'midnight-identity/profile/attributes';
import type { ChannelWindow } from 'midnight-identity/profile/channel';
import type { DisclosureResponse } from 'midnight-identity/profile/disclosure';
import { verify } from 'midnight-identity/profile/disclosure';
import { emptyProfile, selfAssert } from 'midnight-identity/profile/model';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ownedAddressFor } from '../accounts/owned-address.js';
import { aBrowserWith, afterTheSave, keepDetails } from '../testing/open-wallet.js';
import { cleanup, fireEvent, render, screen } from '../testing/render.js';
import type { Posted, WatchedOpener } from '../testing/settled-channel.js';
import { afterTheAnswer, settled, watchedOpener } from '../testing/settled-channel.js';
import { Approve } from './approve.js';

(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

const NOW = 1_755_000_000_000;
const identity = identityFromWords(TEST_MNEMONIC);
const SECRET = secretFromWords(TEST_MNEMONIC);
const ORIGIN = 'https://payroll-a.example';
/** The first slot `slot-choice.ts` offers a company nobody has met before. */
const FIRST_OFFERED = 1;

const inbox = x25519.keygen();
const INBOX_KEY = bytesToHex(inbox.publicKey);

/** What an attacking inviter would put in every field it owns: `MARKUP` would become an element if it were ever parsed. */
const MARKUP = '<b data-injected="yes">not the wallet\'s own words</b>';
const MARKUP_TOO = '<img data-injected-too="yes" src="x" onerror="document.title=\'owned\'">';

const shieldedOf = (account: number): string => ownedAddressFor(identity, account, {}, NETWORK).address.bech32;

beforeEach(async () => {
  await aBrowserWith(SECRET);
});
afterEach(() => {
  cleanup();
});

/** An invitation on the wire: `wants` like a disclosure, and one inbox key. */
const invitation = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  schema: 'midnight-identity/disclosure-request/v1',
  kind: 'join',
  requester: { name: 'Payroll A', rdns: 'example.payroll-a' },
  purpose: 'Accept your invitation so we can pay you.',
  wants: [
    { attribute: GIVEN_NAME, required: false, reason: 'For your payslip.' },
    {
      attribute: RECEIVING_ADDRESS,
      required: true,
      reason: 'This is where your salary goes.'
    }
  ],
  inboxPublicKey: INBOX_KEY,
  nonce: 'n1',
  expiresAt: NOW + 600_000,
  ...over
});

interface Opened {
  readonly sent: Posted[];
  answered(): Promise<Posted>;
}

const open = (data: unknown = invitation(), origin = ORIGIN): Opened => {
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
  render(<Approve identity={identity} secret={SECRET} view={view} now={() => NOW} embedder={origin} />);
  for (const h of handlers) {
    const event = new MessageEvent('message', { origin, data });
    Object.defineProperty(event, 'source', { value: opener });
    h(event);
  }
  return { sent, answered: () => afterTheAnswer(opener) };
};

/** A fixed number of turns of the loop: the address row lands through a chain of effects, and none of them waits. */
const settle = (): Promise<void> => settled(20);

const someone = async (): Promise<void> => {
  await keepDetails(SECRET, selfAssert(emptyProfile(NOW), REGISTRY, GIVEN_NAME, 'Sarah', 'legal', NOW));
};

interface Sealed {
  readonly ephemeral: string;
  readonly iv: string;
  readonly body: string;
}
const isSealed = (v: unknown): v is Sealed =>
  typeof v === 'object' && v !== null && 'ephemeral' in v && 'iv' in v && 'body' in v;

/** The reader, written again from its description: a helper that called `inbox.ts` would agree with a wrong one. */
const unsealAsTheOtherSideDoes = (envelope: unknown): string => {
  if (!isSealed(envelope)) throw new Error('the answer is not sealed');
  const e = envelope;
  const shared = x25519.getSharedSecret(inbox.secretKey, hexToBytes(e.ephemeral));
  return new TextDecoder().decode(gcm(sha256(shared), hexToBytes(e.iv)).decrypt(hexToBytes(e.body)));
};

const press = async (channel: Opened): Promise<Posted> => {
  await settle();
  const button = document.querySelector<HTMLElement>('[data-approve][data-join]');
  if (button === null) {
    throw new Error(
      'the invitation screen has no accept button. That is the defect, not a wait that ' + 'needed longer.'
    );
  }
  /* Second cause -- the history entry is written with `void save(...)`,
   * which is correct and is not awaited. */
  const written = afterTheSave(SECRET);
  fireEvent.click(button);
  const answer = await channel.answered();
  await written();
  return answer;
};

describe('AN INVITATION RENDERS ON THE SURFACE THE DISCLOSURE ALREADY HAD', () => {
  it('the same origin card, the same picker, and the rows it asked for', async () => {
    open();
    await settle();
    /* The origin is the BROWSER'S and the name is a CLAIM, labelled as such --
     * The rule, and the same one element both kinds render. */
    expect(document.querySelector('[data-requester-origin]')?.textContent).toBe(ORIGIN);
    expect(document.querySelector('[data-requester-name]')?.textContent).toBe('Payroll A');
    expect(document.querySelector('#approve-subwallet')).not.toBeNull();
    expect(document.querySelector(`[data-row="${GIVEN_NAME}"]`)).not.toBeNull();
    expect(document.querySelector(`[data-row="${RECEIVING_ADDRESS}"]`)).not.toBeNull();
  });

  it('WHAT IT DISCLOSES IS SHOWN ITEM BY ITEM, AND THE ADDRESS IS SHOWN WHOLE', async () => {
    open();
    await settle();
    const shown = document.querySelector(`[data-row="${RECEIVING_ADDRESS}"] [data-derived-value]`)?.textContent;
    /* Whole, not abbreviated: this is where money will arrive and a shortened
     * address is one a person cannot check. */
    expect(shown).toBe(shieldedOf(FIRST_OFFERED));
    /* Each row separately approvable, including the one that matters. */
    expect(document.querySelector(`[data-row="${RECEIVING_ADDRESS}"] [data-option="none"]`)).not.toBeNull();
  });

  it('THE KEY IT WILL BE SEALED TO IS ON THE SCREEN, WHOLE AND UNCHECKED', async () => {
    open();
    await settle();
    expect(document.querySelector('[data-inbox-key]')?.textContent).toBe(INBOX_KEY);
    /* The unchecked half is SAID, in the way it is said for `company`. */
    expect(screen.getByText(/cannot check that this key belongs to the company/u)).not.toBeNull();
  });

  it('a disclosure on the same component shows no inbox key and no join button', async () => {
    /* RED WHEN: what only an invitation shows leaks into the screen it shares with a disclosure. */
    open({
      schema: 'midnight-identity/disclosure-request/v1',
      requester: { name: 'Payroll A', rdns: 'example.payroll-a' },
      purpose: 'To pay you.',
      wants: [{ attribute: GIVEN_NAME, required: true }],
      nonce: 'n1',
      expiresAt: NOW + 600_000
    });
    await settle();
    expect(document.querySelector('[data-inbox-key]')).toBeNull();
    expect(document.querySelector('[data-join-heading]')).toBeNull();
    expect(document.querySelector('[data-approve][data-join]')).toBeNull();
    expect(document.querySelector('[data-approve]')).not.toBeNull();
  });
});

describe('NOTHING THE ASKING PARTY SUPPLIES REACHES THE SCREEN AS MARKUP', () => {
  it('THE PURPOSE IS A TEXT NODE, AND MARKUP IN IT DRAWS NOTHING', async () => {
    open(invitation({ purpose: MARKUP }));
    await settle();
    /* The outcome and not the escaping: there is no such element anywhere on the page. */
    expect(document.querySelector('[data-injected]')).toBeNull();
    /* And it is still SHOWN, as the words they chose. A screen that silently
     * dropped a hostile purpose would be a screen lying about what was asked. */
    expect(document.querySelector('[data-purpose]')?.textContent).toBe(`Why they say they want it: ${MARKUP}`);
  });

  it('THE NAME THEY CALL THEMSELVES IS A TEXT NODE TOO', async () => {
    open(invitation({ requester: { name: MARKUP_TOO, rdns: 'example.payroll-a' } }));
    await settle();
    expect(document.querySelector('[data-injected-too]')).toBeNull();
    expect(document.querySelector('[data-requester-name]')?.textContent).toBe(MARKUP_TOO);
    expect(document.title).not.toBe('owned');
  });

  it("a want's reason and a want's own name are text too", async () => {
    open(
      invitation({
        wants: [
          { attribute: GIVEN_NAME, required: false, reason: MARKUP },
          { attribute: `unknown-${MARKUP_TOO}`, required: false },
          /* An invitation without it is refused before this screen, and nothing here would be checked. */
          { attribute: RECEIVING_ADDRESS, required: true }
        ]
      })
    );
    await settle();
    expect(document.querySelector('[data-injected]')).toBeNull();
    expect(document.querySelector('[data-injected-too]')).toBeNull();
    /* RED WHEN: an attribute the wallet does not know is dropped and not shown. Read off the row: a selector made of the asker's own
     * string is one the asker writes. */
    const unknown = document.querySelector('[data-unknown]');
    expect(unknown).not.toBeNull();
    expect(unknown?.getAttribute('data-row')).toBe(`unknown-${MARKUP_TOO}`);
    expect(unknown?.textContent).toContain(MARKUP_TOO);
  });
});

describe('THE COMPANY MUST ASK FOR THE ADDRESS; THE PERSON MAY STILL DECLINE IT', () => {
  it('AN INVITATION THAT NEVER ASKED FOR THE ADDRESS NEVER REACHES THIS SCREEN', async () => {
    open(invitation({ wants: [{ attribute: GIVEN_NAME, required: true }] }));
    await settle();
    /* The refusal state, not the approval surface. Nothing was shown and there
     * is nothing to press. */
    expect(document.querySelector('[data-approve]')).toBeNull();
    expect(document.querySelector('[data-inbox-key]')).toBeNull();
    expect(screen.getByText(/This request was refused before you saw it/u)).not.toBeNull();
  });

  it('DECLINING THE ADDRESS IS ALLOWED, AND WHAT IT MEANS IS SAID', async () => {
    await someone();
    open();
    await settle();
    const no = document.querySelector(
      `[data-row="${RECEIVING_ADDRESS}"] [data-option="none"] input`
    ) as HTMLElement | null;
    if (no === null) {
      throw new Error(
        'the address row offers no way to decline. That is the defect — every row on this ' + 'surface is refusable.'
      );
    }
    fireEvent.click(no);
    await settle();

    /* The ordinary line, that a person can send anyway, is badly wrong of an address. */
    const warned = document.querySelector('[data-join-no-address]');
    expect(warned).not.toBeNull();
    expect(warned?.textContent).toContain('cannot pay you');
    /* And the press is still there: this is a warning, not a gate. */
    expect(document.querySelector('[data-approve][data-join]')).not.toBeNull();
  });

  it('and accepting after declining it sends an acceptance that names no address', async () => {
    await someone();
    const channel = open();
    await settle();
    fireEvent.click(document.querySelector(`[data-row="${RECEIVING_ADDRESS}"] [data-option="none"] input`)!);
    const answer = await press(channel);
    const inside: DisclosureResponse = JSON.parse(unsealAsTheOtherSideDoes(answer.message));
    /* Declined and not absent: the receiver is told that the person said no. */
    expect(inside.payload.disclosed.find((s) => s.about === RECEIVING_ADDRESS)).toBeUndefined();
    expect(inside.payload.declined).toContain(RECEIVING_ADDRESS);
  });
});

describe('THE ACCEPTANCE IS SEALED, AND THE ADDRESS NEVER CROSSES IN THE CLEAR', () => {
  it('WHAT CROSSES IS AN ENVELOPE — no payload, no address, no signature', async () => {
    await someone();
    const channel = open();
    const answer = await press(channel);
    const { message } = answer;

    expect(message).toMatchObject({ schema: 'midnight-identity/join-acceptance/v1', tag: '' });
    /* RED WHEN: the address is anywhere in the message in the clear, in any field at any depth. */
    expect(JSON.stringify(message)).not.toContain(shieldedOf(FIRST_OFFERED));
    expect(message).not.toHaveProperty('payload');
    expect(message).not.toHaveProperty('signature');
  });

  it('AND THE READER GETS BACK THE SIGNED DISCLOSURE IT ALREADY KNOWS HOW TO VERIFY', async () => {
    await someone();
    const channel = open();
    const answer = await press(channel);
    const inside: DisclosureResponse = JSON.parse(unsealAsTheOtherSideDoes(answer.message));

    /* The far side runs the check it already has for a disclosure. */
    expect(
      verify(inside, {
        atOrigin: ORIGIN,
        expectingNonce: 'n1',
        payingAddress: inside.payload.address,
        networkId: NETWORK,
        now: NOW
      })
    ).toEqual({ ok: true });
    expect(inside.payload.address).toBe(ownedAddressFor(identity, FIRST_OFFERED, {}, NETWORK).unshieldedBech32);
    const sent = inside.payload.disclosed.find((s) => s.about === RECEIVING_ADDRESS);
    expect(sent?.says).toEqual({ of: 'value', value: shieldedOf(FIRST_OFFERED) });
    /* Nobody typed it. This wallet worked it out. */
    expect(sent?.asserted).toEqual({ by: 'wallet' });
  });

  it('THE ENVELOPE OPENS WITH THE INBOX KEY AND WITH NOTHING ELSE', async () => {
    await someone();
    const channel = open();
    const answer = await press(channel);
    const other = x25519.keygen();
    const e = answer.message;
    if (!isSealed(e)) throw new Error('the answer is not sealed');
    expect(() => {
      const shared = x25519.getSharedSecret(other.secretKey, hexToBytes(e.ephemeral));
      gcm(sha256(shared), hexToBytes(e.iv)).decrypt(hexToBytes(e.body));
    }).toThrow();
  });

  it('the screen afterwards names what it did, and the key it sealed to', async () => {
    await someone();
    const channel = open();
    await press(channel);
    await settle();
    /* What this wallet DID, not what anybody else achieved. */
    expect(document.querySelector('[data-accepted-heading]')?.textContent).toContain(ORIGIN);
    expect(document.querySelector('[data-sealed-to]')?.textContent).toBe(INBOX_KEY);
  });
});
