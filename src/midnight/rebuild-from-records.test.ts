/* The walk from a vault's deposits and the company's payments, against a history written here by hand: the commitment
 * is a label, so what is tested is which candidates the walk tries and keeps. */
import { coinCommitment } from '@midnightntwrk/ledger-v9';
import { describe, expect, it } from 'vitest';

import { pureCircuits as V } from '../../contracts/managed-vault/contract/index.js';
import { fromHex, type Hex, randomBytes, toHex } from '../core/crypto.js';
import { vaultNoteCommitment } from './note-index.js';
import { type CompanyRecords, compiledOutputCommitment, walkCompanyRecords } from './rebuild-from-records.js';
import { NonceSecretNeeded, NonceSecretNotTheVaults, spentNullifierOf } from './vault-coin-nonces.js';
import type { VaultCoin } from './vault-coins.js';
import { changeNoteOf, splitPiecesOf } from './vault-made-coins.js';
import { nameTheRecord } from './vault-pool-reconciled.js';

const VAULT = 'ab'.repeat(32) as Hex;
const TOKEN = 'aa'.repeat(32) as Hex;
const OTHER_TOKEN = 'ee'.repeat(32) as Hex;
const SECRET = toHex(new Uint8Array(32).fill(3));
/* Every coin a payment or a split makes is named under the vault's secret, as a device holding it names it. */
const UNDER = { circuits: V, vault: VAULT, secret: SECRET };
const NONCE_SECRETS = { secrets: [SECRET], commitment: toHex(V.secretCommitmentOf(fromHex(VAULT), fromHex(SECRET))) };
/** The vault's split journal entry for a split of `amount` out of `c`, as `splitNote` writes it. */
const journalled = (c: VaultCoin, amount: bigint): [string, string] => {
  const spent = spentNullifierOf(V, VAULT, c);
  return [spent, toHex(V.maskedAmountOf(amount, V.splitMaskOf(fromHex(SECRET), fromHex(spent))))];
};
const label = (c: VaultCoin, vault: Hex = VAULT) => `${vault}|${c.nonce}|${c.token}|${c.value}`;
/** A live deposit note, as the vault's deposit records open to it. */
const dep = (value: bigint, token: Hex = TOKEN): VaultCoin => ({ nonce: toHex(randomBytes(32)), token, value });
const piece = (c: VaultCoin, amount: bigint): VaultCoin => splitPiecesOf(c, amount, UNDER)[0];
const walk = (
  deposits: VaultCoin[],
  made: VaultCoin[],
  records: CompanyRecords,
  splitJournal = new Map<string, string>()
) =>
  walkCompanyRecords({
    vault: VAULT,
    deposits,
    records,
    everCreated: new Set(made.map((c) => label(c))),
    commitmentOf: label,
    nonceSecrets: NONCE_SECRETS,
    splitJournal
  });

