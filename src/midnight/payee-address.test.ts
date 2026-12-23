/** What a payee address is: one parsed value of one kind, for one network, refused when malformed. */
import { DustAddress, MidnightBech32m, ShieldedCoinPublicKey } from '@midnightntwrk/wallet-sdk-address-format';
import { NETWORK } from 'midnight-identity/network';
import {
  type PayeeAddress,
  payeeAddress,
  payeeOf,
  recipientOf,
  samePayee,
  shortPayee,
  unshieldedPayeeAddress,
  unshieldedPayeeAddressFromKeys
} from 'vaults-core/midnight/payee-address.js';
import { payeeAddressFromKeys } from 'vaults-core/testing/payees.js';
import { describe, expect, it } from 'vitest';

const COIN = 'aa'.repeat(32);
const ENC = 'bb'.repeat(32);
const OTHER_ENC = 'cc'.repeat(32);

/** A shield-addr string carrying the coin key and `encHex` as its raw payload, whatever its width. */
const rawShieldAddress = (encHex: string): string =>
  new MidnightBech32m('shield-addr', 'preview', Buffer.from(COIN + encHex, 'hex')).asString();

const alice = () => payeeAddressFromKeys({ coinPublicKey: COIN, encryptionPublicKey: ENC }, 'preview');

describe('a payee is one value', () => {
  it('carries both keys, and they are the ones that went in', () => {
    const a = alice();
    expect(a.coinPublicKey).toBe(COIN);
    expect(a.encryptionPublicKey).toBe(ENC);
    expect(a.bech32).toMatch(/^mn_shield-addr_preview1/);
  });

  it('re-parses to exactly itself, so the halves always come from the string', () => {
    const a = alice();
    const again = payeeAddress(a.bech32, 'preview');
    expect(again.coinPublicKey).toBe(a.coinPublicKey);
    expect(again.encryptionPublicKey).toBe(a.encryptionPublicKey);
    expect(samePayee(a, again)).toBe(true);
  });

  /* RED WHEN two different encryption keys give one address: a different key must be a different payee. */
  it("cannot be given one payee's coin key and another's reading key", () => {
    const a = payeeAddressFromKeys({ coinPublicKey: COIN, encryptionPublicKey: ENC }, 'preview');
    const b = payeeAddressFromKeys({ coinPublicKey: COIN, encryptionPublicKey: OTHER_ENC }, 'preview');
    expect(samePayee(a, b)).toBe(false);
    expect(a.bech32).not.toBe(b.bech32);
    /* And each still reads back its own pair — neither has borrowed the other's. */
    expect(payeeAddress(a.bech32, 'preview').encryptionPublicKey).toBe(ENC);
    expect(payeeAddress(b.bech32, 'preview').encryptionPublicKey).toBe(OTHER_ENC);
  });

  it('is frozen, so nothing can reach in and change one half afterwards', () => {
    const a = alice();
    expect(Object.isFrozen(a)).toBe(true);
    expect(() => {
      // @ts-expect-error a frozen payee's halves are read-only; this write is the attempt the test expects refused
      a.encryptionPublicKey = OTHER_ENC;
    }).toThrow();
    expect(a.encryptionPublicKey).toBe(ENC);
  });
});

