// @vitest-environment jsdom
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { Buffer as PolyfillBuffer } from 'buffer/';
import { identityFromWords, secretFromWords } from 'midnight-identity/keys/derivation';
import { NETWORK } from 'midnight-identity/network';
import {
  GIVEN_NAME,
  PUBLIC_RECEIVING_ADDRESS,
  RECEIVING_ADDRESS,
  REGISTRY
} from 'midnight-identity/profile/attributes';
import type { ChannelWindow } from 'midnight-identity/profile/channel';
import { check } from 'midnight-identity/profile/definition';
import type { DisclosureResponse } from 'midnight-identity/profile/disclosure';
import { addressFingerprint } from 'midnight-identity/profile/fingerprint';
import { emptyProfile, selfAssert } from 'midnight-identity/profile/model';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DERIVED_ATTRIBUTES, producerFor } from '../accounts/derived.js';
import { ownedAddressFor } from '../accounts/owned-address.js';
import { unshieldedAddressFor } from '../chain/public-address.js';
import { aBrowserWith, aLineKeptFor, detailsOf, keepDetails } from '../testing/open-wallet.js';
import { cleanup, fireEvent, render, screen } from '../testing/render.js';
import type { Posted, WatchedOpener } from '../testing/settled-channel.js';
import { afterTheAnswer, settled, watchedOpener } from '../testing/settled-channel.js';
import { Approve } from './approve.js';

