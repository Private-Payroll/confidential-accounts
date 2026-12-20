/**
 * The records key is pinned against a second implementation's vector (Python's hmac, hashlib and a hand-written
 * X25519), not against another call of the same function; the journey from recovery words is another test's.
 */
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { describe, expect, it } from 'vitest';

import { canonical, fromHex, type Hex, seal, toHex, utf8 } from '../core/crypto.js';
import { payslipKeypairFrom } from '../core/payslip-key-derive.js';
import {
  admitToNonceSecret,
  keepsEveryEpochOf,
  newNonceSecret,
  NonceSecretUnreadable,
  openNewestNonceSecrets,
  openNonceSecrets,
  recordsKeypairFrom,
  refileNonceSecret,
  rotateNonceSecret,
  secretBehindTheChain,
  startNonceSecret
} from './company-nonce-secret.js';
import { cellsOfCarried, copyCarried, SEAL_FORMAT, sealingKeyPairOf, sealSecretCopy } from './on-chain-seal.js';
import { openSecretCopy, SealUnopened } from './on-chain-seal-opened.js';
import type { SealedPool } from './vault-pool.js';

const VAULT = 'ab'.repeat(32);
/* A seat: its leaf, the sealing key it publishes, and the opener only its wallet would hold. */
const person = (n: number) => {
  const seat = toHex(new Uint8Array(32).fill(n)) as Hex;
  const { publicKey, secretKey } = sealingKeyPairOf(new Uint8Array(32).fill(n + 100));
  const open = (vault: Hex, parts: readonly Uint8Array[]): Hex | null => {
    try {
      return openSecretCopy({ vault, parts, reader: seat, sealingSecret: secretKey });
    } catch (e) {
      if (e instanceof SealUnopened) return null;
      throw e;
    }
  };
  return { seat, sealingKey: publicKey, open };
};
const reader = (p: ReturnType<typeof person>) => ({ seat: p.seat, sealingKey: p.sealingKey });
const A = person(1);
const B = person(2);
const C = person(3);

/*
 * The seal key, written out here from the domain it is pinned to, so a test can seal a body the way a dishonest signer
 * might.
 */
const sealKey = (secret: string) =>
  toHex(hkdf(sha256, fromHex(secret), utf8('confidential-accounts/nonce-secret-seal/v1'), new Uint8Array(0), 32));
const handMade = (body: Record<string, unknown>, wrappedSecret: string, sealedUnder: string): SealedPool => ({
  vault: VAULT,
  version: 1,
  sealed: seal(canonical(body), sealKey(sealedUnder)),
  wrapped: [
    {
      signerId: A.seat,
      wrapped: copyCarried(
        sealSecretCopy({ vault: VAULT as Hex, secret: wrappedSecret as Hex, reader: A.seat, sealingKey: A.sealingKey })
      )
    }
  ]
});

describe("a signer's records key", () => {
  it('IS THE PINNED VECTOR: a pure function of the key the wallet releases for the company', () => {
    const released = new Uint8Array(32).map((_, i) => i + 33);
    expect(
      recordsKeypairFrom(released),
      'RED WHEN: the salt, the info or the curve step changes, and every copy wrapped before stops opening'
    ).toEqual({
      secret: '8a38a10988f3affb518ec17beaa5f0e524f874d439ae5f5658df2490da164e13',
      publicKey: 'e1306ee032fd06554db4faa3d5e0d77e76a0051a2c99abb84d35eb61b646de4d'
    });
  });

  it('is neither the released key nor the payslip key made from the same bytes', () => {
    const released = new Uint8Array(32).fill(9);
    expect(recordsKeypairFrom(released).secret, 'RED WHEN: the released key is used as the records key').not.toBe(
      toHex(released)
    );
    expect(
      recordsKeypairFrom(released).secret,
      'RED WHEN: the records key is the payslip key, so a company that can read a payslip key can open its records'
    ).not.toBe(payslipKeypairFrom(released).secret);
  });

  it('REFUSES a key of the wrong length, and a key of zeros', () => {
    expect(() => recordsKeypairFrom(new Uint8Array(31).fill(1)), 'RED WHEN: a short key is expanded anyway').toThrow(
      /32-byte key/
    );
    expect(() => recordsKeypairFrom(new Uint8Array(32)), 'RED WHEN: a key anybody can derive is accepted').toThrow(
      /all zeros/
    );
  });
});

