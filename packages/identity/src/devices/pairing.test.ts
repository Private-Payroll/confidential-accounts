import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { describe, expect, it } from 'vitest';

import { identityFromSecret, newSecret, secretFromWords, wordsFromSecret } from '../keys/derivation.js';
import { fromBase64Url, toBase64Url } from '../passkey/bytes.js';
import type { PairingRequest } from './pairing.js';
import {
  acceptKeys,
  answerCommitment,
  askToPair,
  beginOffer,
  checkAndShow,
  digitsFor,
  PAIRING_TTL_MS,
  PairingError,
  publicKeyOf,
  revealAndShow,
  sealKeys
} from './pairing.js';

const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

const NOW = 1_700_000_000_000;
const secret = secretFromWords(TEST_MNEMONIC);

const refuses = (what: () => unknown, code: string): void => {
  let thrown: unknown;
  try {
    what();
  } catch (e) {
    thrown = e;
  }
  expect(thrown, 'expected this to be refused, and it was not').toBeInstanceOf(PairingError);
  expect(thrown).toMatchObject({ code });
};

/** The whole honest exchange, so the tests can talk about one step at a time. */
function pair(now = NOW, secretToSend: Uint8Array = secret) {
  const asked = askToPair(now);
  const begun = beginOffer(asked.code, now);
  const answered = answerCommitment(asked, begun.message, now);
  const reveal = revealAndShow(begun.pending, answered.nonce, now);
  const onNewDevice = checkAndShow(answered.request, reveal.ephemeralPublic, now);
  const keys = sealKeys(begun.pending, secretToSend, now);
  return {
    request: answered.request,
    pending: begun.pending,
    reveal,
    keys,
    digits: reveal.digits,
    onNewDevice
  };
}

describe('adding a device by scanning a code', () => {
  it('carries the account across, and both screens show the same number', () => {
    const { request, reveal, keys, digits, onNewDevice } = pair();
    expect(digits).toMatch(/^\d{2}$/u);
    expect(onNewDevice).toBe(digits);

    const { secret: arrived } = acceptKeys(request, reveal.ephemeralPublic, keys, digits, NOW);
    expect(hex(arrived)).toBe(hex(secret));
    expect(wordsFromSecret(arrived).join(' ') === TEST_MNEMONIC).toBe(true);
    expect(identityFromSecret(arrived).money.zswap).toEqual(identityFromSecret(secret).money.zswap);
  });

  it('carries a freshly minted account just as well', () => {
    const fresh = newSecret();
    const { request, reveal, keys, digits } = pair(NOW, fresh);
    expect(hex(acceptKeys(request, reveal.ephemeralPublic, keys, digits, NOW).secret)).toBe(hex(fresh));
  });

  it('seals NOTHING until the person has had the chance to compare', () => {
    /* RED WHEN: the wallet is sealed before the person has compared the numbers. */
    const asked = askToPair(NOW);
    const begun = beginOffer(asked.code, NOW);
    const answered = answerCommitment(asked, begun.message, NOW);

    /* Before a number exists, sealing is refused outright — the order is a rule
     * and not a convention. */
    refuses(() => sealKeys(begun.pending, secret, NOW), 'out-of-order');

    const reveal = revealAndShow(begun.pending, answered.nonce, NOW);
    expect(reveal.digits).toMatch(/^\d{2}$/u);
    expect(checkAndShow(answered.request, reveal.ephemeralPublic, NOW)).toBe(reveal.digits);
    /* Only now, and only because a person said yes. */
    expect(sealKeys(begun.pending, secret, NOW).sealed.length).toBeGreaterThan(40);
  });

  it('leaves nothing openable on the screen — a photograph of the code is worthless', () => {
    const { keys, reveal, digits } = pair();
    const attacker = askToPair(NOW);
    refuses(() => acceptKeys(attacker, reveal.ephemeralPublic, keys, digits, NOW), 'out-of-order');
  });
});

