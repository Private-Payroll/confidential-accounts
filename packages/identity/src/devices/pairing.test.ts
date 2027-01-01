import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { concatBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { ml_kem768_x25519 } from '@noble/post-quantum/hybrid.js';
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
  LAST_STEP_MS,
  numbersMatch,
  PAIRING_TTL_MS,
  PairingError,
  revealAndShow,
  sealKeys
} from './pairing.js';

const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/** The key that goes with a secret key, which the library makes again from it. */
const publicKeyOf = ml_kem768_x25519.getPublicKey;

const NOW = 1_700_000_000_000;
const secret = secretFromWords(TEST_MNEMONIC);
/** The records that go beside the wallet: nothing here reads them. */
const BUNDLE = Uint8Array.of(1, 2, 3, 250);
const randomBytes = (length: number): Uint8Array => crypto.getRandomValues(new Uint8Array(length));
/** What stands for a key and for a sealed answer where only their hash is asked for. */
const someKey = (): Uint8Array => randomBytes(1216);
const someAnswer = (): Uint8Array => randomBytes(1120);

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
  const onNewDevice = checkAndShow(answered.request, reveal.answer, now);
  begun.pending.saidToMatch(now);
  const keys = sealKeys(begun.pending, secretToSend, BUNDLE, now);
  return {
    /** Before its person compared the numbers. */
    notCompared: answered.request,
    request: numbersMatch(answered.request, reveal.answer, reveal.digits, now),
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

    const { secret: arrived, bundle } = acceptKeys(request, reveal.answer, keys, NOW);
    expect([...bundle]).toEqual([...BUNDLE]);
    expect(hex(arrived) === hex(secret)).toBe(true);
    expect(wordsFromSecret(arrived).join(' ') === TEST_MNEMONIC).toBe(true);
    expect(hex(identityFromSecret(arrived).money.zswap) === hex(identityFromSecret(secret).money.zswap)).toBe(true);
  });

  it('carries a freshly minted account just as well', () => {
    const fresh = newSecret();
    const { request, reveal, keys } = pair(NOW, fresh);
    expect(hex(acceptKeys(request, reveal.answer, keys, NOW).secret) === hex(fresh)).toBe(true);
  });

  it('seals NOTHING until the person has had the chance to compare', () => {
    /* RED WHEN: the wallet is sealed before the person has compared the numbers. */
    const asked = askToPair(NOW);
    const begun = beginOffer(asked.code, NOW);
    const answered = answerCommitment(asked, begun.message, NOW);

    /* Before a number exists, sealing is refused outright — the order is a rule
     * and not a convention. */
    refuses(() => begun.pending.saidToMatch(NOW), 'out-of-order');
    refuses(() => sealKeys(begun.pending, secret, BUNDLE, NOW), 'out-of-order');

    const reveal = revealAndShow(begun.pending, answered.nonce, NOW);
    expect(reveal.digits).toMatch(/^\d{2}$/u);
    expect(checkAndShow(answered.request, reveal.answer, NOW)).toBe(reveal.digits);
    refuses(() => sealKeys(begun.pending, secret, BUNDLE, NOW), 'out-of-order');
    /* Only now, and only because a person said yes. */
    begun.pending.saidToMatch(NOW);
    expect(sealKeys(begun.pending, secret, BUNDLE, NOW).sealed.length).toBeGreaterThan(40);
  });

  it('leaves nothing openable on the screen — a photograph of the code is worthless', () => {
    const { keys, reveal } = pair();
    const attacker = askToPair(NOW);
    refuses(() => acceptKeys(attacker, reveal.answer, keys, NOW), 'out-of-order');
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
    toRelay.pending.saidToMatch(NOW);
    const stolen = acceptKeys(
      numbersMatch(relayAnswered.request, toRelayReveal.answer, oldScreen, NOW),
      toRelayReveal.answer,
      sealKeys(toRelay.pending, secret, BUNDLE, NOW),
      NOW
    );
    expect(hex(stolen.secret) === hex(secret)).toBe(true);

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
    const { asked: honest, answered: honestAnswered, reveal: onwardReveal } = draw;
    /* RED WHEN: the number no longer depends on the keys and the nonce, so that every draw agrees. */
    expect(onwardReveal.digits, 'fifty draws all colliding is not chance').not.toBe(oldScreen);

    /* Each try is a fresh answer, and none is the one committed to. About forty reach the number by chance; eight leaves room
     * for a poor draw. */
    let couldHaveCheated = 0;
    for (let i = 0; i < 4_000; i += 1) {
      const candidate = someAnswer();
      if (digitsFor(candidate, publicKeyOf(honest.secretKey), honestAnswered.nonce) === oldScreen) {
        couldHaveCheated += 1;
        const forged = { answer: toBase64Url(candidate), digits: oldScreen };
        /* Found an answer with the right number — and it is not the one committed. */
        refuses(() => checkAndShow(honestAnswered.request, forged.answer, NOW), 'commitment-broken');
      }
    }
    /* Every one of them was refused, by the commitment rather than by luck. */
    expect(couldHaveCheated).toBeGreaterThan(8);

    /* Playing honestly, the relay's number differs and the person sees it - so the
     * number they confirmed off the old screen is one this device can refuse. */
    refuses(() => numbersMatch(honestAnswered.request, onwardReveal.answer, oldScreen, NOW), 'digits-do-not-match');
  });

  it('CANNOT GRIND THE NONCE EITHER, because the old device answers once', () => {
    /* The relay may look for a nonce instead of a key: it learns the old device's key with one nonce, then sends another
     * that gives the number it needs. So the old device answers one nonce and no more. */
    const asked = askToPair(NOW);
    const begun = beginOffer(asked.code, NOW);
    const answered = answerCommitment(asked, begun.message, NOW);

    const throwaway = revealAndShow(begun.pending, toBase64Url(new Uint8Array(16)), NOW);
    const learnedKey = throwaway.answer;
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
    refuses(() => checkAndShow(answered.request, wrongReveal.answer, NOW), 'commitment-broken');
  });

  it('NEVER LETS THE NUMBER TRAVEL, so there is nothing to lie about', () => {
    /* The number crosses through a person and in no message, so there is no field for a relay to fill in. */
    const { notCompared, request, reveal, keys } = pair();
    const onThisDevice = checkAndShow(request, reveal.answer, NOW);
    expect(onThisDevice).toBe(reveal.digits);

    /* Confirm a number that is not the one on either screen, and it stops. */
    const wrong = String((Number(onThisDevice) + 1) % 100).padStart(2, '0');
    refuses(() => numbersMatch(notCompared, reveal.answer, wrong, NOW), 'digits-do-not-match');
    /* RED WHEN: the refusal tells the number, so that whoever typed a wrong one has it to copy. */
    expect(() => numbersMatch(notCompared, reveal.answer, wrong, NOW)).not.toThrow(new RegExp(onThisDevice, 'u'));
    /* Confirm the right one and it goes through. */
    expect(hex(acceptKeys(request, reveal.answer, keys, NOW).secret) === hex(secret)).toBe(true);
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

    refuses(() => numbersMatch(first.notCompared, first.reveal.answer, second.digits, NOW), 'digits-do-not-match');
  });

  it('is one chance in a hundred, and that is the accepted cost — not a bug', () => {
    /* Two digits are what people read to the end; one exchange in a hundred agrees with another, and the bounds are wide
     * enough that only a broken hash leaves them. */
    const nonce = toBase64Url(new Uint8Array(16).fill(11));
    const pool = Array.from({ length: 120 }, someAnswer);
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
    const { request, reveal, keys } = pair();
    acceptKeys(request, reveal.answer, keys, NOW);
    /* RED WHEN: a caller that kept the request, or a copy of it, opens the wallet a second time. */
    for (const kept of [request, { ...request }]) {
      refuses(() => acceptKeys(kept, reveal.answer, keys, NOW), 'already-used');
      refuses(() => checkAndShow(kept, reveal.answer, NOW), 'already-used');
    }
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
    new DataView(bytes.buffer, bytes.byteOffset).setBigUint64(1217, BigInt(NOW + 100 * 365 * 24 * 3600 * 1000), false);
    refuses(() => beginOffer(toBase64Url(bytes), NOW), 'lives-too-long');
  });

  it('caps the life of a code even when the new device asks for longer', () => {
    const greedy = askToPair(NOW, 10 * PAIRING_TTL_MS);
    expect(greedy.expiresAt).toBe(NOW + PAIRING_TTL_MS);
    expect(() => beginOffer(greedy.code, NOW)).not.toThrow();
  });

  it('refuses an expired code on both sides, up to the numbers', () => {
    const asked = askToPair(NOW, 60_000);
    refuses(() => beginOffer(asked.code, NOW + 60_000), 'expired');

    const begun = beginOffer(asked.code, NOW + 59_000);
    const answered = answerCommitment(asked, begun.message, NOW + 59_000);
    const { answer, digits } = revealAndShow(begun.pending, answered.nonce, NOW + 59_000);
    refuses(() => begun.pending.saidToMatch(NOW + 60_000), 'expired');
    refuses(() => numbersMatch(answered.request, answer, digits, NOW + 60_000), 'expired');
    expect(() => numbersMatch(answered.request, answer, digits, NOW + 59_999)).not.toThrow();
  });

  it('gives the last step ten minutes of its own on each side, from when the numbers were said to match', () => {
    const asked = askToPair(NOW);
    const begun = beginOffer(asked.code, NOW);
    const answered = answerCommitment(asked, begun.message, NOW);
    const { answer, digits } = revealAndShow(begun.pending, answered.nonce, NOW);
    const [theirs, ours] = [NOW + 100_000, NOW + 170_000];
    begun.pending.saidToMatch(theirs);
    const request = numbersMatch(answered.request, answer, digits, ours);
    /* RED WHEN: a passkey that takes a minute, or a long run of codes, sends both devices back to the start. */
    const keys = sealKeys(begun.pending, secret, BUNDLE, theirs + LAST_STEP_MS - 1);
    refuses(() => sealKeys(begun.pending, secret, BUNDLE, theirs + LAST_STEP_MS), 'expired');
    refuses(() => acceptKeys(request, answer, keys, ours + LAST_STEP_MS), 'expired');
    expect(() => acceptKeys(request, answer, keys, ours + LAST_STEP_MS - 1)).not.toThrow();
    /* Said again, it gives no more time. */
    begun.pending.saidToMatch(theirs + 60_000);
    refuses(() => sealKeys(begun.pending, secret, BUNDLE, theirs + LAST_STEP_MS), 'expired');
    refuses(() => numbersMatch(request, answer, digits, ours + 60_000), 'out-of-order');
  });

  it('opens nothing before the person has said that the numbers match', () => {
    const asked = askToPair(NOW);
    const begun = beginOffer(asked.code, NOW);
    const answered = answerCommitment(asked, begun.message, NOW);
    const { answer } = revealAndShow(begun.pending, answered.nonce, NOW);
    begun.pending.saidToMatch(NOW);
    const keys = sealKeys(begun.pending, secret, BUNDLE, NOW);
    refuses(() => acceptKeys(answered.request, answer, keys, NOW), 'out-of-order');
  });

  it('refuses sealed keys altered anywhere on the way', () => {
    const { request, reveal, keys } = pair();
    for (let i = 20; i < keys.sealed.length; i += 5) {
      const c = keys.sealed[i] ?? '';
      const swapped = c === 'A' ? 'B' : 'A';
      const tampered = { sealed: keys.sealed.slice(0, i) + swapped + keys.sealed.slice(i + 1) };
      expect(() => acceptKeys(request, reveal.answer, tampered, NOW)).toThrow(PairingError);
    }
  });

  it('refuses junk in place of a code, a commitment or the keys', () => {
    const asked = askToPair(NOW);
    for (const junk of ['', 'hello', 'AAAA', TEST_MNEMONIC]) {
      refuses(() => beginOffer(junk, NOW), 'not-an-offer');
    }
    refuses(() => answerCommitment(asked, { commitment: '' }, NOW), 'not-an-offer');

    const { request, reveal } = pair();
    for (const junk of ['', 'AAAA', 'not base64!!']) {
      refuses(() => acceptKeys(request, reveal.answer, { sealed: junk }, NOW), 'not-an-offer');
    }
  });

  it('refuses a code of another version, earlier or later, rather than guessing at it', () => {
    const asked = askToPair(NOW);
    const bytes = fromBase64Url(asked.code);
    for (const version of [1, 3]) {
      bytes[0] = version;
      /* RED WHEN: a device of the version before this one is answered, under the seal that a later computer opens. */
      refuses(() => beginOffer(toBase64Url(bytes), NOW), 'not-an-offer');
    }
  });

  it('refuses to send anything but a real secret', () => {
    const asked = askToPair(NOW);
    const begun = beginOffer(asked.code, NOW);
    const answered = answerCommitment(asked, begun.message, NOW);
    revealAndShow(begun.pending, answered.nonce, NOW);
    begun.pending.saidToMatch(NOW);
    refuses(() => sealKeys(begun.pending, new Uint8Array(64), BUNDLE, NOW), 'secret-wrong-length');
    refuses(() => sealKeys(begun.pending, new Uint8Array(0), BUNDLE, NOW), 'secret-wrong-length');
  });

  it('refuses what opens PERFECTLY and is too short to hold a wallet', () => {
    /* No honest sender reaches this refusal, so the sealed value is forged from the primitives. */
    const asked = askToPair(NOW);
    const { cipherText, sharedSecret } = ml_kem768_x25519.encapsulate(publicKeyOf(asked.secretKey));
    const theirKey = publicKeyOf(asked.secretKey);
    const commitment = toBase64Url(
      sha256(concatBytes(utf8ToBytes('midnight-identity/pairing-commit/v2/'), cipherText, theirKey))
    );
    const answered = answerCommitment(asked, { commitment }, NOW);
    const digits = digitsFor(cipherText, theirKey, answered.nonce);
    const answer = toBase64Url(cipherText);
    const request = numbersMatch(answered.request, answer, digits, NOW);
    const info = concatBytes(utf8ToBytes('midnight-identity/pairing/v2/'), cipherText, theirKey);
    const key = hkdf(sha256, sharedSecret, undefined, info, 32);
    const sealedOf = (inside: Uint8Array): string => {
      const nonce = new Uint8Array(24).fill(4);
      return toBase64Url(concatBytes(Uint8Array.of(2), nonce, xchacha20poly1305(key, nonce).encrypt(inside)));
    };
    refuses(() => acceptKeys(request, answer, { sealed: sealedOf(new Uint8Array(31).fill(1)) }, NOW), 'will-not-open');
    expect(acceptKeys(request, answer, { sealed: sealedOf(new Uint8Array(33).fill(1)) }, NOW).bundle).toHaveLength(1);
  });

  it('refuses a key or an answer with a part that no device makes, never with a plain error', () => {
    const asked = askToPair(NOW);
    const code = fromBase64Url(asked.code);
    for (const [from, to, fill] of [
      [1, 1185, 255],
      [1185, 1217, 0]
    ] as const)
      refuses(() => beginOffer(toBase64Url(Uint8Array.from(code).fill(fill, from, to)), NOW), 'not-an-offer');
    /* An answer whose X25519 part is no key, committed to as it is. */
    const { cipherText } = ml_kem768_x25519.encapsulate(publicKeyOf(asked.secretKey));
    const bad = Uint8Array.from(cipherText).fill(0, 1088);
    const ours = publicKeyOf(asked.secretKey);
    const commitment = toBase64Url(sha256(concatBytes(utf8ToBytes('midnight-identity/pairing-commit/v2/'), bad, ours)));
    const answered = answerCommitment(asked, { commitment }, NOW);
    const digits = digitsFor(bad, ours, answered.nonce);
    const request = numbersMatch(answered.request, toBase64Url(bad), digits, NOW);
    const sealed = toBase64Url(concatBytes(Uint8Array.of(2), randomBytes(24 + 64)));
    refuses(() => acceptKeys(request, toBase64Url(bad), { sealed }, NOW), 'will-not-open');
  });

  it('covers every byte of the answer and of the key by what is committed to, by the digits and by the seal', () => {
    const { request, reveal, keys } = pair();
    const answer = fromBase64Url(reveal.answer);
    for (let i = 0; i < answer.length; i += 37) {
      const altered = Uint8Array.from(answer);
      altered[i] = (altered[i] ?? 0) ^ 1;
      /* RED WHEN: a part of the answer, as its X25519 part, can be swapped on the way with nobody told. */
      refuses(() => acceptKeys(request, toBase64Url(altered), keys, NOW), 'commitment-broken');
    }
    const [a, k, nonce] = [someAnswer(), someKey(), toBase64Url(randomBytes(16))];
    const moves = (which: Uint8Array): number => {
      let moved = 0;
      const before = digitsFor(a, k, nonce);
      for (let i = 0; i < which.length; i += 11) {
        which[i] = (which[i] ?? 0) ^ 1;
        if (digitsFor(a, k, nonce) !== before) moved += 1;
        which[i] = (which[i] ?? 0) ^ 1;
      }
      return moved / Math.ceil(which.length / 11);
    };
    /* One change in a hundred gives the same number by chance. */
    expect(moves(a)).toBeGreaterThan(0.8);
    expect(moves(k)).toBeGreaterThan(0.8);
  });

  it('refuses a reveal that is not an answer at all', () => {
    const { request, keys } = pair();
    for (const bad of [toBase64Url(new Uint8Array(1119)), toBase64Url(new Uint8Array(1121)), '', 'AAAA']) {
      refuses(() => acceptKeys(request, bad, keys, NOW), 'not-an-offer');
    }
  });

  it('will not reveal before anything has been committed to', () => {
    const asked = askToPair(NOW);
    const begun = beginOffer(asked.code, NOW);
    const reveal = revealAndShow(begun.pending, toBase64Url(new Uint8Array(16)), NOW);
    refuses(() => checkAndShow(asked, reveal.answer, NOW), 'out-of-order');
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

  it('seals a fresh secret every time, from randomness and not from the code', () => {
    /* RED WHEN: a photograph of the code and the sealed message together open the wallet. */
    const asked = askToPair(NOW);
    const keys = Array.from({ length: 200 }, () => beginOffer(asked.code, NOW).pending.answer).map(hex);
    expect(new Set(keys).size).toBe(200);
  });

  it('does not open for anybody who only saw the code and the sealed blob', () => {
    const asked = askToPair(NOW);
    const { request, reveal, keys } = pair();
    /* Everything an eavesdropper could see, and a fresh request of their own. */
    const eavesdropper = askToPair(NOW);
    refuses(() => acceptKeys(eavesdropper, reveal.answer, keys, NOW), 'out-of-order');
    expect(hex(acceptKeys(request, reveal.answer, keys, NOW).secret) === hex(secret)).toBe(true);
    void asked;
  });
});