describe('what it refuses', () => {
  it("a typo, because the checksum is the platform's and not ours", () => {
    const a = alice();
    const last = a.bech32.slice(-1);
    const typo = a.bech32.slice(0, -1) + (last === 'q' ? 'p' : 'q');
    expect(() => payeeAddress(typo, 'preview')).toThrow(/not a Midnight address/i);
  });

  it('a coin public key on its own — the half that cannot say who may read', () => {
    /* Encoded through the codec: `MidnightBech32m.encode` reads a symbol `ShieldedCoinPublicKey` does not set, and throws. */
    const cpkOnly = ShieldedCoinPublicKey.codec.encode('preview', ShieldedCoinPublicKey.fromHexString(COIN)).asString();
    expect(cpkOnly).toMatch(/^mn_shield-cpk_preview1/);
    expect(() => payeeAddress(cpkOnly, 'preview')).toThrow(/shield-addr/);
  });

  it('an address for a different network, and it names both', () => {
    const a = alice();
    expect(() => payeeAddress(a.bech32, NETWORK)).toThrow(
      new RegExp(`${NETWORK}[\\s\\S]*preview|preview[\\s\\S]*${NETWORK}`)
    );
  });

  it('nothing at all', () => {
    expect(() => payeeAddress('', 'preview')).toThrow(/required/);
    expect(() => payeeAddress('   ', 'preview')).toThrow(/required/);
  });

  it('refuses an address whose encryption half is wider than 32 bytes, at the parse, before any run is raised', () => {
    /* Built from raw bytes, because the address library will not build a key of the wrong width. */
    const bech32 = rawShieldAddress('bb'.repeat(33));

    expect(() => payeeAddress(bech32, 'preview')).toThrow(/is not a payee address for preview/);
  });

  it('and one narrower than 32 bytes, because a check against one bound is half a check', () => {
    expect(() => payeeAddress(rawShieldAddress('bb'.repeat(31)), 'preview')).toThrow(
      /is not a payee address for preview/
    );
  });

  /* RED WHEN the parser refuses every address: a correct 32-byte pair still parses. */
  it('and a correct pair is still accepted, unchanged', () => {
    const a = alice();
    const again = payeeAddress(a.bech32, 'preview');
    expect(again.encryptionPublicKey).toBe(ENC);
  });

  it('keys that are not 32 bytes of hex', () => {
    const from = (coinPublicKey: string, encryptionPublicKey: string) =>
      payeeAddressFromKeys({ coinPublicKey, encryptionPublicKey }, 'preview');
    expect(() => from('aa', ENC)).toThrow(/coin public key/);
    expect(() => from(COIN, 'nothex'.repeat(10))).toThrow(/encryption public key/);
    expect(() => from(COIN.toUpperCase(), ENC)).toThrow(/lowercase hex/);
  });
});

describe('networks', () => {
  /* RED WHEN a mainnet address carries its network's name: mainnet's segment is left out of the string. */
  it('mainnet omits the segment and still round-trips', () => {
    const a = payeeAddressFromKeys({ coinPublicKey: COIN, encryptionPublicKey: ENC }, 'mainnet');
    expect(a.bech32).toMatch(/^mn_shield-addr1/);
    expect(a.bech32).not.toContain('mainnet');
    expect(payeeAddress(a.bech32, 'mainnet').coinPublicKey).toBe(COIN);
  });

  it('a mainnet address is refused on any other network', () => {
    const a = payeeAddressFromKeys({ coinPublicKey: COIN, encryptionPublicKey: ENC }, 'mainnet');
    expect(() => payeeAddress(a.bech32, 'preview')).toThrow();
  });

  it('every network we know produces an address that reads back', () => {
    for (const n of ['undeployed', 'preview', 'preprod', 'qanet', 'stagenet'] as const) {
      const a = payeeAddressFromKeys({ coinPublicKey: COIN, encryptionPublicKey: ENC }, n);
      expect(a.network).toBe(n);
      expect(payeeAddress(a.bech32, n).encryptionPublicKey).toBe(ENC);
    }
  });
});

describe('showing one to a person', () => {
  it('shows both ends, because a prefix confirms nothing', () => {
    const a = alice();
    const short = shortPayee(a);
    expect(short).toContain('…');
    const [head = '', tail = ''] = short.split('…');
    expect(a.bech32.startsWith(head)).toBe(true);
    expect(a.bech32.endsWith(tail)).toBe(true);
    /* Every address on one network shares this much; the tail is what differs. */
    expect(short.split('…')[0]).toContain('shield-addr');
  });
});

describe('the pair, over many payees', () => {
  it('never crosses between two people', () => {
    const people: PayeeAddress[] = [];
    for (let i = 0; i < 64; i++) {
      const c = i.toString(16).padStart(2, '0').repeat(32);
      const e = (255 - i).toString(16).padStart(2, '0').repeat(32);
      people.push(payeeAddressFromKeys({ coinPublicKey: c, encryptionPublicKey: e }, 'preview'));
    }
    for (const p of people) {
      const reparsed = payeeAddress(p.bech32, 'preview');
      expect(reparsed.coinPublicKey).toBe(p.coinPublicKey);
      expect(reparsed.encryptionPublicKey).toBe(p.encryptionPublicKey);
    }
    expect(new Set(people.map((p) => p.bech32)).size).toBe(64);
  });
});

const USER = 'dd'.repeat(32);
const bob = () => unshieldedPayeeAddressFromKeys({ userAddress: USER }, 'preview');