(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

const NOW = 1_755_000_000_000;
const identity = identityFromWords(TEST_MNEMONIC);
const SECRET = secretFromWords(TEST_MNEMONIC);
const A = 'https://payroll-a.example';
const B = 'https://payroll-b.example';

/** The first two subwallets a person is offered. */
const FIRST_OFFERED = 1;
const SECOND_OFFERED = 2;

const shieldedOf = (account: number): string => ownedAddressFor(identity, account, {}, NETWORK).address.bech32;

beforeEach(async () => {
  await aBrowserWith(SECRET);
});
afterEach(() => {
  cleanup();
});

const wire = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  schema: 'midnight-identity/disclosure-request/v1',
  requester: { name: 'Payroll A', rdns: 'example.payroll-a' },
  purpose: 'To pay you, we need to know where to pay you.',
  wants: [
    { attribute: GIVEN_NAME, required: true },
    { attribute: RECEIVING_ADDRESS, required: true, reason: 'This is where your salary goes.' }
  ],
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

const open = (origin = A, data: unknown = wire()): Opened => {
  /* The answer crosses in `postMessage`, so that is when the wait ends: nothing is polled. */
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
  vi.stubEnv('VITE_APP_ORIGIN', origin);
  render(<Approve identity={identity} secret={SECRET} view={view} now={() => NOW} embedder={origin} />);
  for (const h of handlers) {
    const event = new MessageEvent('message', { origin, data });
    Object.defineProperty(event, 'source', { value: opener });
    h(event);
  }
  return { sent, answered: () => afterTheAnswer(opener) };
};

const someone = async (): Promise<void> => {
  await keepDetails(SECRET, selfAssert(emptyProfile(NOW), REGISTRY, GIVEN_NAME, 'Sarah', 'legal', NOW));
};

const isDisclosure = (message: unknown): message is DisclosureResponse =>
  typeof message === 'object' && message !== null && 'payload' in message;

const responseFrom = (sent: { message: unknown }[]): DisclosureResponse => {
  const last = sent.at(-1)?.message;
  if (!isDisclosure(last)) throw new Error('the last message is no disclosure');
  return last;
};

/** A fixed number of turns of the loop, and not a wait: all that is pending is already in hand and only needs its turn. */
const settle = (): Promise<void> => settled(20);

/** What the screen says once everything pending has had its turn; `getByText` names the text it could not find. */
const saying = async (text: string): Promise<HTMLElement> => {
  await settle();
  return screen.getByText(text);
};

/** The text of something the screen works out, read after the loop has turned: an earlier read can see a value about to change. */
const settledText = async (selector: string): Promise<string | null> => {
  await settle();
  const found = document.querySelector(selector);
  return found === null ? null : (found.textContent ?? '');
};

/** Pick the one held first name, so the required row is answered. */
const pickTheName = async (): Promise<void> => {
  await settle();
  const option = document.querySelector(`[data-row="${GIVEN_NAME}"] input[type="radio"]`) as HTMLElement | null;
  if (option === null) {
    throw new Error(
      `the screen never showed an option row for ${GIVEN_NAME}. That is the defect, not a ` + 'wait that needed longer.'
    );
  }
  fireEvent.click(option);
};

const press = async (channel: Opened, origin = A): Promise<DisclosureResponse> => {
  /* The first screen's write is not awaited by the screen, and the second is offered a wallet by what it saved. */
  const written = aLineKeptFor(SECRET, origin);
  fireEvent.click(screen.getByText(`Send these to ${origin}`));
  /* A real signature is made here, so a busy machine is slower and must not fail. */
  await channel.answered();
  await written();
  return responseFrom(channel.sent);
};

const addressIn = (response: DisclosureResponse): string | undefined => {
  const sentValue = response.payload.disclosed.find((s) => s.about === RECEIVING_ADDRESS);
  return sentValue?.says.of === 'value' ? sentValue.says.value : undefined;
};

describe('a receiving address is asked for by name and worked out here', () => {
  it("THE ADDRESS SENT IS THE CHOSEN WALLET'S OWN, AND NOTHING HOLDS IT", async () => {
    await someone();
    const channel = open();
    await saying('Who is asking');

    /* Shown whole: a shortened address is one nobody can check. */
    expect(await settledText('[data-derived-value]')).toBe(shieldedOf(FIRST_OFFERED));

    await pickTheName();
    const response = await press(channel);

    expect(addressIn(response)).toBe(shieldedOf(FIRST_OFFERED));
    /* The wallet worked it out: `self` would tell the recipient that the person typed it. */
    expect(response.payload.disclosed.find((s) => s.about === RECEIVING_ADDRESS)!.asserted).toEqual({ by: 'wallet' });

    /* **AND IT IS NOT IN `held`.** A computed fact stored as a held one is a
     * copy that goes stale the moment a different wallet is chosen. */
    const opened = await detailsOf(SECRET);
    expect(opened.held.some((h) => h.about === RECEIVING_ADDRESS)).toBe(false);
    /* A grant names HELD values, so the derived row is in the history and not
     * in the grant — `grantTo` would refuse an id nothing holds. */
    expect(opened.grants[0]!.values.some((v) => v === RECEIVING_ADDRESS)).toBe(false);
    expect(opened.grants[0]!.disclosures[0]!.sent.map((s) => s.about)).toContain(RECEIVING_ADDRESS);
  });

  it('CHOOSING A DIFFERENT WALLET CHANGES THE ADDRESS THAT IS SENT', async () => {
    /* RED WHEN: the address sent is not that of the subwallet whose key signs. Nothing further on can check the pairing. */
    await someone();
    const channel = open();
    await saying('Who is asking');
    expect(await settledText('[data-derived-value]')).toBe(shieldedOf(FIRST_OFFERED));

    fireEvent.change(document.getElementById('approve-subwallet')!, { target: { value: String(SECOND_OFFERED) } });
    expect(await settledText('[data-derived-value]')).toBe(shieldedOf(SECOND_OFFERED));

    await pickTheName();
    const response = await press(channel);
    expect(addressIn(response)).toBe(shieldedOf(SECOND_OFFERED));
    expect(addressIn(response)).not.toBe(shieldedOf(FIRST_OFFERED));
    /* The signature names the same slot: the payload's own address field is
     * that subwallet's unshielded one, and it is what `verify` recomputes. */
    expect(response.payload.address).toBe(unshieldedAddressFor(identity, SECOND_OFFERED));
  });

  it('THE CODE SHOWN IS THE CODE OF THE ADDRESS BEING SENT, AND IT MOVES WITH THE WALLET', async () => {
    /* RED WHEN: the code is of anything but the address actually sent, so it matches nothing where it is compared. */
    await someone();
    const channel = open();
    await saying('Who is asking');
    /* The value and not the element: the code of the wallet first offered is a real one, and is then replaced. */
    expect(await settledText('[data-confirmation-code]')).toBe(addressFingerprint(shieldedOf(FIRST_OFFERED)));

    const picker = document.getElementById('approve-subwallet');
    if (picker === null) throw new Error('the wallet picker is not on this screen');
    fireEvent.change(picker, { target: { value: String(SECOND_OFFERED) } });
    expect(await settledText('[data-confirmation-code]')).toBe(addressFingerprint(shieldedOf(SECOND_OFFERED)));
    /* Not the first wallet's code any more — the two must never be the same
     * string, which is `fingerprint.test.ts`'s own subject from this end. */
    expect(document.querySelector('[data-confirmation-code]')!.textContent).not.toBe(
      addressFingerprint(shieldedOf(FIRST_OFFERED))
    );

    await pickTheName();
    const response = await press(channel);
    expect(document.querySelector('[data-confirmation-code]')).toBeNull();
    expect(addressFingerprint(addressIn(response)!)).toBe(addressFingerprint(shieldedOf(SECOND_OFFERED)));
  });

  it('AND THERE IS NO CODE FOR AN ADDRESS THAT IS NOT BEING SENT', async () => {
    /* RED WHEN: a code is shown for an address that is not being sent. */
    await someone();
    open();
    await saying('Who is asking');
    expect(await settledText('[data-confirmation-code]')).toBe(addressFingerprint(shieldedOf(FIRST_OFFERED)));
    fireEvent.click(document.querySelector(`[data-row="${RECEIVING_ADDRESS}"] [data-option="none"] input`)!);
    expect(await settledText('[data-confirmation-code]')).toBeNull();
  });

  it('TWO SITES ARE NOT SILENTLY GIVEN ONE ADDRESS', async () => {
    /* RED WHEN: two employers are offered one address by a screen nobody touched. A person may still choose that. */
    await someone();
    const first = open(A);
    await saying('Who is asking');
    await pickTheName();
    const one = await press(first, A);
    cleanup();

    const second = open(B, wire());
    await saying('Who is asking');
    await pickTheName();
    const two = await press(second, B);

    expect(addressIn(one)).toBeTruthy();
    expect(addressIn(two)).toBeTruthy();
    expect(addressIn(two)).not.toBe(addressIn(one));
  });

  it('AND A COMPANY THAT ALREADY HAS ONE KEEPS IT', async () => {
    /* RED WHEN: something is defined that the wallet has no way to work out. */
    await someone();
    const first = open(A);
    await saying('Who is asking');
    await pickTheName();
    const one = await press(first, A);
    cleanup();

    const again = open(A, wire({ nonce: 'n2' }));
    await saying('Who is asking');
    await pickTheName();
    const two = await press(again, A);
    expect(addressIn(two)).toBe(addressIn(one));
  });

  it('AND SHARING ONE DELIBERATELY IS SAID ONCE, NOT REFUSED', async () => {
    await someone();
    const first = open(A);
    await saying('Who is asking');
    await pickTheName();
    await press(first, A);
    cleanup();

    const second = open(B, wire());
    await saying('Who is asking');
    /* The fresh slot has to be the one on screen BEFORE the used one is picked,
     * or "choosing" it is a change event that never fires. */
    await settle();
    expect(document.querySelector<HTMLSelectElement>('#approve-subwallet')!.value).toBe(String(SECOND_OFFERED));
    /* A warning about a wallet nobody chose would teach people to ignore it. */
    expect(document.querySelector('[data-wallet-shared]')).toBeNull();

    fireEvent.change(document.getElementById('approve-subwallet')!, { target: { value: String(FIRST_OFFERED) } });
    expect((await settledText('[data-wallet-shared]')) ?? '').toContain(A);
    expect(document.body.textContent).toContain('comparing notes');

    /* AND IT STILL GOES THROUGH. Linkability is the person's to spend. */
    await pickTheName();
    const response = await press(second, B);
    expect(addressIn(response)).toBe(shieldedOf(FIRST_OFFERED));
  });

  it('NOTHING IS RELEASED WITHOUT A PRESS', async () => {
    await someone();
    const { sent } = open();
    await saying('Who is asking');
    expect(await settledText('[data-derived-value]')).toBe(shieldedOf(FIRST_OFFERED));
    /* The ready ping and nothing else. The address is on the screen and has not
     * left it. */
    expect(sent).toHaveLength(1);
    expect(sent[0]!.message).toMatchObject({ schema: 'midnight-identity/wallet-ready/v1' });

    /* And declining sends the refusal rather than the address. */
    fireEvent.click(screen.getByText('Send nothing'));
    expect(sent[sent.length - 1]!.message).toEqual({
      schema: 'midnight-identity/disclosure-refused/v1',
      reason: 'declined'
    });
    expect(JSON.stringify(sent)).not.toContain(shieldedOf(FIRST_OFFERED));
  });

  it('AND DECLINING JUST THIS ONE IS A NORMAL ANSWER', async () => {
    await someone();
    const channel = open();
    await saying('Who is asking');
    await settle();
    const no = document.querySelector(
      `[data-row="${RECEIVING_ADDRESS}"] [data-option="none"] input`
    ) as HTMLElement | null;
    if (no === null) {
      throw new Error(
        `the screen never showed a way to decline ${RECEIVING_ADDRESS}. That is the defect, ` +
          'not a wait that needed longer.'
      );
    }
    fireEvent.click(no);
    await pickTheName();
    const response = await press(channel);
    expect(addressIn(response)).toBeUndefined();
    expect(response.payload.declined).toContain(RECEIVING_ADDRESS);
  });
});

describe('a derived attribute is derived, and checked against its own rule', () => {
  it('AN UNSHIELDED ADDRESS IS NOT A RECEIVING ADDRESS, AND THE RULE SAYS SO', () => {
    /* RED WHEN: the public address is offered as the receiving one. It looks right, and payroll cannot pay it. */
    const definition = REGISTRY.definitionOf(RECEIVING_ADDRESS)!;
    expect(check(definition, unshieldedAddressFor(identity, FIRST_OFFERED)).ok).toBe(false);
    expect(check(definition, shieldedOf(FIRST_OFFERED))).toEqual({
      ok: true,
      value: shieldedOf(FIRST_OFFERED)
    });
  });

  it('EVERY DERIVED DEFINITION HAS A PRODUCER, AND NOTHING ELSE DOES', () => {
    /* RED WHEN: something is defined that the wallet has no way to work out. */
    for (const definition of REGISTRY.all) {
      expect(producerFor(definition.name) !== null).toBe(definition.source === 'derived');
    }
    expect(DERIVED_ATTRIBUTES).toEqual([RECEIVING_ADDRESS, PUBLIC_RECEIVING_ADDRESS]);
  });

  it('AND NOBODY CAN TYPE ONE OR HAVE ONE ISSUED', () => {
    const profile = emptyProfile(NOW);
    expect(() => selfAssert(profile, REGISTRY, RECEIVING_ADDRESS, shieldedOf(2), '', NOW)).toThrow(
      /works it out from your own keys/u
    );
  });
});

describe('money with no private form asks for the PUBLIC address, and gets nothing else', () => {
  const publicOf = (account: number): string => unshieldedAddressFor(identity, account);
  const asking = (): Record<string, unknown> =>
    wire({
      wants: [
        { attribute: GIVEN_NAME, required: true },
        { attribute: PUBLIC_RECEIVING_ADDRESS, required: true, reason: 'This is where your salary goes.' }
      ]
    });

  it("THE CHOSEN WALLET'S PUBLIC ADDRESS IS SENT, WITH ITS CODE, IN ONE PRESS, AND NO SHIELDED ADDRESS GOES", async () => {
    await someone();
    const channel = open(A, asking());
    await saying('Who is asking');
    /* RED WHEN the producer answers the public attribute with the shielded address, or has no producer. */
    expect(await settledText('[data-derived-value]')).toBe(publicOf(FIRST_OFFERED));
    /* RED WHEN no code is shown for the public address: the invitation could not be accepted. */
    expect(await settledText('[data-confirmation-code]')).toBe(addressFingerprint(publicOf(FIRST_OFFERED)));
    await pickTheName();
    const response = await press(channel);
    const sent = response.payload.disclosed.find((d) => d.about === PUBLIC_RECEIVING_ADDRESS);
    expect(sent?.says).toEqual({ of: 'value', value: publicOf(FIRST_OFFERED) });
    expect(sent?.asserted).toEqual({ by: 'wallet' });
    /* RED WHEN the shielded address leaves beside it. */
    expect(response.payload.disclosed.some((d) => d.about === RECEIVING_ADDRESS)).toBe(false);
    expect(JSON.stringify(response)).not.toContain(shieldedOf(FIRST_OFFERED));
    /* ONE press answered it: one answer crossed, and it is the whole answer. */
    expect(channel.sent.filter((m) => isDisclosure(m.message))).toHaveLength(1);
  });

  it('THE PUBLIC RULE REFUSES A SHIELDED ADDRESS, AND THE SHIELDED RULE A PUBLIC ONE', () => {
    const definition = REGISTRY.definitionOf(PUBLIC_RECEIVING_ADDRESS)!;
    /* RED WHEN the public pattern takes a shielded address: private money's address offered for money with no private form. */
    expect(check(definition, shieldedOf(FIRST_OFFERED)).ok).toBe(false);
    expect(check(definition, publicOf(FIRST_OFFERED))).toEqual({ ok: true, value: publicOf(FIRST_OFFERED) });
    /* A mainnet public address has no network segment, and is still one. */
    const mainnet = publicOf(FIRST_OFFERED).replace(/^mn_addr_[a-z0-9]+1/u, 'mn_addr1');
    expect(check(definition, mainnet).ok).toBe(true);
  });
});
