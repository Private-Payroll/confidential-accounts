/** The keys made from a phrase: the money keys are the ones other Midnight wallets make, and no other key is one of them. */
import { DustSecretKey, ZswapSecretKeys } from '@midnightntwrk/ledger-v9';
import { TEST_MNEMONIC, WalletSeeds } from '@midnightntwrk/testkit-js';
import {
  MidnightBech32m,
  ShieldedAddress,
  ShieldedCoinPublicKey,
  ShieldedEncryptionPublicKey
} from '@midnightntwrk/wallet-sdk-address-format';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { HDKey } from '@scure/bip32';
import { describe, expect, it } from 'vitest';

import type { AuthorityKey, MoneyKey, Purpose } from './derivation.js';
import {
  DerivationError,
  type DerivationFailure,
  identityFromSecret,
  identityFromWords,
  newSecret,
  Purposes,
  SECRET_BYTES,
  secretFromWords,
  seedFromWords,
  slip21KeyAt,
  wordsFromSecret
} from './derivation.js';

/* Midnight's own test phrase and its own derivation of it, never values of ours: those would only agree with themselves. */
const theirs = WalletSeeds.fromMnemonic(TEST_MNEMONIC);
const ours = identityFromWords(TEST_MNEMONIC);

const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');
/** What a refusal carries, for `toThrow`. */
const refusedAs = (code: DerivationFailure): unknown => expect.objectContaining({ name: 'DerivationError', code });

describe('the same phrase produces the same wallet here as in testkit', () => {
  it('produces the same 64-byte seed', () => {
    /* The stretch itself, with no passphrase: a 32-byte seed is accepted too, and opens another wallet in silence. */
    expect(hex(seedFromWords(TEST_MNEMONIC))).toBe(theirs.masterSeed);
    expect(seedFromWords(TEST_MNEMONIC)).toHaveLength(64);
  });

  it('produces the same shielded key — the one salaries are paid to', () => {
    expect(hex(ours.money.zswap)).toBe(hex(theirs.shielded));
  });

  it('produces the same unshielded key', () => {
    expect(hex(ours.money.night)).toBe(hex(theirs.unshielded));
  });

  it('produces the same dust key', () => {
    expect(hex(ours.money.dust)).toBe(hex(theirs.dust));
  });

  it('every money key is 32 bytes', () => {
    for (const key of [ours.money.zswap, ours.money.night, ours.money.dust]) {
      expect(key).toHaveLength(32);
    }
  });

  it('produces the same payee ADDRESS, which is what a payer actually uses', () => {
    const address = (seed: Uint8Array): string => {
      const zswap = ZswapSecretKeys.fromSeed(seed);
      return MidnightBech32m.encode(
        'testnet',
        new ShieldedAddress(
          ShieldedCoinPublicKey.fromHexString(zswap.coinPublicKey),
          ShieldedEncryptionPublicKey.fromHexString(zswap.encryptionPublicKey)
        )
      ).asString();
    };
    expect(address(ours.money.zswap)).toBe(address(theirs.shielded));
    expect(address(ours.money.zswap)).toMatch(/^mn_shield-addr_testnet1/u);
  });

  it('produces a dust key the ledger accepts', () => {
    expect(() => DustSecretKey.fromSeed(ours.money.dust)).not.toThrow();
  });
});

describe('the words and the secret are the same thing in two formats', () => {
  it('round-trips a secret through its words', () => {
    const secret = newSecret();
    expect(secret).toHaveLength(SECRET_BYTES);
    expect(hex(secretFromWords(wordsFromSecret(secret)))).toBe(hex(secret));
  });

  it('reaches the same wallet from the secret as from the words', () => {
    const secret = secretFromWords(TEST_MNEMONIC);
    const fromSecret = identityFromSecret(secret);
    expect(fromSecret.words.join(' ')).toBe(TEST_MNEMONIC);
    expect(hex(fromSecret.money.zswap)).toBe(hex(ours.money.zswap));
  });

  it('gives back twenty-four words', () => {
    expect(wordsFromSecret(newSecret())).toHaveLength(24);
  });

  it('recovers the words after a round trip, which is why the SMALL number is split', () => {
    /* Pieces are cut from the 32-byte secret, not the 64-byte seed, so somebody who recovers can be shown their words. */
    const secret = secretFromWords(TEST_MNEMONIC);
    expect(wordsFromSecret(secret).join(' ')).toBe(TEST_MNEMONIC);
  });
});

