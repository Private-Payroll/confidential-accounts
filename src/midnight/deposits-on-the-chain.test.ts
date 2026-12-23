import {
  type AlignedValue,
  type CompactType,
  CompactTypeBytes,
  CompactTypeJubjubPoint,
  ContractState,
  createConstructorContext,
  ecMulGenerator,
  StateMap,
  StateValue
} from '@midnight-ntwrk/compact-runtime';
import { Contract, type DepositRecord, ledger, pureCircuits as P } from 'vaults-contracts/vault';
import { toHex } from 'vaults-core/core/crypto.js';
import { depositCoinFor, depositReferenceOf, depositsOpened } from 'vaults-core/midnight/deposits-on-the-chain.js';
import { secretsWalkedBack } from 'vaults-core/midnight/secret-copies-on-the-chain.js';
import type { VaultCoin } from 'vaults-core/midnight/vault-coins.js';
import { aVaultStateWith } from 'vaults-core/testing/a-vault-started-here.js';
import { aDepositRecordedUnder, depositRecordValue } from 'vaults-core/testing/a-vault-that-takes-a-deposit.js';
import { describe, expect, it } from 'vitest';

const bytes = (n: number) => new Uint8Array(32).fill(n);
const secretOf = (n: number) => Uint8Array.from(bytes(n), (b, i) => (i === 31 ? 0 : b));
const VAULT = bytes(0x5a);
const FIRST = secretOf(0x51);
const NEXT = secretOf(0x52);
const TOKEN = Uint8Array.from({ length: 32 }, (_, i) => 0xc0 + i);
const BYTES32 = new CompactTypeBytes(32);

const aligned = <T>(type: CompactType<T>, value: T): AlignedValue => ({
  value: type.toValue(value),
  alignment: type.alignment()
});
const mapOf = (entries: readonly (readonly [Uint8Array, AlignedValue])[]): StateValue =>
  StateValue.newMap(
    entries.reduce((m, [k, v]) => m.insert(aligned(BYTES32, k), StateValue.newCell(v)), new StateMap())
  );

const commitmentOf = (secret: Uint8Array) => P.secretCommitmentOf(VAULT, secret);
const keyOf = (secret: Uint8Array) => ecMulGenerator(P.depositScalarOf(secret));
const money = (value: bigint) => ({ token: toHex(TOKEN), value });

type Entry = readonly [held: Uint8Array, record: DepositRecord];

/** The vault's ledger as the chain serves it: its secret now, each secret's deposit key, the links back, the records. */
const chainWith = async (a: { now: Uint8Array; secrets: readonly Uint8Array[]; deposits: readonly Entry[] }) => {
  const noWitness = (): never => {
    throw new Error('no circuit runs here');
  };
  const made = await new Contract({ noteToSpend: noWitness, nonceSecret: noWitness }).initialState(
    createConstructorContext({}, '0'.repeat(64)),
    { bytes: bytes(0x0c) }
  );
  const links = a.secrets
    .slice(1)
    .map((s, i) => [commitmentOf(s), aligned(BYTES32, P.sealedEarlierOf(a.secrets[i]!, s))] as const);
  const state = await aVaultStateWith(made.currentContractState.serialize(), {
    nonceCommitment: StateValue.newCell(aligned(BYTES32, commitmentOf(a.now))),
    depositKeys: mapOf(a.secrets.map((s) => [commitmentOf(s), aligned(CompactTypeJubjubPoint, keyOf(s))])),
    earlierSecrets: mapOf(links),
    deposits: mapOf(a.deposits.map(([held, r]) => [held, depositRecordValue(r)]))
  });
  return ledger(ContractState.deserialize(state).data);
};

/** What the vault's `deposit` writes for `coin` paid with `sender` against `secret`'s key, by its compiled circuits. */
const depositedUnder = (secret: Uint8Array, coin: VaultCoin, sender: bigint, reference: Uint8Array): Entry => {
  const made = aDepositRecordedUnder(VAULT, secret, coin, sender, reference);
  expect(made.coin.nonce, "RED WHEN: the payer's nonce is not the one deposit checks").toBe(coin.nonce);
  return [made.held, made.record];
};