describe('the relay, which is the attack this exists to stop', () => {
  it('CANNOT GRIND THE DIGITS TO MATCH, because it must commit before it sees them', () => {
    /* A relay takes the wallet from the old device, then tries keys until the new device would show the same number. */
    /* The relay pairs with the old device using its own code. */
    const relayRequest = askToPair(NOW);
    const toRelay = beginOffer(relayRequest.code, NOW);
    const relayAnswered = answerCommitment(relayRequest, toRelay.message, NOW);
    const toRelayReveal = revealAndShow(toRelay.pending, relayAnswered.nonce, NOW);
    const oldScreen = toRelayReveal.digits;
    const stolen = acceptKeys(
      relayAnswered.request,
      toRelayReveal.ephemeralPublic,
      sealKeys(toRelay.pending, secret, NOW),
      oldScreen,
      NOW
    );
    expect(hex(stolen.secret)).toBe(hex(secret));

    /* It must commit before the new device answers. Two numbers agree by chance once in a hundred, so an exchange is
     * drawn whose numbers differ: what is asked is whether they can be made to agree on purpose. */
    const drawHonestly = (): {
      asked: PairingRequest;
      offer: ReturnType<typeof beginOffer>;
      answered: ReturnType<typeof answerCommitment>;
      reveal: ReturnType<typeof revealAndShow>;
    } => {
      const asked = askToPair(NOW);
      const offer = beginOffer(asked.code, NOW);
      const answered = answerCommitment(asked, offer.message, NOW);
      return { asked, offer, answered, reveal: revealAndShow(offer.pending, answered.nonce, NOW) };
    };
    let draw = drawHonestly();
    for (let i = 0; i < 50 && draw.reveal.digits === oldScreen; i += 1) draw = drawHonestly();
    const { asked: honest, offer: onward, answered: honestAnswered, reveal: onwardReveal } = draw;
    /* RED WHEN: the number no longer depends on the keys and the nonce, so that every draw agrees. */
    expect(onwardReveal.digits, 'fifty draws all colliding is not chance').not.toBe(oldScreen);

    /* Each try is a fresh key, and none is the one committed to. About forty reach the number by chance; eight leaves room
     * for a poor draw. */
    let couldHaveCheated = 0;
    for (let i = 0; i < 4_000; i += 1) {
      const candidate = x25519.keygen();
      if (digitsFor(candidate.publicKey, publicKeyOf(honest.secretKey), honestAnswered.nonce) === oldScreen) {
        couldHaveCheated += 1;
        const forged = { ephemeralPublic: toBase64Url(candidate.publicKey), digits: oldScreen };
        /* Found a key with the right number — and it is not the one committed. */
        refuses(() => checkAndShow(honestAnswered.request, forged.ephemeralPublic, NOW), 'commitment-broken');
      }
    }
    /* Every one of them was refused, by the commitment rather than by luck. */
    expect(couldHaveCheated).toBeGreaterThan(8);

    /* Playing honestly, the relay's number differs and the person sees it - so the
     * number they confirmed off the old screen is one this device can refuse. */
    refuses(
      () =>
        acceptKeys(
          honestAnswered.request,
          onwardReveal.ephemeralPublic,
          sealKeys(onward.pending, stolen.secret, NOW),
          oldScreen,
          NOW
        ),
      'digits-do-not-match'
    );
  });

  it('CANNOT GRIND THE NONCE EITHER, because the old device answers once', () => {
    /* The relay may look for a nonce instead of a key: it learns the old device's key with one nonce, then sends another
     * that gives the number it needs. So the old device answers one nonce and no more. */
    const asked = askToPair(NOW);
    const begun = beginOffer(asked.code, NOW);
    const answered = answerCommitment(asked, begun.message, NOW);

    const throwaway = revealAndShow(begun.pending, toBase64Url(new Uint8Array(16)), NOW);
    const learnedKey = throwaway.ephemeralPublic;
    expect(learnedKey).toBeTruthy();

    /* Having learned the key, it hunts for a nonce that lands on a chosen
     * number — and finds one within a couple of hundred tries. */
    const target = '42';
    let ground: string | null = null;
    for (let i = 0; i < 5_000 && ground === null; i += 1) {
      const candidate = toBase64Url(crypto.getRandomValues(new Uint8Array(16)));
      if (digitsFor(fromBase64Url(learnedKey), publicKeyOf(asked.secretKey), candidate) === target) {
        ground = candidate;
      }
    }
    expect(ground, 'a nonce hitting the target is easy to find — that is the point').not.toBeNull();

    /* It is refused on the object itself, whatever copy the caller kept. */
    refuses(() => revealAndShow(begun.pending, ground ?? '', NOW), 'already-used');
    void answered;
  });

  it('refuses a reveal that does not match what was committed to', () => {
    const asked = askToPair(NOW);
    const { message } = beginOffer(asked.code, NOW);
    const other = beginOffer(askToPair(NOW).code, NOW);
    const answered = answerCommitment(asked, message, NOW);
    const wrongReveal = revealAndShow(other.pending, answered.nonce, NOW);
    refuses(() => checkAndShow(answered.request, wrongReveal.ephemeralPublic, NOW), 'commitment-broken');
  });

  it('NEVER LETS THE NUMBER TRAVEL, so there is nothing to lie about', () => {
    /* The number crosses through a person and in no message, so there is no field for a relay to fill in. */
    const { request, reveal, keys } = pair();
    const onThisDevice = checkAndShow(request, reveal.ephemeralPublic, NOW);
    expect(onThisDevice).toBe(reveal.digits);

    /* Confirm a number that is not the one on either screen, and it stops. */
    const wrong = String((Number(onThisDevice) + 1) % 100).padStart(2, '0');
    refuses(() => acceptKeys(request, reveal.ephemeralPublic, keys, wrong, NOW), 'digits-do-not-match');
    /* Confirm the right one and it goes through. */
    expect(hex(acceptKeys(request, reveal.ephemeralPublic, keys, onThisDevice, NOW).secret)).toBe(hex(secret));
  });

  it('refuses a number that is right for a DIFFERENT exchange', () => {
    /* Somebody with two pairings under way reads the wrong screen. A second exchange is drawn until its number differs,
     * since two agree once in a hundred. */
    const first = pair();
    let second = pair();
    let collisions = 0;
    for (let i = 0; i < 50 && second.digits === first.digits; i += 1) {
      collisions += 1;
      second = pair();
    }
    expect(second.digits, 'fifty draws all colliding is not chance').not.toBe(first.digits);
    expect(collisions).toBeLessThan(50);

    refuses(
      () => acceptKeys(first.request, first.reveal.ephemeralPublic, first.keys, second.digits, NOW),
      'digits-do-not-match'
    );
  });

  it('is one chance in a hundred, and that is the accepted cost — not a bug', () => {
    /* Two digits are what people read to the end; one exchange in a hundred agrees with another, and the bounds are wide
     * enough that only a broken hash leaves them. */
    const nonce = toBase64Url(new Uint8Array(16).fill(11));
    /* Keys are minted once and sampled, because generating four per draw is
     * seconds of the suite's life for no extra confidence. */
    const pool = Array.from({ length: 120 }, () => publicKeyOf(askToPair(NOW).secretKey));
    /* Drawn at random: a pattern of indices is no sample of independent exchanges. */
    const pick = (): Uint8Array =>
      pool[(crypto.getRandomValues(new Uint32Array(1))[0] ?? 0) % pool.length] ?? new Uint8Array();

    let agreed = 0;
    for (let i = 0; i < 2_000; i += 1) {
      if (digitsFor(pick(), pick(), nonce) === digitsFor(pick(), pick(), nonce)) agreed += 1;
    }
    expect(agreed).toBeGreaterThan(3);
    expect(agreed).toBeLessThan(60);
  });
});