describe('the two digits', () => {
  it('depend on both keys AND the nonce, so no single party fixes them', () => {
    const a = someKey();
    const b = someKey();
    const n1 = toBase64Url(new Uint8Array(16).fill(1));
    const n2 = toBase64Url(new Uint8Array(16).fill(2));
    expect(digitsFor(a, b, n1)).toBe(digitsFor(a, b, n1));

    /* RED WHEN: a relay can swap the two keys and keep the number. One swapped pair in a hundred agrees by chance, so it is
     * counted over two hundred. */
    let orderMoved = 0;
    for (let i = 0; i < 200; i += 1) {
      const x = someKey();
      const y = someKey();
      if (digitsFor(x, y, n1) !== digitsFor(y, x, n1)) orderMoved += 1;
    }
    expect(orderMoved).toBeGreaterThan(180);

    /* The nonce is the part the committing side cannot see in advance. */
    let moved = 0;
    for (let i = 0; i < 200; i += 1) {
      const x = someKey();
      if (digitsFor(x, b, n1) !== digitsFor(x, b, n2)) moved += 1;
    }
    expect(moved).toBeGreaterThan(180);
  });

  it('are two digits, and spread rather than clustering', () => {
    /* Two digits leave one chance in a hundred, and more than that only if some numbers come up oftener. */
    const nonce = toBase64Url(new Uint8Array(16).fill(3));
    const seen = new Map<string, number>();
    for (let i = 0; i < 600; i += 1) {
      const d = digitsFor(someKey(), someKey(), nonce);
      expect(d).toMatch(/^\d{2}$/u);
      seen.set(d, (seen.get(d) ?? 0) + 1);
    }
    expect(seen.size).toBeGreaterThan(50);
    expect(Math.max(...seen.values())).toBeLessThan(40);
  });
});

describe('a paired device and a recovered one end up the same', () => {
  it('produces an identity indistinguishable from the original', () => {
    const { request, reveal, keys } = pair();
    const paired = identityFromSecret(acceptKeys(request, reveal.answer, keys, NOW).secret);
    const original = identityFromSecret(secret);
    expect(hex(paired.money.zswap) === hex(original.money.zswap)).toBe(true);
    expect(hex(paired.money.night) === hex(original.money.night)).toBe(true);
  });
});

describe('a request is a value the host may hold, and holds no keys of the account', () => {
  it('carries only what the new device needs, also after its one use', () => {
    const { request, reveal, keys } = pair();
    acceptKeys(request, reveal.answer, keys, NOW);
    expect(JSON.stringify(request).includes(hex(secret))).toBe(false);
  });
});