describe('a payee paid in public money', () => {
  it('carries one key, and it is the one that went in', () => {
    const b = bob();
    expect(b.kind).toBe('unshielded');
    expect(b.userAddress).toBe(USER);
    expect(b.bech32).toMatch(/^mn_addr_preview1/);
  });

  it('re-parses to exactly itself', () => {
    const b = bob();
    const again = unshieldedPayeeAddress(b.bech32, 'preview');
    expect(again.userAddress).toBe(b.userAddress);
    expect(samePayee(b, again)).toBe(true);
  });

  it('is frozen, like the shielded one', () => {
    const b = bob();
    expect(Object.isFrozen(b)).toBe(true);
    expect(() => {
      // @ts-expect-error a frozen payee's address is read-only; this write is the attempt the test expects refused
      b.userAddress = COIN;
    }).toThrow();
  });
});

/**
 * Every test below builds a private and a public payee from the same 32 bytes, so the two key spaces are
 * told apart by the codec, never by bytes that differ.
 */
describe('the two key spaces cannot be read as each other', () => {
  const SAME = '7e'.repeat(32);

  it('THE ONE THAT LOSES THE MONEY: a shielded address is not a public one', () => {
    const shielded = payeeAddressFromKeys({ coinPublicKey: SAME, encryptionPublicKey: ENC }, 'preview');
    expect(() => unshieldedPayeeAddress(shielded.bech32, 'preview')).toThrow(/different key space|Expected type addr/i);
  });

  it('and the reverse: a public address is not a shielded one', () => {
    const publicPayee = unshieldedPayeeAddressFromKeys({ userAddress: SAME }, 'preview');
    expect(() => payeeAddress(publicPayee.bech32, 'preview')).toThrow(/not a payee address|shield-addr/i);
  });

  it('the same 32 bytes make two DIFFERENT payees, and neither is the other', () => {
    const shielded = payeeAddressFromKeys({ coinPublicKey: SAME, encryptionPublicKey: ENC }, 'preview');
    const publicPayee = unshieldedPayeeAddressFromKeys({ userAddress: SAME }, 'preview');

    /* The bytes a circuit would receive ARE identical. That is the hazard. */
    expect(recipientOf(shielded)).toBe(recipientOf(publicPayee));
    /* And nothing else about them is. */
    expect(shielded.kind).not.toBe(publicPayee.kind);
    expect(samePayee(shielded, publicPayee)).toBe(false);
    expect(shielded.bech32).not.toBe(publicPayee.bech32);
  });

  it('the kind comes out of the DECODE and cannot be set', () => {
    const b = bob();
    expect(() => {
      // @ts-expect-error the kind is read-only and fixed by the decode; this write is the attempt the test expects refused
      b.kind = 'shielded';
    }).toThrow();
    expect(unshieldedPayeeAddress(b.bech32, 'preview').kind).toBe('unshielded');
    expect(payeeAddress(alice().bech32, 'preview').kind).toBe('shielded');
  });
});

describe('one pasted string, the right kind out', () => {
  it('reads a shielded address as shielded, with both its keys', () => {
    const p = payeeOf(alice().bech32, 'preview');
    expect(p.kind).toBe('shielded');
    if (p.kind !== 'shielded') throw new Error('unreachable');
    expect(p.coinPublicKey).toBe(COIN);
    expect(p.encryptionPublicKey).toBe(ENC);
  });

  it('reads a public address as public', () => {
    const p = payeeOf(bob().bech32, 'preview');
    expect(p.kind).toBe('unshielded');
    if (p.kind !== 'unshielded') throw new Error('unreachable');
    expect(p.userAddress).toBe(USER);
  });

  /* RED WHEN a third address type falls through to a parse: a dust address read as a user address is unspendable. */
  it('refuses a Midnight address that is not a payee, naming both that are', () => {
    /* A real dust address with a valid checksum, from the platform's own encoder, so it reaches the dispatch. */
    const dust = MidnightBech32m.encode('preview', new DustAddress(0x1234n)).asString();
    expect(dust).toMatch(/^mn_dust_preview1/);
    expect(() => payeeOf(dust, 'preview')).toThrow(/is not a payee/i);
    /* And it names the two that are, because the reader has to know what to ask for. */
    expect(() => payeeOf(dust, 'preview')).toThrow(/shield-addr/);
  });

  it('still refuses a typo, on either kind', () => {
    for (const a of [alice().bech32, bob().bech32]) {
      const last = a.slice(-1);
      expect(() => payeeOf(a.slice(0, -1) + (last === 'q' ? 'p' : 'q'), 'preview')).toThrow();
    }
  });

  it('and an address for another network, on either kind', () => {
    expect(() => payeeOf(bob().bech32, NETWORK)).toThrow(new RegExp(`preview|${NETWORK}`));
  });
});