describe('what a pairing refuses', () => {
  it('is ONE USE — a code that works twice is a code worth stealing', () => {
    const { request, reveal, keys, digits } = pair();
    const { request: spent } = acceptKeys(request, reveal.ephemeralPublic, keys, digits, NOW);
    expect(spent.used).toBe(true);
    refuses(() => acceptKeys(spent, reveal.ephemeralPublic, keys, digits, NOW), 'already-used');
    refuses(() => checkAndShow(spent, reveal.ephemeralPublic, NOW), 'already-used');
  });

  it('will not let a second device join a conversation already in progress', () => {
    const asked = askToPair(NOW);
    const { message } = beginOffer(asked.code, NOW);
    const answered = answerCommitment(asked, message, NOW);
    const gatecrasher = beginOffer(asked.code, NOW);
    refuses(() => answerCommitment(answered.request, gatecrasher.message, NOW), 'out-of-order');
  });

  it('refuses a code that CLAIMS a long life, not just one that has expired', () => {
    /* The code carries its own expiry, written by the side nobody has reason to trust. */
    const honest = askToPair(NOW);
    const bytes = fromBase64Url(honest.code);
    new DataView(bytes.buffer, bytes.byteOffset).setBigUint64(33, BigInt(NOW + 100 * 365 * 24 * 3600 * 1000), false);
    refuses(() => beginOffer(toBase64Url(bytes), NOW), 'lives-too-long');
  });

  it('caps the life of a code even when the new device asks for longer', () => {
    const greedy = askToPair(NOW, 10 * PAIRING_TTL_MS);
    expect(greedy.expiresAt).toBe(NOW + PAIRING_TTL_MS);
    expect(() => beginOffer(greedy.code, NOW)).not.toThrow();
  });

  it('refuses an expired code on both sides', () => {
    const asked = askToPair(NOW, 60_000);
    refuses(() => beginOffer(asked.code, NOW + 60_000), 'expired');

    const begun = beginOffer(asked.code, NOW + 59_000);
    const answered = answerCommitment(asked, begun.message, NOW + 59_000);
    const reveal = revealAndShow(begun.pending, answered.nonce, NOW + 59_000);
    const keys = sealKeys(begun.pending, secret, NOW + 59_000);
    refuses(() => acceptKeys(answered.request, reveal.ephemeralPublic, keys, reveal.digits, NOW + 60_000), 'expired');
    expect(() => acceptKeys(answered.request, reveal.ephemeralPublic, keys, reveal.digits, NOW + 59_999)).not.toThrow();
  });

  it('refuses sealed keys altered anywhere on the way', () => {
    const { request, reveal, keys, digits } = pair();
    for (let i = 20; i < keys.sealed.length; i += 9) {
      const c = keys.sealed[i] ?? '';
      const swapped = c === 'A' ? 'B' : 'A';
      const tampered = { sealed: keys.sealed.slice(0, i) + swapped + keys.sealed.slice(i + 1) };
      expect(() => acceptKeys(request, reveal.ephemeralPublic, tampered, digits, NOW)).toThrow(PairingError);
    }
  });

  it('refuses junk in place of a code, a commitment or the keys', () => {
    const asked = askToPair(NOW);
    for (const junk of ['', 'hello', 'AAAA', TEST_MNEMONIC]) {
      refuses(() => beginOffer(junk, NOW), 'not-an-offer');
    }
    refuses(() => answerCommitment(asked, { commitment: '' }, NOW), 'not-an-offer');

    const { request, reveal, digits } = pair();
    for (const junk of ['', 'AAAA', 'not base64!!']) {
      refuses(() => acceptKeys(request, reveal.ephemeralPublic, { sealed: junk }, digits, NOW), 'not-an-offer');
    }
  });

  it('refuses a code from a future version rather than guessing at it', () => {
    const asked = askToPair(NOW);
    refuses(() => beginOffer(`B${asked.code.slice(1)}`, NOW), 'not-an-offer');
  });

  it('refuses to send anything but a real secret', () => {
    const asked = askToPair(NOW);
    const begun = beginOffer(asked.code, NOW);
    const answered = answerCommitment(asked, begun.message, NOW);
    revealAndShow(begun.pending, answered.nonce, NOW);
    refuses(() => sealKeys(begun.pending, new Uint8Array(64), NOW), 'secret-wrong-length');
    refuses(() => sealKeys(begun.pending, new Uint8Array(0), NOW), 'secret-wrong-length');
  });

  it('refuses keys that open PERFECTLY and carry the wrong number of bytes', () => {
    /* No honest sender reaches this refusal, so the sealed value is forged from the primitives. */
    const asked = askToPair(NOW);
    const begun = beginOffer(asked.code, NOW);
    const answered = answerCommitment(asked, begun.message, NOW);
    const reveal = revealAndShow(begun.pending, answered.nonce, NOW);
    const pending = begun.pending;

    const shared = x25519.getSharedSecret(pending.ephemeralSecret, pending.theirPublicKey);
    const label = new TextEncoder().encode('midnight-identity/pairing/v1/');
    const info = new Uint8Array(label.length + 64);
    info.set(label, 0);
    info.set(pending.ephemeralPublic, label.length);
    info.set(pending.theirPublicKey, label.length + 32);

    const key = hkdf(sha256, shared, undefined, info, 32);
    const nonce = new Uint8Array(24).fill(4);
    const body = xchacha20poly1305(key, nonce).encrypt(new Uint8Array(64).fill(1));
    const sealed = new Uint8Array(1 + 24 + body.length);
    sealed[0] = 1;
    sealed.set(nonce, 1);
    sealed.set(body, 25);

    /* It decrypts. That is the point — and it is still refused. */
    refuses(
      () => acceptKeys(answered.request, reveal.ephemeralPublic, { sealed: toBase64Url(sealed) }, reveal.digits, NOW),
      'will-not-open'
    );
  });

  it('refuses a reveal that is not a key at all', () => {
    const { request, keys, digits } = pair();
    for (const bad of [toBase64Url(new Uint8Array(31)), '', 'AAAA']) {
      refuses(() => acceptKeys(request, bad, keys, digits, NOW), 'not-an-offer');
    }
  });

  it('will not reveal before anything has been committed to', () => {
    const asked = askToPair(NOW);
    const begun = beginOffer(asked.code, NOW);
    const reveal = revealAndShow(begun.pending, toBase64Url(new Uint8Array(16)), NOW);
    refuses(() => checkAndShow(asked, reveal.ephemeralPublic, NOW), 'out-of-order');
  });
});