describe("walking a company's records against everything the chain made for the vault", () => {
  it('names deposits, the change each payment left and the pieces a split made, through notes long since spent', async () => {
    /* 1,000 in; change of 750, then of 50 (reachable only through two spent notes); a split of 20 out of the 50, leaving 30. */
    const d1 = dep(1_000n);
    const c1 = changeNoteOf(d1, 250n, UNDER)!;
    const c2 = changeNoteOf(c1, 700n, UNDER)!;
    const p = piece(c2, 20n);
    const c3 = splitPiecesOf(c2, 20n, UNDER)[1];
    const w = await walk(
      [d1],
      [d1, c1, c2, p, c3],
      {
        paid: [
          { token: TOKEN, amount: 250n },
          { token: TOKEN, amount: 700n },
          { token: TOKEN, amount: 20n }
        ]
      },
      new Map([journalled(c2, 20n)])
    );
    expect(w.coins, 'RED WHEN: a note is only found when the vault still holds its parent').toEqual([
      d1,
      c1,
      c2,
      c3,
      p
    ]);
    expect(w.found).toEqual({ deposits: 1, changes: 3, pieces: 1 });
  });

  it('keeps tokens apart: an amount paid in one token is never tried against a note of another', async () => {
    const g = dep(1_000n, TOKEN);
    const e = dep(1_000n, OTHER_TOKEN);
    const eChange = changeNoteOf(e, 400n, UNDER)!;
    const w = await walk([g, e], [g, e, eChange], { paid: [{ token: OTHER_TOKEN, amount: 400n }] });
    expect(w.coins).toEqual([g, e, eChange]);
    /* One payment amount against the OTHER_TOKEN note, then against its change; a split's piece is read from the journal. */
    expect(w.checks, "RED WHEN: a payment in one token is tried against the other token's notes").toBe(1 + 1);
  });

  it('does not try an amount at least as large as the note: an exact spend leaves no change and a split must leave some', async () => {
    const d = dep(100n);
    const w = await walk([d], [d], {
      paid: [
        { token: TOKEN, amount: 100n },
        { token: TOKEN, amount: 150n }
      ]
    });
    expect(w.checks, 'RED WHEN: amounts that cannot have left change are tried').toBe(0);
  });

  it('tries a recorded amount ONCE however many times the books repeat it', async () => {
    const d = dep(100n);
    const once = await walk([d], [d], { paid: [{ token: TOKEN, amount: 40n }] });
    const thrice = await walk([d], [d], {
      paid: [
        { token: TOKEN, amount: 40n },
        { token: TOKEN, amount: 40n }
      ]
    });
    expect(thrice.checks, 'RED WHEN: a monthly payment of one amount multiplies the walk by the months').toBe(
      once.checks
    );
    expect(once.checks, "RED WHEN: a split's piece is guessed from the amounts paid").toBe(1);
  });

  it('REFUSES a payment of nothing, and a token in a second spelling', async () => {
    await expect(walk([], [], { paid: [{ token: TOKEN, amount: 0n }] })).rejects.toThrow(/payment of nothing/);
    await expect(
      walk([], [], { paid: [{ token: TOKEN.toUpperCase(), amount: 1n }] }),
      'RED WHEN: a second spelling of a token is carried into a coin'
    ).rejects.toThrow(/64 lower-case hex/);
    await expect(walk([], [], { paid: [{ token: `0x${TOKEN}`, amount: 1n }] })).rejects.toThrow(/64 lower-case hex/);
  });

  it('NAMES A CHANGE ONLY UNDER THE SECRET IT WAS MADE UNDER, through a rotation: every secret the record holds is tried', async () => {
    const NEWER = toHex(new Uint8Array(32).fill(5));
    const now = { secrets: [SECRET, NEWER], commitment: toHex(V.secretCommitmentOf(fromHex(VAULT), fromHex(NEWER))) };
    const d = dep(1_000n);
    const before = changeNoteOf(d, 300n, UNDER)!; // made under the older secret
    const after = changeNoteOf(before, 200n, { ...UNDER, secret: NEWER })!; // made under the newer one
    const records = {
      paid: [
        { token: TOKEN, amount: 300n },
        { token: TOKEN, amount: 200n }
      ]
    };
    const made = new Set([d, before, after].map((c) => label(c)));
    const run = (nonceSecrets: typeof now) =>
      walkCompanyRecords({
        vault: VAULT,
        deposits: [d],
        records,
        everCreated: made,
        commitmentOf: label,
        nonceSecrets,
        splitJournal: new Map()
      });
    expect(
      (await run(now)).coins,
      /* RED WHEN only the newest secret is tried */ 'RED WHEN: a change made under a secret since rotated loses its name'
    ).toEqual([d, before, after]);
    /* RED WHEN a coin is named under a secret the record does not hold */
    expect(
      (await run({ ...now, secrets: [NEWER] })).coins,
      'RED WHEN: a change is named under a secret that did not make it'
    ).toEqual([d]);
  });

  it("REFUSES BY NAME to name what payments made without the vault's secret, with secrets that are not the vault's, or without its split journal", async () => {
    const records = { paid: [{ token: TOKEN, amount: 40n }] };
    const base = { vault: VAULT, deposits: [dep(100n)], records, everCreated: new Set<string>(), commitmentOf: label };
    await expect(
      walkCompanyRecords(base) /* RED WHEN a walk of payments goes on without the secret */,
      'RED WHEN: payments are walked without the secret, so every change they left is silently unnamed'
    ).rejects.toThrow(NonceSecretNeeded);
    await expect(
      walkCompanyRecords({
        ...base,
        nonceSecrets: { ...NONCE_SECRETS, secrets: [toHex(new Uint8Array(32).fill(4))] },
        splitJournal: new Map()
      }),
      /* RED WHEN the secrets are not checked against the vault's commitment */
      "RED WHEN: a record none of whose secrets is the vault's is walked as though it were"
    ).rejects.toThrow(NonceSecretNotTheVaults);
    await expect(
      walkCompanyRecords({ ...base, nonceSecrets: NONCE_SECRETS }),
      /* RED WHEN a missing split journal is read as an empty one */
      'RED WHEN: a journal that was not read is taken for a vault that never split'
    ).rejects.toThrow(/split journal was not given/);
  });

  it("a coin found this way is named as the company's own records", () => {
    expect(
      nameTheRecord({ kind: 'company records' }),
      'RED WHEN: a coin named from the books is called a journal line or a version'
    ).toBe("the company's own records");
  });

  it("reads the history by the ledger's commitment in any spelling", async () => {
    const d = dep(100n);
    const change = changeNoteOf(d, 40n, UNDER)!;
    const w = await walkCompanyRecords({
      vault: VAULT,
      deposits: [d],
      records: { paid: [{ token: TOKEN, amount: 40n }] },
      everCreated: new Set([label(change).toLowerCase()]),
      commitmentOf: (c) => `0x${label(c).toUpperCase()}`,
      nonceSecrets: NONCE_SECRETS,
      splitJournal: new Map()
    });
    expect(w.coins, 'RED WHEN: a commitment spelled otherwise than the history names nothing').toEqual([d, change]);
  });

  it('KEEPS EVERY DEPOSIT IT IS GIVEN, ONCE, AS A DEPOSIT, WITHOUT A RECORDED AMOUNT', async () => {
    const [a, b] = [dep(100n), dep(300n)];
    const w = await walk([a, b, a], [], { paid: [] });
    expect(w.coins, 'RED WHEN: a live deposit the chain opened is dropped, or kept twice').toEqual([a, b]);
    expect(w.found).toEqual({ deposits: 2, changes: 0, pieces: 0 });
    expect(w.checks, 'RED WHEN: a deposit opened from its record is put to the history again').toBe(0);
  });
});

