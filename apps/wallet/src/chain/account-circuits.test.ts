import {
  type CircuitResults,
  createCircuitContext,
  createConstructorContext,
  sampleContractAddress
} from '@midnight-ntwrk/compact-runtime';
import * as ocrt from '@midnightntwrk/onchain-runtime-v4';
import { describe, expect, it } from 'vitest';

import {
  Contract as Account,
  pureCircuits as accountPure,
  VaultChange
} from '../../../../contracts/managed/contract/index.js';
import {
  Contract as Vault,
  pureCircuits as vaultPure,
  type Witnesses
} from '../../../../contracts/managed-vault/contract/index.js';
import { type AccountPrivateState, witnesses as accountWitnesses } from '../../../../contracts/src/witnesses.js';
import { aDepositInto } from '../../../../contracts/test/a-vault-spending-one-note.js';
import { provingKeysHere } from '../../../../contracts/test/keys-on-disk.js';
import {
  AccountSimulator,
  change,
  payoutTreeOf,
  privateStateFor,
  vaultRunOf
} from '../../../../contracts/test/simulator.js';
import { startTheVault, TEST_VAULT_SECRET } from '../../../../contracts/test/start-a-vault.js';
import type { ArgumentsOf } from '../../../../packages/web-shared/src/vault-builder.js';
import { fromHex, toHex } from '../../../../src/core/crypto.js';
import {
  ACCOUNT_CIRCUITS_A_VAULT_CALLS,
  ACCOUNT_CIRCUITS_EVERY_VAULT_CIRCUIT_CALLS,
  type VaultCircuit
} from '../../../../src/midnight/vault-contract.js';
import { noFurtherNote, notePlaces } from '../../../../src/midnight/vault-step-notes.js';
import { accountAddressFrom } from '../../../../src/testing/branded-ids.js';
import {
  ACCOUNT_CIRCUITS_EACH_VAULT_CIRCUIT_CALLS,
  ACCOUNT_CIRCUITS_THE_WALLET_HOLDS_KEYS_FOR,
  ACCOUNT_CIRCUITS_THE_WALLET_PROVES,
  ACCOUNT_CIRCUITS_THE_WALLETS_VAULT_CIRCUITS_CALL,
  VAULT_CIRCUITS_THE_WALLET_PROVES
} from './account-circuits.js';
import { contractInState } from './company-label-on-chain.js';

/* A vault's call into its account binds to the account's verifier keys, read from this build's own keys folder. */
const ACCOUNT_KEYS_ON_DISK = provingKeysHere();

/* The account circuits a vault circuit the wallet proves calls are read from the compiled vault, run on a simulated account. */

const A = privateStateFor(1);
const B = privateStateFor(2);
const NOW = 1_800_000_000;
const BLOCK = '0'.repeat(64);

interface VaultPrivate {
  coin: { nonce: Uint8Array; color: Uint8Array; value: bigint; mt_index: bigint };
  secret: Uint8Array;
}
const witnesses: Witnesses<VaultPrivate> = {
  noteToSpend: ({ privateState }) => [privateState, privateState.coin],
  nonceSecret: ({ privateState }) => [privateState, privateState.secret]
};

/** The vault's state with `amount` of public money in its balance, as the vault holds it once something public has been paid in. */
const withPublicMoney = (data: ocrt.ChargedState, amount: bigint): ocrt.ContractState => {
  const held = new ocrt.ContractState();
  held.data = data;
  held.balance = new Map([[{ tag: 'unshielded', raw: 'ab'.repeat(32) }, amount]]);
  return held;
};