describe('the failures are loud, because the silent ones are the dangerous ones', () => {
  it('refuses a phrase with a mistyped word rather than opening another wallet', () => {
    const broken = TEST_MNEMONIC.replace(/diesel$/u, 'dieseel');
    expect(() => identityFromWords(broken)).toThrow(refusedAs('not-a-recovery-phrase'));
  });

  it('refuses a phrase whose words are all real but reordered', () => {
    /* Only the checksum catches this. A rotated phrase passes it once in 256, so another test phrase could turn this red. */
    const words = TEST_MNEMONIC.split(' ');
    const reordered = [words[words.length - 1], ...words.slice(0, -1)].join(' ');
    expect(() => identityFromWords(reordered)).toThrow(DerivationError);
  });

  it('refuses a secret of the wrong length, including the 64-byte seed', () => {
    expect(() => identityFromSecret(seedFromWords(TEST_MNEMONIC))).toThrow(refusedAs('secret-wrong-length'));
    expect(() => identityFromSecret(new Uint8Array(16))).toThrow(DerivationError);
  });

  it('refuses a valid TWELVE-word phrase, because its recovery is already dead', () => {
    /* A wallet of twelve words is real and portable, and its recovery pieces could never be put together again. */
    const twelve = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
    expect(secretFromWords(twelve)).toHaveLength(16);
    expect(() => identityFromWords(twelve)).toThrow(refusedAs('not-a-recovery-phrase'));
    expect(() => identityFromWords(twelve)).toThrow(/24/u);
  });

  it('accepts a phrase however it was pasted', () => {
    const messy = `  ${TEST_MNEMONIC.toUpperCase().replace(/ /gu, '\n  ')}  `;
    expect(hex(identityFromWords(messy).money.zswap)).toBe(hex(ours.money.zswap));
  });

  it('accepts the words as an array as well as a string', () => {
    expect(hex(identityFromWords(TEST_MNEMONIC.split(' ')).money.zswap)).toBe(hex(ours.money.zswap));
  });
});

describe('every account is the wallet another Midnight wallet makes at the same number', () => {
  /* Worked out once from the test phrase, outside this code: by the Lace wallet's own files, and again by the reference code of
   * Midnight's wallet specification. */
  const RECORDED = [
    {
      account: 0,
      zswap: '2beacb32905e6033722884bd597034ab8f260fa54fb59d49a40ebff8db4a6f76',
      dust: '93d9f7becac7ac27bff24c70084866e9578964aee47bcb34ef2ef8a0e009d8c2',
      night: '5542af354abce65485d9900412ff22c09d8432834decf71b44c4c45f3af9d355'
    },
    {
      account: 1,
      zswap: '7ed728919eda46db98a24126f6754b19538bfe6e53cf50d5f56ed4bc0f312bfb',
      dust: 'a4358ff3eea4c2dafc8147ed8e831408372e26a55b0285893ffafdd61d4a8ca8',
      night: 'cdb4b2c9e2d832998ee80d293bebfd7f630984b73bbd7f493311be6cc6025205'
    },
    {
      account: 2,
      zswap: '2c9674593056844776f5eb66cd415b69e18d9735e4decbff3269886fff195932',
      dust: 'e8fa7829b6b2d354f5c5420a01104876648d72cd653cc90f7466190562ad984c',
      night: 'de8c4c87f7355bd92af4bde4fc38a1c85da34654e1583ccc8a5592e59ffe189c'
    },
    {
      account: 10,
      zswap: 'beb8a2dd553c864cd0ed68e497412bc014fcfe6c6c6a126ed34b55663ce652cd',
      dust: '09326c6ba3cd46bd526098051ddf165ffc2e237a6dc29d66f5e8cc52c16fa169',
      night: 'd2271314b014f2c71b115ea4013a643636a49bcdf7ff5335b3767b5b6bc9d2b7'
    },
    {
      account: 49,
      zswap: 'bb5a2827d1c01a56556efd4c3cd44fd1e25995e263900d9bea40230016ed4d4b',
      dust: '31432a602b94c16a740b65061a3b070db6870f9256aadb347709b0f56fb44abc',
      night: '640f587f7b7be6c65f0963154c2a35150aa387607332b564b519ea90d81522d1'
    }
  ] as const;

  it.each(RECORDED)('account $account has the recorded three keys', ({ account, zswap, dust, night }) => {
    /* RED WHEN: an account is refused, or derived at any path but m/44'/2400'/account'/role/0. */
    const keys = ours.moneyAt(account);
    expect({ zswap: hex(keys.zswap), dust: hex(keys.dust), night: hex(keys.night) }).toEqual({ zswap, dust, night });
  });
});