describe('the randomness the digits stand on', () => {
  /* A nonce that is constant, or a byte long, gives the relay its search back. */
  it('answers every pairing with a nonce nobody could have predicted', () => {
    const nonces = Array.from({ length: 300 }, () => {
      const asked = askToPair(NOW);
      const { message } = beginOffer(asked.code, NOW);
      return answerCommitment(asked, message, NOW).nonce;
    });
    expect(new Set(nonces).size).toBe(300);
    for (const nonce of nonces) {
      expect(fromBase64Url(nonce).length).toBeGreaterThanOrEqual(16);
    }
    /* And it is not a function of anything the other side supplied: the same
     * code answered twice gives two different nonces. */
    const asked = askToPair(NOW);
    const first = answerCommitment(asked, beginOffer(asked.code, NOW).message, NOW).nonce;
    const second = answerCommitment(asked, beginOffer(asked.code, NOW).message, NOW).nonce;
    expect(first).not.toBe(second);
  });

  it('uses a fresh ephemeral key every time, from randomness and not from the code', () => {
    /* RED WHEN: a photograph of the code and the sealed message together open the wallet. */
    const asked = askToPair(NOW);
    const keys = Array.from({ length: 200 }, () => beginOffer(asked.code, NOW).pending.ephemeralPublic).map(hex);
    expect(new Set(keys).size).toBe(200);
  });

  it('does not open for anybody who only saw the code and the sealed blob', () => {
    const asked = askToPair(NOW);
    const { request, reveal, keys, digits } = pair();
    /* Everything an eavesdropper could see, and a fresh request of their own. */
    const eavesdropper = askToPair(NOW);
    refuses(() => acceptKeys(eavesdropper, reveal.ephemeralPublic, keys, digits, NOW), 'out-of-order');
    expect(hex(acceptKeys(request, reveal.ephemeralPublic, keys, digits, NOW).secret)).toBe(hex(secret));
    void asked;
  });
});