/** A live account with a started vault on it, and a `call` that runs one vault circuit and notes the account circuits it reached. */
const aVaultOnAnAccount = async () => {
  const sim = await AccountSimulator.liveAccount([A, B], 2n);
  sim.at(NOW);
  const vault = new Vault<VaultPrivate>(witnesses);
  const addr = String(sampleContractAddress());
  const priv: VaultPrivate = {
    coin: { nonce: new Uint8Array(32), color: new Uint8Array(32), value: 0n, mt_index: 0n },
    secret: TEST_VAULT_SECRET
  };
  let state = (
    await vault.initialState(createConstructorContext(priv, BLOCK), {
      bytes: fromHex(String(sim.address))
    })
  ).currentContractState.data;
  const reached: Record<string, string[]> = {};
  const held = { publicMoney: null as bigint | null };
  const call = async <C extends VaultCircuit>(circuit: C, ...args: ArgumentsOf<C>): Promise<unknown> => {
    const ctx = createCircuitContext<VaultPrivate>({
      circuitId: circuit,
      contractAddress: addr,
      coinPublicKeyOrZswapState: BLOCK,
      contractState: held.publicMoney === null ? state : withPublicMoney(state, held.publicMoney),
      privateState: priv,
      crossContract: sim.crossContract(),
      time: NOW,
      parentBlockHash: BLOCK
    });
    const run: unknown = Reflect.get(vault.impureCircuits, circuit);
    if (typeof run !== 'function') throw new Error(`the vault has no circuit ${circuit}`);
    const out: CircuitResults<VaultPrivate> = await run.call(vault.impureCircuits, ctx, ...args);
    // The account circuits this call ran, read off the runtime's record of every call it made. Not the operations it
    // looked up: binding a call checks the key of every circuit the account has, so a lookup is no sign of a call.
    const asked = out.context.callProofDataTrace
      .filter((made) => String(made.contractAddress) === String(sim.address))
      .map((made) => made.circuitId);
    state = out.context.callContext.currentQueryContext.state;
    try {
      sim.adoptFromCall(out.context);
    } catch {
      /* this call did not reach the account */
    }
    reached[circuit] = [...new Set([...(reached[circuit] ?? []), ...asked])];
    return out.result;
  };
  await startTheVault({ sim, vault: fromHex(addr), call, approvers: [A, B], now: NOW });
  return { sim, vaultBytes: fromHex(addr), priv, reached, held, call, stateNow: () => state };
};

/**
 * Starts a vault, makes a deposit into it, pays one payee of an approved run privately and one publicly, and merges
 * two notes, as the wallet does, and says which account circuits each call reached.
 */
const accountCircuitsMoneyCallsReach = async (): Promise<Record<string, string[]>> => {
  const { sim, vaultBytes, priv, reached, held, call, stateNow } = await aVaultOnAnAccount();
  const deposited = aDepositInto(stateNow(), { color: new Uint8Array(32).fill(0x9b), value: 1_000n }, 7n);
  await call('deposit', ...deposited.args);
  const note = deposited.coin;
  priv.coin = { ...note, mt_index: 0n };
  const payee = new Uint8Array(32).fill(0x0a);
  const blinding = new Uint8Array(32).fill(0x40);
  const [from, until] = [BigInt(NOW - 3_600), BigInt(NOW + 3_600)];
  const approvedRun = async (
    token: Uint8Array,
    details: (to: Uint8Array, t: Uint8Array, a: bigint, b: Uint8Array) => Uint8Array,
    seed: number
  ) => {
    const c = change(0n, seed);
    const tree = payoutTreeOf(
      [{ details: toHex(details(payee, token, 250n, blinding)), nonce: toHex(new Uint8Array(32).fill(seed)) }],
      [250n],
      token
    );
    await sim
      .as(sim.applying(A, c))
      .proposeRun({ root: fromHex(tree.root), payees: tree.payees, from, until, vault: vaultBytes });
    const id = sim.proposalId(
      accountPure.runPayload(fromHex(tree.root), tree.payees, from, until, 0n),
      c.salt,
      vaultBytes
    );
    await sim.as(sim.applying(B, c)).approve(id);
    return vaultRunOf({
      proposal: id,
      vault: vaultBytes,
      tree,
      i: 0,
      opensAt: from,
      closesAt: until,
      salt: c.salt,
      nonce: new Uint8Array(32).fill(seed)
    });
  };
  await call(
    'payout',
    await approvedRun(note.color, vaultPure.payoutDetails, 0xc1),
    payee,
    note.color,
    250n,
    blinding,
    noFurtherNote()
  );
  const night = new Uint8Array(32).fill(0xab);
  const run = await approvedRun(night, vaultPure.unshieldedPayoutDetails, 0xc2);
  held.publicMoney = 500n;
  await call('payoutUnshielded', run, payee, night, 250n, blinding);
  const merged: (typeof note)[] = [];
  for (const i of [0, 1]) {
    const m = aDepositInto(stateNow(), { color: note.color, value: BigInt(5 + i) }, BigInt(8 + i));
    await call('deposit', ...m.args);
    merged.push(m.coin);
  }
  await call(
    'mergeNotes',
    note.color,
    notePlaces(
      merged.map((m) => ({ ...m, mt_index: 0n })),
      4
    )
  );
  return reached;
};