describe('SLIP-0021, by its own published examples', () => {
  const SEED = Buffer.from(
    'c76c4ac4f4e4a00d6b274d5c39c700bb4a7ddc04fbc6f78e85ca75007b5b495f74a9043eeb77bdd53aa6fc3a0e31462270316fa04b8c19114c8798706cd02ac8',
    'hex'
  );

  it.each([
    [[], 'dbf12b44133eaab506a740f6565cc117228cbf1dd70635cfa8ddfdc9af734756'],
    [['SLIP-0021'], '1d065e3ac1bbe5c7fad32cf2305f7d709dc070d672044a19e610c77cdf33de0d'],
    [['SLIP-0021', 'Master encryption key'], 'ea163130e35bbafdf5ddee97a17b39cef2be4b4f390180d65b54cf05c6a82fde'],
    [['SLIP-0021', 'Authentication key'], '47194e938ab24cc82bfa25f6486ed54bebe79c40ae2a5a32ea6db294d81861a6']
  ])('the key at %j', (labels, key) => {
    /* RED WHEN: the tree starts under another HMAC key, a label loses its leading 0 byte, or the wrong half is the key. */
    expect(hex(slip21KeyAt(SEED, labels))).toBe(key);
  });
});

describe('the keys that are not money', () => {
  /** Read off the object, so a purpose added there is checked here without being named. */
  const EVERY_PURPOSE: readonly Purpose[] = Object.values(Purposes);

  /* The keys at index 0 and 1 of the test phrase, by the purpose's own word: worked out with Python's hmac and hashlib, sharing no
   * code with this package. A new purpose needs its two here. */
  const VECTORS: Readonly<Record<string, readonly [string, string]>> = {
    login: [
      '4d470940c8edadd6ce7629c46b29690ef8ad968834d79d5baf4ea74c773c53ef',
      '5eced3689aca1efa102ac07e0bde6a242e2875df02493502ef48d35bb97e7e3d'
    ],
    device: [
      'a00a8147073a955fa46e987ee0e82f0e2a78d483bd79205495e92361ea0337fc',
      '0619d9a2b8beeaca0b7456beb26a861adcbb6fa8654b7472e445a7cbb9c12405'
    ],
    seat: [
      '58dbe3519e09858eed8532e944c880acc29a2295a11173e1c314bd66cb115d9f',
      'f1597cba61be67b2a98b2dc37a2a0c97dbae09ee98e03a168c6c19a0629aff2b'
    ],
    recovery: [
      'd9bc99bc7d67f757370c2f1f5a6fcade2bedb2816a814cfd429d7dde3a4a2fed',
      '577d7a559d4723150fb69fb8d45e6c49bfd457e42d233260c7877fff59737dfe'
    ],
    profile: [
      '69922e4db08e81ab1ed7749ca008a8ebb5d434d7f0253436aea800a1443d1945',
      '3a7ed92df9e6f0377e39412bda72fdae98035dd4e8b50ae78a54f37bb4e79d19'
    ],
    unlock: [
      '5a719b65a308a86f473253e0448a0eff6c71b34a2fee8ec81d51522f17c83b2a',
      '476e316ee0d3b4441e1c5797ef70a17dd72e5da3a8319b095dc6991aab011700'
    ],
    inbox: [
      '22fc8c2f1cb360b1008b05145e71d8aa2f4aed7442ec6b2cf639a2fd30bec3a0',
      'defeb9ae95f97cf8bd008b8fa68d3c568f413516158362709c16f77836ed0869'
    ],
    keyring: [
      '5004c20ed457dce97692601d13b04e12c79820a9c85b3ea2cf94af16a57ed411',
      '014dd2e803a9b4c7afac460739040cce304865458183969faac40af60795e0fc'
    ],
    maintenance: [
      '8293198a844c475190208771b3955590f5687cf5a689f6e5c0edbe01e2f2602c',
      '38c75cb9cf4da2a203a016c3825c6d1d189bceaadbb4c5c2b0e3cd9a1b80b695'
    ],
    reader: [
      '05e3cdf161dc9830e31679ce8e35933c219a3eae8fb4d2ecc9cdc34c0559d882',
      '87183bfc833e09141f9f4646ca2add4af5092b3e1cacd2841c2ba61af7c2c200'
    ]
  };

  it('every purpose has a recorded vector, and every vector a purpose', () => {
    expect(Object.keys(VECTORS).sort()).toEqual([...EVERY_PURPOSE].sort());
  });

  it.each(EVERY_PURPOSE)('the %s keys are the recorded ones', (purpose) => {
    /* RED WHEN: a purpose's word, the first label or the way a number is written changes, and every such key with it. */
    expect([0, 1].map((index) => hex(ours.authority(purpose, index)))).toEqual(VECTORS[purpose]);
  });

  it('an index above nine is written as a plain decimal', () => {
    /* RED WHEN: a number of two digits is written in any other way, padded or in another base. */
    expect(hex(ours.authority('login', 10))).toBe('dc3ff61256136b08e517b1599731f72528793ca68129fbfb44995acb717f9125');
  });

  it('none is a money key at any account, nor made from one', () => {
    /* RED WHEN: an authority key is taken from the wallet's own tree, at any account a wallet offers. */
    const root = HDKey.fromMasterSeed(seedFromWords(TEST_MNEMONIC));
    const salt = new TextEncoder().encode('midnight-identity/authority/v1');
    const authority = new Set(
      EVERY_PURPOSE.flatMap((purpose) => [0, 1, 2].map((index) => hex(ours.authority(purpose, index))))
    );
    expect(authority.size).toBe(EVERY_PURPOSE.length * 3);
    let walked = 0;
    for (const account of [...Array.from({ length: 50 }, (_, i) => i), 2 ** 31 - 1]) {
      for (const role of [0, 1, 2, 3, 4]) {
        for (const index of [0, 1, 2]) {
          const key = root.derive(`m/44'/2400'/${account}'/${role}/${index}`).privateKey;
          if (key === null) throw new Error('no key at that path');
          expect(authority.has(hex(key)), `${account}/${role}/${index}`).toBe(false);
          for (const purpose of EVERY_PURPOSE) {
            const expanded = hkdf(sha256, key, salt, new TextEncoder().encode(`${purpose}/0`), 32);
            expect(authority.has(hex(expanded)), `${account}/${role}/${index} for ${purpose}`).toBe(false);
          }
          walked += 1;
        }
      }
    }
    expect(walked).toBe(51 * 5 * 3);
  }, 60_000);

  it('gives a different 32-byte key for every purpose and every index', () => {
    const indices = [0, 1, 2, 7, 41, 1000];
    const keys = EVERY_PURPOSE.flatMap((purpose) => indices.map((index) => ours.authority(purpose, index)));
    expect(keys.every((key) => key.length === 32)).toBe(true);
    expect(new Set(keys.map(hex)).size).toBe(EVERY_PURPOSE.length * indices.length);
  });

  it('is the same key every time for the same purpose and index', () => {
    expect(hex(ours.authority(Purposes.Seat, 3))).toBe(
      hex(identityFromWords(TEST_MNEMONIC).authority(Purposes.Seat, 3))
    );
  });

  it('refuses an index outside the range, rather than returning something', () => {
    for (const bad of [-1, 1.5, 2 ** 31, Number.MAX_SAFE_INTEGER, NaN]) {
      expect(() => ours.authority(Purposes.Login, bad)).toThrow(DerivationError);
    }
    expect(() => ours.authority(Purposes.Login, 2 ** 31 - 1)).not.toThrow();
  });
});

describe('a money key and an authority key cannot be swapped', () => {
  /* The typecheck is the test: both are 32 bytes, and a salary paid to an authority key's address reaches no wallet. */
  it('is a compile-time refusal, not a runtime one', () => {
    const money: MoneyKey = ours.money.zswap;
    const authority: AuthorityKey = ours.authority(Purposes.Login, 0);

    // @ts-expect-error an authority key is not a money key
    const notMoney: MoneyKey = authority;
    // @ts-expect-error a money key is not an authority key
    const notAuthority: AuthorityKey = money;
    // @ts-expect-error and neither can be conjured from bare bytes
    const notEither: MoneyKey = new Uint8Array(32);

    expect([notMoney, notAuthority, notEither].every((k) => k.length === 32)).toBe(true);
  });
});

describe('a different phrase is a different wallet', () => {
  it('does not collide', () => {
    const a = identityFromSecret(newSecret());
    const b = identityFromSecret(newSecret());
    expect(hex(a.money.zswap)).not.toBe(hex(b.money.zswap));
    expect(a.words.join(' ')).not.toBe(b.words.join(' '));
  });
});