describe("a vault's nonce secret", () => {
  it('EVERY SIGNER IT IS WRAPPED TO OPENS THE SAME SECRET WITH THEIR OWN KEY, and nobody else does', () => {
    const rec = startNonceSecret(VAULT, [reader(A), reader(B)]);
    const a = openNonceSecrets(rec, VAULT, A);
    const b = openNonceSecrets(rec, VAULT, B);
    expect(
      a.secrets,
      'RED WHEN: two signers open two different secrets, so each can name only their own deposits'
    ).toEqual(b.secrets);
    expect(a).toMatchObject({ vault: VAULT, version: 1, epoch: 1 });
    expect(a.secrets).toHaveLength(1);
    expect(() => openNonceSecrets(rec, VAULT, C), 'RED WHEN: somebody it was not wrapped to opens it').toThrow(
      /no copy is sealed/
    );
    const liar = { seat: A.seat, open: C.open };
    expect(() => openNonceSecrets(rec, VAULT, liar), "RED WHEN: a seat's copy opens with another seat's key").toThrow(
      /would not open/
    );
    expect(JSON.stringify(rec), 'RED WHEN: the secret is written anywhere outside the seal').not.toContain(
      a.secrets[0]
    );
    const chainCopy = sealSecretCopy({
      vault: VAULT as Hex,
      secret: a.secrets[0]!,
      reader: B.seat,
      sealingKey: B.sealingKey
    });
    const carried = rec.wrapped.find((w) => w.signerId === B.seat)!.wrapped;
    expect(carried, "RED WHEN: a seat's copy is carried in a curve wrap's fields").toEqual({
      format: SEAL_FORMAT,
      seal: expect.any(String)
    });
    expect(
      'format' in carried && cellsOfCarried(carried),
      "RED WHEN: a seat's copy in the record is not the very copy the vault keeps for it on the chain"
    ).toEqual(chainCopy);
    expect(
      'format' in carried && cellsOfCarried({ ...carried, seal: `02${carried.seal.slice(2)}` as Hex }),
      'RED WHEN: a seal of another format gives cells'
    ).toEqual([]);
    expect(() => startNonceSecret(VAULT, []), 'RED WHEN: a secret wrapped to nobody is written').toThrow(
      /wrapped to nobody/
    );
  });

  it('IS THIRTY-ONE RANDOM BYTES AND A ZERO, the only shape a vault takes, at the start and at every rotation', () => {
    for (let i = 0; i < 8; i++) {
      const started = openNonceSecrets(startNonceSecret(VAULT, [reader(A)]), VAULT, A).secrets;
      /*
       * RED WHEN a new secret's last byte is left random: the vault refuses it, and a later secret could not carry it.
       */
      expect(started[0]!.slice(-2)).toBe('00');
      const rotated = openNonceSecrets(
        rotateNonceSecret(
          startNonceSecret(VAULT, [reader(A), reader(B)]),
          VAULT,
          A,
          { remaining: [reader(A)], leaving: [reader(B)] },
          newNonceSecret(),
          0
        ),
        VAULT,
        A
      ).secrets;
      expect(rotated[rotated.length - 1]!.slice(-2)).toBe('00');
    }
  });

  it('OPENS ONLY AS THE VAULT AND VERSION IT WAS SEALED AS, and refuses a record put together from two', () => {
    const rec = startNonceSecret(VAULT, [reader(A)]);
    expect(
      () => openNonceSecrets(rec, 'cd'.repeat(32), A),
      "RED WHEN: one vault's secret is opened as another's"
    ).toThrow(/different vault/);
    expect(
      () => openNonceSecrets({ ...rec, vault: 'cd'.repeat(32) }, 'cd'.repeat(32), A),
      'RED WHEN: a record relabelled with another vault opens: its copy is sealed to its own vault'
    ).toThrow(/would not open/);
    expect(
      () => openNonceSecrets({ ...rec, version: 2 }, VAULT, A),
      'RED WHEN: a version presented as another opens'
    ).toThrow(/filed as version 2/);
    const other = startNonceSecret(VAULT, [reader(A)]);
    const spliced: SealedPool = { ...rec, sealed: other.sealed };
    expect(
      () => openNonceSecrets(spliced, VAULT, A),
      'RED WHEN: a copy from one record opens the body of another'
    ).toThrow(NonceSecretUnreadable);
  });

  it('REFUSES A BODY THAT IS NOT WHAT THE COPY OPENS: another newest secret, another kind of record', () => {
    const s1 = 'a1'.repeat(32);
    const s2 = 'b2'.repeat(32);
    const good = handMade({ record: 'nonce-secret', vault: VAULT, version: 1, epoch: 1, secrets: [s1] }, s1, s1);
    expect(openNonceSecrets(good, VAULT, A).secrets, 'the hand-made record is well formed').toEqual([s1]);
    const otherNewest = handMade({ record: 'nonce-secret', vault: VAULT, version: 1, epoch: 1, secrets: [s2] }, s1, s1);
    expect(
      () => openNonceSecrets(otherNewest, VAULT, A),
      'RED WHEN: a signer deposits under a secret other than the one the other signers were given'
    ).toThrow(/not the one this record is sealed under/);
    const aPool = handMade({ record: 'pool', vault: VAULT, version: 1, epoch: 1, secrets: [s1] }, s1, s1);
    expect(() => openNonceSecrets(aPool, VAULT, A), 'RED WHEN: another kind of record opens as a nonce secret').toThrow(
      /not a nonce secret/
    );
    const twoForOne = handMade(
      { record: 'nonce-secret', vault: VAULT, version: 1, epoch: 1, secrets: [s2, s1] },
      s1,
      s1
    );
    expect(() => openNonceSecrets(twoForOne, VAULT, A), 'RED WHEN: a body with more secrets than epochs opens').toThrow(
      /one secret per epoch/
    );
    const otherVault = handMade(
      { record: 'nonce-secret', vault: 'cd'.repeat(32), version: 1, epoch: 1, secrets: [s1] },
      s1,
      s1
    );
    expect(() => openNonceSecrets(otherVault, VAULT, A), 'RED WHEN: a body naming another vault opens').toThrow(
      /names a different vault/
    );
  });

  it('its length says nothing about how many epochs there have been', () => {
    let rec = startNonceSecret(VAULT, [reader(A), reader(B), reader(C)]);
    const one = rec.sealed.body.length;
    rec = rotateNonceSecret(
      rec,
      VAULT,
      A,
      { remaining: [reader(A), reader(C)], leaving: [reader(B)] },
      newNonceSecret(),
      0
    );
    rec = rotateNonceSecret(rec, VAULT, A, { remaining: [reader(A)], leaving: [reader(C)] }, newNonceSecret(), 0);
    expect(
      rec.sealed.body.length,
      "RED WHEN: the store can count how many signers have left from the record's length"
    ).toBe(one);
  });

  it('ADMITS A SIGNER TO THE SAME SECRET as the next version, taking nobody away', () => {
    const one = startNonceSecret(VAULT, [reader(A), reader(B)]);
    const two = admitToNonceSecret(one, VAULT, A, [reader(C)]);
    expect(two.version).toBe(2);
    const c = openNonceSecrets(two, VAULT, C);
    expect(c.secrets, 'RED WHEN: a new signer is given a secret nobody deposited under').toEqual(
      openNonceSecrets(one, VAULT, A).secrets
    );
    expect(openNonceSecrets(two, VAULT, B).epoch, "RED WHEN: admitting somebody takes somebody else's copy away").toBe(
      1
    );
    expect(
      () => admitToNonceSecret(one, VAULT, C, [reader(C)]),
      'RED WHEN: somebody who cannot open it gives themselves a copy'
    ).toThrow(/no copy is sealed/);
  });

  it('A SIGNER LEAVING STARTS A NEW EPOCH: those who remain open every secret, the leaver keeps only what they had', () => {
    const one = startNonceSecret(VAULT, [reader(A), reader(B)]);
    const before = openNonceSecrets(one, VAULT, B).secrets;
    const two = rotateNonceSecret(one, VAULT, A, { remaining: [reader(A)], leaving: [reader(B)] }, newNonceSecret(), 0);
    const a = openNonceSecrets(two, VAULT, A);
    expect(a.epoch).toBe(2);
    expect(a.secrets[0], 'RED WHEN: rotating forgets the secret old deposits were made under').toBe(before[0]);
    expect(a.secrets[1], 'RED WHEN: the new epoch reuses the secret the leaver knows').not.toBe(before[0]);
    expect(() => openNonceSecrets(two, VAULT, B), 'RED WHEN: the signer who left can open the new epoch').toThrow(
      /no copy is sealed/
    );
    expect(openNonceSecrets(one, VAULT, B).secrets, 'what they had, they keep: accepted').toEqual(before);
    const newest = openNewestNonceSecrets(
      [
        { version: 1, sealed: one },
        { version: 2, sealed: two }
      ],
      VAULT,
      B
    );
    expect(newest.epoch, 'RED WHEN: a leaver is handed anything newer than the version before they left').toBe(1);
    expect(
      openNewestNonceSecrets(
        [
          { version: 1, sealed: one },
          { version: 2, sealed: two }
        ],
        VAULT,
        A
      ).epoch
    ).toBe(2);
    expect(() => openNewestNonceSecrets([{ version: 1, sealed: one }], VAULT, C)).toThrow(/no version filed/);
  });

  it("A ROTATION NAMES EVERY SIGNER, and takes nobody's access without being told to", () => {
    const one = startNonceSecret(VAULT, [reader(A), reader(B), reader(C)]);
    expect(
      () => rotateNonceSecret(one, VAULT, A, { remaining: [reader(A)], leaving: [reader(B)] }, newNonceSecret(), 0),
      'RED WHEN: a signer who is neither leaving nor remaining is dropped silently'
    ).toThrow(/named neither as remaining nor as leaving/);
    expect(
      openNonceSecrets(
        rotateNonceSecret(
          one,
          VAULT,
          A,
          { remaining: [reader(A), reader(B), reader(C)], leaving: [] },
          newNonceSecret(),
          0
        ),
        VAULT,
        C
      ).epoch,
      'RED WHEN: the secret the chain holds cannot be filed because nobody is leaving'
    ).toBe(2);
    expect(
      () =>
        rotateNonceSecret(
          one,
          VAULT,
          A,
          { remaining: [reader(A), reader(B)], leaving: [reader(B), reader(C)] },
          newNonceSecret(),
          0
        ),
      'RED WHEN: a signer both leaves and remains'
    ).toThrow(/both leaving and remaining/);
    expect(
      () =>
        rotateNonceSecret(
          one,
          VAULT,
          A,
          { remaining: [], leaving: [reader(A), reader(B), reader(C)] },
          newNonceSecret(),
          0
        ),
      'RED WHEN: an epoch nobody can open is written'
    ).toThrow(/wrapped to nobody/);
  });
});