/**
 * Starts a vault and retires it under a retirement the account's signers approved, as the wallet does, and says which
 * account circuits each call reached.
 */
const accountCircuitsRetireCallsReach = async (): Promise<Record<string, string[]>> => {
  const { sim, vaultBytes, reached, call } = await aVaultOnAnAccount();
  const c = change(0n, 0xc3);
  const payload = accountPure.vaultChangePayload(VaultChange.retire, vaultBytes, new Uint8Array(32));
  await sim.as(sim.applying(A, c)).propose(payload);
  const id = sim.proposalId(payload, c.salt);
  await sim.as(sim.applying(B, c)).approve(id);
  await call('retire', id, c.salt);
  return reached;
};

/** Every vault circuit the wallet proves, run as the wallet runs it, with the account circuits each reached. */
const accountCircuitsEachCallReaches = async (): Promise<Record<string, string[]>> => {
  const money = await accountCircuitsMoneyCallsReach();
  const retire = await accountCircuitsRetireCallsReach();
  const both: Record<string, string[]> = { ...money };
  for (const [c, r] of Object.entries(retire)) both[c] = [...new Set([...(both[c] ?? []), ...r])];
  return both;
};

describe('the account circuits the wallet holds keys for', () => {
  it.skipIf(!ACCOUNT_KEYS_ON_DISK)(
    'are, for each vault circuit the wallet proves, exactly the account circuits that circuit calls when it runs [needs contracts/managed/keys; `npm run compact` builds them]',
    async () => {
      // RED WHEN: a vault circuit the wallet proves calls an account circuit the wallet holds no key for, so that transaction can never be proved here
      const reached = await accountCircuitsEachCallReaches();
      expect(Object.keys(reached).sort()).toEqual([...VAULT_CIRCUITS_THE_WALLET_PROVES].sort());
      for (const circuit of VAULT_CIRCUITS_THE_WALLET_PROVES) {
        expect([...(ACCOUNT_CIRCUITS_EACH_VAULT_CIRCUIT_CALLS[circuit] ?? [])].sort(), circuit).toEqual(
          [...reached[circuit]!].sort()
        );
      }
    },
    120_000
  );

  it('name every vault circuit the wallet proves, and only account circuits a vault may call', () => {
    // RED WHEN: a vault circuit the wallet proves has no entry, so the account calls it makes are served by nobody
    expect(Object.keys(ACCOUNT_CIRCUITS_EACH_VAULT_CIRCUIT_CALLS).sort()).toEqual(
      [...VAULT_CIRCUITS_THE_WALLET_PROVES].sort()
    );
    // RED WHEN: an account circuit no vault circuit calls is served to the wallet's prover as if a vault had called it
    for (const c of ACCOUNT_CIRCUITS_THE_WALLETS_VAULT_CIRCUITS_CALL)
      expect(ACCOUNT_CIRCUITS_A_VAULT_CALLS, c).toContain(c);
    expect([...ACCOUNT_CIRCUITS_THE_WALLETS_VAULT_CIRCUITS_CALL].sort()).toEqual([
      'approveVaultChange',
      'recordPaymentFromVault',
      'removalCount',
      'vaultGovernance'
    ]);
  });

  it("are read from the vault's one list of its calls into the account, never kept beside it", () => {
    /* RED WHEN: the wallet keeps its own copy of a vault circuit's calls, which goes stale the day the vault's list changes. */
    const every: Readonly<Record<string, readonly string[]>> = ACCOUNT_CIRCUITS_EVERY_VAULT_CIRCUIT_CALLS;
    for (const c of VAULT_CIRCUITS_THE_WALLET_PROVES) {
      expect(ACCOUNT_CIRCUITS_EACH_VAULT_CIRCUIT_CALLS[c], c).toBe(every[c]);
    }
  });

  it('hold keys only for circuits the compiled account has', () => {
    const compiled = Object.keys(new Account<AccountPrivateState>(accountWitnesses).impureCircuits);
    /* RED WHEN: the wallet is given a key for, or asked to prove, a circuit the account no longer has under that name. */
    for (const c of ACCOUNT_CIRCUITS_THE_WALLET_HOLDS_KEYS_FOR) expect(compiled, c).toContain(c);
  });

  it("prove a signer's removal, the one way the account removes a signer, and the seat an invited person takes", () => {
    /* RED WHEN: a removal approved on a device cannot be carried out from the wallet, or an invited person cannot take their seat. */
    expect(ACCOUNT_CIRCUITS_THE_WALLET_PROVES).toContain('removeSignerAndSetThreshold');
    expect(ACCOUNT_CIRCUITS_THE_WALLET_PROVES).toContain('seatInvited');
  });

  it('are the circuits the wallet proves itself and the ones its vault circuits call, each once', () => {
    // RED WHEN: the keys copied into the wallet leave out the account call a vault's first secret makes, the one a payment out of a vault makes, or the one retiring a vault makes
    expect([...ACCOUNT_CIRCUITS_THE_WALLET_HOLDS_KEYS_FOR].sort()).toEqual(
      [
        ...ACCOUNT_CIRCUITS_THE_WALLET_PROVES,
        'approveVaultChange',
        'recordPaymentFromVault',
        'removalCount',
        'vaultGovernance'
      ].sort()
    );
    expect(new Set(ACCOUNT_CIRCUITS_THE_WALLET_HOLDS_KEYS_FOR).size).toBe(
      ACCOUNT_CIRCUITS_THE_WALLET_HOLDS_KEYS_FOR.length
    );
  });
});