describe('the two digits', () => {
  it('depend on both keys AND the nonce, so no single party fixes them', () => {
    const a = publicKeyOf(askToPair(NOW).secretKey);
    const b = publicKeyOf(askToPair(NOW).secretKey);
    const n1 = toBase64Url(new Uint8Array(16).fill(1));
    const n2 = toBase64Url(new Uint8Array(16).fill(2));
    expect(digitsFor(a, b, n1)).toBe(digitsFor(a, b, n1));

    /* RED WHEN: a relay can swap the two keys and keep the number. One swapped pair in a hundred agrees by chance, so it is
     * counted over two hundred. */
    let orderMoved = 0;
    for (let i = 0; i < 200; i += 1) {
      const x = publicKeyOf(askToPair(NOW).secretKey);
      const y = publicKeyOf(askToPair(NOW).secretKey);
      if (digitsFor(x, y, n1) !== digitsFor(y, x, n1)) orderMoved += 1;
    }
    expect(orderMoved).toBeGreaterThan(180);

    /* The nonce is the part the committing side cannot see in advance. */
    let moved = 0;
    for (let i = 0; i < 200; i += 1) {
      const x = publicKeyOf(askToPair(NOW).secretKey);
      if (digitsFor(x, b, n1) !== digitsFor(x, b, n2)) moved += 1;
    }
    expect(moved).toBeGreaterThan(180);
  });

  it('are two digits, and spread rather than clustering', () => {
    /* Two digits leave one chance in a hundred, and more than that only if some numbers come up oftener. */
    const nonce = toBase64Url(new Uint8Array(16).fill(3));
    const seen = new Map<string, number>();
    for (let i = 0; i < 600; i += 1) {
      const d = digitsFor(publicKeyOf(askToPair(NOW).secretKey), publicKeyOf(askToPair(NOW).secretKey), nonce);
      expect(d).toMatch(/^\d{2}$/u);
      seen.set(d, (seen.get(d) ?? 0) + 1);
    }
    expect(seen.size).toBeGreaterThan(50);
    expect(Math.max(...seen.values())).toBeLessThan(40);
  });
});

describe('a paired device and a recovered one end up the same', () => {
  it('produces an identity indistinguishable from the original', () => {
    const { request, reveal, keys, digits } = pair();
    const paired = identityFromSecret(acceptKeys(request, reveal.ephemeralPublic, keys, digits, NOW).secret);
    const original = identityFromSecret(secret);
    expect([paired.money.zswap, paired.money.night].map(hex)).toEqual(
      [original.money.zswap, original.money.night].map(hex)
    );
  });
});

describe('a request is a value the host may hold, and holds no keys of the account', () => {
  it('carries only what the new device needs, and is spent after one use', () => {
    const { request, reveal, keys, digits } = pair();
    const { request: after } = acceptKeys(request, reveal.ephemeralPublic, keys, digits, NOW);
    expect(JSON.parse(JSON.stringify(after))).toMatchObject({ used: true });
    expect(JSON.stringify(after)).not.toContain(hex(secret));
  });
});