describe('the commitment a rebuild asks the compiled contract for', () => {
  it("IS THE LEDGER'S OWN, for coins of every shape", async () => {
    const ask = await compiledOutputCommitment();
    const coins: VaultCoin[] = [
      { nonce: toHex(randomBytes(32)), token: TOKEN, value: 1n },
      { nonce: toHex(randomBytes(32)), token: OTHER_TOKEN, value: (1n << 128n) - 1n },
      ...Array.from({ length: 6 }, (_, i) => ({
        nonce: toHex(randomBytes(32)),
        token: toHex(randomBytes(32)),
        value: BigInt(1_000 * (i + 1))
      }))
    ];
    for (const coin of coins) {
      const vault = toHex(randomBytes(32)) as Hex;
      expect(
        ask(coin, vault),
        "RED WHEN: the contract's commitment is not the one the ledger records, so a walk through it names nothing"
      ).toBe(await vaultNoteCommitment(coin, vault));
    }
  });

  it("IS THE LEDGER'S OWN FOR A COIN TO A PERSON TOO, so the contract's copy of the standard library's commitment is the ledger's", () => {
    for (let i = 0; i < 8; i += 1) {
      const coin = { nonce: randomBytes(32), color: randomBytes(32), value: BigInt(1 + i) << BigInt(8 * i) };
      const person = toHex(randomBytes(32));
      expect(
        toHex(V.coinCommitmentOf(coin, fromHex(person), true)),
        "RED WHEN: the vault's coinCommitmentOf hashes a domain, a field or the recipient's kind otherwise than ledger-v9"
      ).toBe(coinCommitment({ type: toHex(coin.color), nonce: toHex(coin.nonce), value: coin.value }, person));
    }
  });

  it("differs by vault, so one vault's history never names another's coin", async () => {
    const ask = await compiledOutputCommitment();
    const coin = { nonce: toHex(randomBytes(32)), token: TOKEN, value: 5n };
    expect(ask(coin, VAULT)).not.toBe(ask(coin, 'cd'.repeat(32) as Hex));
  });
});