describe('a private deposit, made against the chain and opened from it', () => {
  it("OPENS A RECORD THE VAULT'S CIRCUIT WROTE INTO THE COIN IT HOLDS, SO THE NOTE CAN BE SPENT", async () => {
    const before = await chainWith({ now: FIRST, secrets: [FIRST], deposits: [] });
    const { coin, sender } = depositCoinFor(before, P, money(1_000n));
    const entry = depositedUnder(FIRST, coin, sender, depositReferenceOf());
    const after = await chainWith({ now: FIRST, secrets: [FIRST], deposits: [entry] });
    const { opened, unopened } = depositsOpened(after, P, { vault: toHex(VAULT), secrets: [toHex(FIRST)] });
    expect(unopened).toEqual([]);
    expect(
      opened.map((d) => d.coin),
      'RED WHEN: the opened coin is not the one deposited'
    ).toEqual([coin]);
    expect(opened[0]!.held, 'RED WHEN: the opened coin is not the note spendHeldAs finds').toBe(toHex(entry[0]));
  });

  it("KEEPS A REFERENCE WHOSE LAST BYTE IS NOT ZERO, AS THE RECORD DROPS ONLY THE PLACED REFERENCE'S BYTE 31", async () => {
    const reference = Uint8Array.from({ length: 31 }, (_, i) => 0x10 + i);
    const chain = await chainWith({ now: FIRST, secrets: [FIRST], deposits: [] });
    const { coin, sender } = depositCoinFor(chain, P, money(7n));
    const entry = depositedUnder(FIRST, coin, sender, depositReferenceOf(reference));
    const after = await chainWith({ now: FIRST, secrets: [FIRST], deposits: [entry] });
    const { opened } = depositsOpened(after, P, { vault: toHex(VAULT), secrets: [toHex(FIRST)] });
    expect(toHex(opened[0]!.reference), 'RED WHEN: the device places the reference after a free first byte').toBe(
      toHex(reference)
    );
  });

  it('OPENS A DEPOSIT MADE BEFORE A SIGNER LEFT AND THE SECRET WAS REPLACED, FROM THE CHAIN AND THE NEWEST SECRET', async () => {
    const chain = await chainWith({ now: FIRST, secrets: [FIRST], deposits: [] });
    const { coin, sender } = depositCoinFor(chain, P, money(400n));
    const entry = depositedUnder(FIRST, coin, sender, depositReferenceOf());
    const rotated = await chainWith({ now: NEXT, secrets: [FIRST, NEXT], deposits: [entry] });
    const { secrets } = secretsWalkedBack(rotated, P, {
      vault: toHex(VAULT),
      commitment: toHex(rotated.nonceCommitment),
      secrets: [toHex(NEXT)]
    });
    const { opened, unopened } = depositsOpened(rotated, P, { vault: toHex(VAULT), secrets });
    expect(unopened, 'RED WHEN: the rebuild tries only the secret the vault holds now').toEqual([]);
    expect(opened.map((d) => d.coin)).toEqual([coin]);
  });

  it('LEAVES A RECORD UNOPENED, NAMED BY ITS NOTE, WHEN NO SECRET GIVEN REPRODUCES THE NOTE', async () => {
    const chain = await chainWith({ now: FIRST, secrets: [FIRST], deposits: [] });
    const { coin, sender } = depositCoinFor(chain, P, money(9n));
    const entry = depositedUnder(FIRST, coin, sender, depositReferenceOf());
    const after = await chainWith({ now: FIRST, secrets: [FIRST], deposits: [entry] });
    const { opened, unopened } = depositsOpened(after, P, { vault: toHex(VAULT), secrets: [toHex(NEXT)] });
    expect(opened, 'RED WHEN: an opening is kept without reproducing the note').toEqual([]);
    expect(unopened).toEqual([toHex(entry[0])]);
  });

  it("REFUSES A DEPOSIT WHEN THE VAULT'S CURRENT SECRET HAS NO DEPOSIT KEY", async () => {
    const chain = await chainWith({ now: NEXT, secrets: [FIRST], deposits: [] });
    expect(() => depositCoinFor(chain, P, money(1n)), 'RED WHEN: a coin is made with no key on the chain').toThrow(
      /no deposit key/u
    );
  });
});