describe('the secret the chain holds, filed as the next epoch, and the removals a record counts', () => {
  it('TAKES THE NEW SECRET IN: the epoch filed is the one given, every earlier secret kept, and the count carried', () => {
    const one = startNonceSecret(VAULT, [reader(A), reader(B)], 2);
    const given = newNonceSecret();
    const two = openNonceSecrets(
      rotateNonceSecret(one, VAULT, A, { remaining: [reader(A)], leaving: [reader(B)] }, given, 3),
      VAULT,
      A
    );
    expect(two.secrets, 'RED WHEN: the record files a secret of its own instead of the one the chain holds').toEqual([
      ...openNonceSecrets(one, VAULT, A).secrets,
      given
    ]);
    expect(two.removals, 'RED WHEN: the record is not good for the count it was filed with').toBe(3);
    expect(
      openNonceSecrets(one, VAULT, B).removals,
      'RED WHEN: the first record does not carry the count it was started at'
    ).toBe(2);
  });

  it('REFUSES A SECRET THE VAULT WOULD NOT TAKE, AND ONE ALREADY AN EPOCH', () => {
    const one = startNonceSecret(VAULT, [reader(A)]);
    const who = { remaining: [reader(A)], leaving: [] };
    expect(
      () => rotateNonceSecret(one, VAULT, A, who, 'cd'.repeat(32), 0),
      'RED WHEN: a secret not ending in a zero byte is filed'
    ).toThrow(/thirty-one bytes and a zero/);
    expect(
      () => rotateNonceSecret(one, VAULT, A, who, '00'.repeat(32), 0),
      'RED WHEN: a secret of zeros is filed'
    ).toThrow(/thirty-one bytes and a zero/);
    expect(
      () => rotateNonceSecret(one, VAULT, A, who, openNonceSecrets(one, VAULT, A).secrets[0]!, 0),
      'RED WHEN: an epoch is started with a secret the vault already had'
    ).toThrow(/already one of this vault/);
    expect(
      () => rotateNonceSecret(one, VAULT, A, who, newNonceSecret(), -1),
      'RED WHEN: a count below zero is filed'
    ).toThrow(/whole number/);
  });

  it('A RECORD FILED BEFORE THE COUNT OPENS AS 0, a malformed count does not open, and admit and re-file carry it', () => {
    const s = newNonceSecret();
    const old = handMade({ record: 'nonce-secret', vault: VAULT, version: 1, epoch: 1, secrets: [s] }, s, s);
    expect(
      openNonceSecrets(old, VAULT, A).removals,
      'RED WHEN: a record without the count opens as good for any count'
    ).toBe(0);
    const bad = handMade(
      { record: 'nonce-secret', vault: VAULT, version: 1, epoch: 1, secrets: [s], removals: 1.5 },
      s,
      s
    );
    expect(() => openNonceSecrets(bad, VAULT, A), 'RED WHEN: a count that is not a whole number opens').toThrow(
      /count of removals/
    );
    const one = startNonceSecret(VAULT, [reader(A), reader(B)], 4);
    expect(
      openNonceSecrets(admitToNonceSecret(one, VAULT, A, [reader(C)]), VAULT, C).removals,
      'RED WHEN: giving a signer a copy drops the count'
    ).toBe(4);
    expect(
      openNonceSecrets(refileNonceSecret(one, VAULT, A, 2), VAULT, A).removals,
      'RED WHEN: a re-file drops the count'
    ).toBe(4);
    const counted = openNonceSecrets(refileNonceSecret(one, VAULT, A, 2, 6), VAULT, B);
    expect(counted.removals, 'RED WHEN: the count-only re-file does not carry the count given').toBe(6);
    expect(counted.secrets, 'RED WHEN: the count-only re-file changes the secrets').toEqual(
      openNonceSecrets(one, VAULT, A).secrets
    );
  });

  it('IS BEHIND THE CHAIN ONLY WHILE THE ACCOUNT HAS COUNTED MORE', () => {
    expect(
      secretBehindTheChain({ removals: 1 }, 2),
      'RED WHEN: a removal the secret is not good for lets a deposit through'
    ).toBe(true);
    expect(secretBehindTheChain({ removals: 2 }, 2), 'RED WHEN: a secret good for the count refuses deposits').toBe(
      false
    );
    expect(secretBehindTheChain({ removals: 0 }, 0), 'RED WHEN: a company that never removed anyone is refused').toBe(
      false
    );
  });

  it('A RE-FILE KEEPS EVERY EPOCH: never fewer, never a different earlier one; only the newest may differ', () => {
    const [s1, s2, s3, s4] = [newNonceSecret(), newNonceSecret(), newNonceSecret(), newNonceSecret()];
    expect(
      keepsEveryEpochOf({ secrets: [s1] }, { secrets: [s1, s2] }),
      'RED WHEN: a re-file drops the rotated epoch'
    ).toBe(false);
    expect(
      keepsEveryEpochOf({ secrets: [s1, s3] }, { secrets: [s2, s4] }),
      'RED WHEN: a record of the same count with a different earlier secret is filed over the newest'
    ).toBe(false);
    expect(
      keepsEveryEpochOf({ secrets: [s1] }, { secrets: [s2] }),
      'RED WHEN: the first secret the chain holds cannot replace a fresh one it never held'
    ).toBe(true);
    expect(
      keepsEveryEpochOf({ secrets: [s1, s2, s3] }, { secrets: [s1, s2] }),
      'RED WHEN: a record with an epoch more is refused'
    ).toBe(true);
  });
});