describe('a vault retired through its own retire, as this wallet reads the account', () => {
  it.skipIf(!ACCOUNT_KEYS_ON_DISK)(
    "the account lists the vault retired, not adopted, and the wallet's read of it names it [needs contracts/managed/keys; `npm run compact` builds them]",
    async () => {
      const { sim, vaultBytes, call } = await aVaultOnAnAccount();
      const vault = toHex(vaultBytes).toLowerCase();
      const c = change(0n, 0xc4);
      const payload = accountPure.vaultChangePayload(VaultChange.retire, vaultBytes, new Uint8Array(32));
      await sim.as(sim.applying(A, c)).propose(payload);
      const id = sim.proposalId(payload, c.salt);
      await sim.as(sim.applying(B, c)).approve(id);
      /* The vault's own retire, which asks the account's vaultGovernance to retire it: the one way a vault is retired. */
      await call('retire', id, c.salt);
      const hexes = (vs: Iterable<Uint8Array>) => [...vs].map((v) => toHex(v).toLowerCase());
      /* RED WHEN: the vault's own retire does not reach the account, so the vault is still adopted and never retired. */
      expect(hexes([...sim.ledger.retiredAt].map(([v]) => v))).toEqual([vault]);
      expect(hexes(sim.ledger.vaults)).toEqual([]);
      /* RED WHEN: a retired vault is not read, so a change leaving it out is signed as if it named every contract. */
      const address = String(sim.address).toLowerCase();
      const bytes = sim.contractStateForCall.serialize();
      const read = contractInState(address, accountAddressFrom(address), bytes, sim.ledger);
      expect(read.of === 'read' && read.vaults).toEqual([vault]);
    },
    120_000
  );
});
