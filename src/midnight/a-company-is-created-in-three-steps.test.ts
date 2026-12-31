/** A company is created in three steps, a deploy and two maintenance updates that only insert, so each fits under the per-transaction ceiling. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import * as rt from '@midnight-ntwrk/compact-runtime';
import * as L from '@midnightntwrk/ledger-v9';
import { buildCreationInsert, type CreationInsertPrimitives } from 'midnight-identity/profile/contract-keys';
import { Contract } from 'vaults-contracts/account';
import type { AnyTransaction } from 'vaults-contracts/test/a-chain-of-one-transaction-a-block';
import { provingKeysHere } from 'vaults-contracts/test/keys-on-disk';
import { AccountSimulator, privateStateFor } from 'vaults-contracts/test/simulator';
import { type AccountPrivateState, witnesses } from 'vaults-contracts/witnesses';
import {
  ACCOUNT_CIRCUITS_A_DEVICE_PROVES,
  CREATION_STEPS,
  creationStepOf,
  DEPLOYED_CIRCUITS,
  FIRST_STEP_CIRCUITS,
  owedCreationStep,
  PLUGIN_CIRCUITS,
  SECOND_STEP_CIRCUITS,
  THIRD_STEP_CIRCUITS
} from 'vaults-core/midnight/deferral.js';
import { BYTES_WRITTEN_LIMIT, extrinsicCeiling } from 'vaults-core/midnight/dispatch-ceiling.js';
import { ACCOUNT_CIRCUITS_A_VAULT_CALLS } from 'vaults-core/midnight/vault-contract.js';
import { describe, expect, it } from 'vitest';

const HEADER = new TextEncoder().encode('midnight:verifier-key[v6]:');
const standIn = (name: string) => {
  const k = new Uint8Array(HEADER.length + 8);
  k.set(HEADER);
  k.set(new TextEncoder().encode(name.slice(0, 8)), HEADER.length);
  return k;
};
const keysFor = (names: readonly string[], make = standIn) =>
  new Map(names.map((n) => [n, make(n)] as [string, Uint8Array]));

/** A versioned key, its insert and the update, as stand-ins that keep what they were built with. */
class StandInKey {
  constructor(
    readonly version: 'v3' | 'v4',
    readonly rawVk: Uint8Array
  ) {}
}
class StandInInsert {
  constructor(
    readonly operation: string,
    readonly vk: StandInKey
  ) {}
}
class StandInUpdate {
  readonly dataToSign = new Uint8Array([1]);
  constructor(
    readonly address: string,
    readonly updates: StandInInsert[],
    readonly counter: bigint
  ) {}
  addSignature() {
    return this;
  }
}

/** Ledger pieces that record what they were built with, so the builder's output can be read. */
const recording = (): CreationInsertPrimitives<StandInKey, StandInInsert, StandInUpdate> & {
  built: StandInUpdate[];
} => {
  const built: StandInUpdate[] = [];
  return {
    built,
    VerifierKeyInsert: StandInInsert,
    ContractOperationVersionedVerifierKey: StandInKey,
    MaintenanceUpdate: class extends StandInUpdate {
      constructor(address: string, updates: StandInInsert[], counter: bigint) {
        super(address, updates, counter);
        built.push(this);
      }
    }
  };
};

describe('the three steps, as lists', () => {
  it('the first step is the ten a company governs itself with, the seat an invited person takes among them, and pays with none of them', () => {
    /* A product decision, written out: a change to it should have to change this line. */
    expect([...FIRST_STEP_CIRCUITS]).toEqual([
      'adopt',
      'approve',
      'cancel',
      'closeDeadProposal',
      'propose',
      'proposeCompanyChange',
      'removalCount',
      'removeSignerAndSetThreshold',
      'seatInvited',
      'setThreshold'
    ]);
    /* RED WHEN the payment step is moved into the deploy, so an unfinished company could pay. */
    expect(FIRST_STEP_CIRCUITS as readonly string[]).not.toContain('recordPaymentFromVault');
  });

  it('the second step inserts what a company pays and seals with, and the third the brake and the key rotation', () => {
    expect([...SECOND_STEP_CIRCUITS]).toEqual([
      'anchor',
      'approveVaultChange',
      'clearRun',
      'holdRun',
      'recordBatchFromVault',
      'recordPaymentFromVault',
      'recoverAnchor',
      'releaseHold',
      'reseatSigner',
      'sealToSeat',
      'setPolicy',
      'setPolicyBar',
      'setVaultThreshold',
      'vaultGovernance'
    ]);
    expect([...THIRD_STEP_CIRCUITS]).toEqual(['liftBrake', 'pullBrake', 'rotateCompanyKeys', 'setBrake']);
  });

  it('the three steps add up to the account: every circuit in exactly one', () => {
    /* RED WHEN a circuit is put in two steps, or left out of all three. */
    expect(DEPLOYED_CIRCUITS.map(creationStepOf).filter((s) => s === null)).toEqual([]);
    expect(CREATION_STEPS.flat().sort()).toEqual([...DEPLOYED_CIRCUITS]);
    expect(creationStepOf('rotateCompanyKeys')).toBe(3);
    expect(creationStepOf('recordPayment')).toBeNull();
  });

  it('a later step is owed until every one of its circuits is on, and the steps are owed in order', () => {
    const owed = (names: readonly string[]) => owedCreationStep((n) => names.includes(n));
    /* RED WHEN the third step is owed while the second has not wholly landed. */
    expect(owed(FIRST_STEP_CIRCUITS)).toBe(1);
    expect(owed([...FIRST_STEP_CIRCUITS, ...SECOND_STEP_CIRCUITS.slice(1), ...THIRD_STEP_CIRCUITS])).toBe(1);
    expect(owed([...FIRST_STEP_CIRCUITS, ...SECOND_STEP_CIRCUITS])).toBe(2);
    expect(owed(DEPLOYED_CIRCUITS)).toBeNull();
  });

  it('every compiled account circuit is in exactly one of the three steps and the plug-ins, and every one served to a device is among them', () => {
    const compiled = Object.keys(new Contract<AccountPrivateState>(witnesses).impureCircuits).sort();
    const lists: readonly (readonly string[])[] = [...CREATION_STEPS, PLUGIN_CIRCUITS];
    /* RED WHEN: the account gains, loses or renames a circuit and the lists are not told, or a circuit sits in two of them. */
    for (const c of compiled)
      expect(
        lists.filter((l) => l.includes(c)),
        c
      ).toHaveLength(1);
    expect(lists.flat().sort()).toEqual(compiled);
    /* RED WHEN: a plug-in is created with every company, so no company could keep its grant keys out. */
    expect([...DEPLOYED_CIRCUITS].sort()).toEqual(
      compiled.filter((c) => !(PLUGIN_CIRCUITS as readonly string[]).includes(c))
    );
    /* RED WHEN: a device is told to prove, or to fetch the key of, a circuit the account does not have. */
    for (const c of [...ACCOUNT_CIRCUITS_A_VAULT_CALLS, ...ACCOUNT_CIRCUITS_A_DEVICE_PROVES])
      expect(compiled, c).toContain(c);
  });
});

describe('a later step, as built', () => {
  const ADDRESS = 'ab'.repeat(32);
  const build = (
    P: ReturnType<typeof recording>,
    step: number,
    onChain: readonly string[],
    keys: Map<string, Uint8Array>
  ) => buildCreationInsert(P, { steps: CREATION_STEPS, address: ADDRESS, step, onChain, keys });

  it("inserts exactly its step's circuits, in order, at the counter its place fixes, and nothing else", () => {
    const P = recording();
    const out = build(P, 1, FIRST_STEP_CIRCUITS, keysFor(SECOND_STEP_CIRCUITS));
    build(P, 2, [...FIRST_STEP_CIRCUITS, ...SECOND_STEP_CIRCUITS], keysFor(THIRD_STEP_CIRCUITS));
    const second = P.built[0]!;
    const third = P.built[1]!;
    expect(second.address).toBe(ADDRESS);
    /* RED WHEN a step's counter is not its place: the third step built at counter 0 could never land after the second. */
    expect([second.counter, third.counter]).toEqual([0n, 1n]);
    /* RED WHEN the update carries anything but one insert per circuit of its step. */
    expect(second.updates.map((x) => [x instanceof P.VerifierKeyInsert, x.operation, x.vk.version])).toEqual(
      SECOND_STEP_CIRCUITS.map((n) => [true, n, 'v3'])
    );
    expect(third.updates.map((x) => x.operation)).toEqual([...THIRD_STEP_CIRCUITS]);
    expect(out.inserted).toEqual([...SECOND_STEP_CIRCUITS]);
  });

  it('refuses a key set that is not exactly its step, a third-step key in the second step among them', () => {
    const P = recording();
    expect(() => build(P, 1, FIRST_STEP_CIRCUITS, keysFor(SECOND_STEP_CIRCUITS.slice(1)))).toThrow(
      /step 2 inserts exactly .* and was handed keys for/
    );
    expect(() => build(P, 1, FIRST_STEP_CIRCUITS, keysFor([...SECOND_STEP_CIRCUITS, 'approve']))).toThrow(
      /inserts exactly/
    );
    /* RED WHEN the second step takes a third-step key, so the second update grows past what was measured for it. */
    expect(() => build(P, 1, FIRST_STEP_CIRCUITS, keysFor([...SECOND_STEP_CIRCUITS, 'rotateCompanyKeys']))).toThrow(
      /step 2 inserts exactly/
    );
    expect(P.built).toEqual([]);
  });

  it('refuses a step that is not a later step of the creation', () => {
    const P = recording();
    expect(() => build(P, 0, [], keysFor(FIRST_STEP_CIRCUITS))).toThrow(/has no later step 0/);
    expect(() => build(P, 3, DEPLOYED_CIRCUITS, keysFor([]))).toThrow(/has no later step 3/);
    expect(P.built).toEqual([]);
  });

  it('refuses an account that already carries a circuit of its step, rather than inserting over it', () => {
    const P = recording();
    /* RED WHEN the builder inserts over a key the account already holds: the ledger refuses, and the fee is spent. */
    expect(() => build(P, 1, [...FIRST_STEP_CIRCUITS, 'sealToSeat'], keysFor(SECOND_STEP_CIRCUITS))).toThrow(
      /already carries sealToSeat/
    );
  });

  it('refuses an account that does not carry every earlier step', () => {
    const P = recording();
    expect(() =>
      build(
        P,
        1,
        FIRST_STEP_CIRCUITS.filter((n) => n !== 'approve'),
        keysFor(SECOND_STEP_CIRCUITS)
      )
    ).toThrow(/does not carry approve/);
    /* RED WHEN the third step is built for an account the second has not finished. */
    expect(() => build(P, 2, FIRST_STEP_CIRCUITS, keysFor(THIRD_STEP_CIRCUITS))).toThrow(/does not carry anchor/);
  });

  it('inserts each key under the version its own file names: [v6] as v3, [v7] as v4', () => {
    const P = recording();
    const keys = keysFor(SECOND_STEP_CIRCUITS);
    keys.set('sealToSeat', new TextEncoder().encode('midnight:verifier-key[v7]:xx'));
    const { update } = build(P, 1, FIRST_STEP_CIRCUITS, keys);
    /* RED WHEN the insert wraps every key as v3 whatever its header says: a key built as [v7] would be inserted as the
     * wrong version after the deploy had already spent its fee. */
    expect(update.updates.map((x) => [x.operation, x.vk.version])).toEqual(
      SECOND_STEP_CIRCUITS.map((n) => [n, n === 'sealToSeat' ? 'v4' : 'v3'])
    );
  });

  it('refuses a key whose file names no version the ledger takes, before anything is built', () => {
    const P = recording();
    const keys = keysFor(SECOND_STEP_CIRCUITS);
    keys.set('sealToSeat', new TextEncoder().encode('midnight:verifier-key[v5]:xx'));
    /* RED WHEN a key with any other header is inserted under a guessed version. */
    expect(() => build(P, 1, FIRST_STEP_CIRCUITS, keys)).toThrow(
      /key handed in for sealToSeat is not a compiled verifier key/
    );
    expect(P.built).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */

const KEYS = join(import.meta.dirname, '..', '..', 'contracts', 'managed', 'keys');
const KEYED = provingKeysHere();

describe.skipIf(!KEYED)(
  'all three steps, applied to an empty ledger and measured with its own cost function [needs contracts/managed/keys; `npm run compact` builds them]',
  () => {
    const run = async () => {
      const NET = 'undeployed';
      const NOW = new Date();
      const seconds = BigInt(Math.floor(NOW.getTime() / 1000));
      const blockContext = {
        secondsSinceEpoch: seconds,
        secondsSinceEpochErr: 30,
        parentBlockHash: '00'.repeat(32),
        lastBlockTime: seconds - 6n
      };
      const ttl = () => new Date(NOW.getTime() + 1_800_000);
      const strictness = () => {
        const s = new L.WellFormedStrictness();
        s.enforceBalancing = false;
        s.verifyNativeProofs = false;
        s.verifyContractProofs = false;
        s.enforceLimits = true;
        s.verifySignatures = true;
        return s;
      };
      const key = (n: string) => new Uint8Array(readFileSync(join(KEYS, `${n}.verifier`)));
      const sk = L.signingKeyFromBip340(new Uint8Array(32).fill(7));

      /* The constructor's own state, carrying only the operations named. */
      const sim = await AccountSimulator.create(privateStateFor(1));
      const constructed = sim.contractStateForCall;
      const deployOf = (names: readonly string[]) => {
        const cs = new rt.ContractState();
        cs.data = constructed.data;
        for (const n of names) {
          const op = new rt.ContractOperation();
          op.verifierKey = key(n);
          cs.setOperation(n, op);
        }
        const ledgerState = L.ContractState.deserialize(cs.serialize());
        ledgerState.maintenanceAuthority = new L.ContractMaintenanceAuthority([L.signatureVerifyingKey(sk)], 1, 0n);
        return new L.ContractDeploy(ledgerState);
      };
      const dep = deployOf(FIRST_STEP_CIRCUITS);
      const first = L.Transaction.fromParts(NET, undefined, undefined, L.Intent.new(ttl()).addDeploy(dep));
      let ls = L.LedgerState.blank(NET);
      [ls] = ls.apply(first.wellFormed(ls, strictness(), NOW), new L.TransactionContext(ls, blockContext));

      const later = [SECOND_STEP_CIRCUITS, THIRD_STEP_CIRCUITS].map((names, i) => {
        const { update } = buildCreationInsert(L, {
          steps: CREATION_STEPS,
          address: dep.address,
          step: i + 1,
          onChain: CREATION_STEPS.slice(0, i + 1).flat(),
          keys: new Map(names.map((n) => [n, key(n)] as [string, Uint8Array]))
        });
        const signed = update.addSignature(0n, L.signData(sk, update.dataToSign));
        return L.Transaction.fromParts(NET, undefined, undefined, L.Intent.new(ttl()).addMaintenanceUpdate(signed));
      });
      for (const tx of later) {
        [ls] = ls.apply(tx.wellFormed(ls, strictness(), NOW), new L.TransactionContext(ls, blockContext));
      }
      const state = ls.index(dep.address);
      if (state === undefined) throw new Error('the account is not in the ledger after its later steps');

      const whole = L.Transaction.fromParts(
        NET,
        undefined,
        undefined,
        L.Intent.new(ttl()).addDeploy(deployOf(DEPLOYED_CIRCUITS))
      );
      /* The ledger's own cost function, at its own parameters. */
      const written = (tx: AnyTransaction) => Number(tx.cost(L.LedgerParameters.initialParameters()).bytesWritten);
      return {
        operations: [...state.operations()].map(String).sort(),
        counter: state.maintenanceAuthority.counter,
        written: [first, ...later].map(written),
        wholeWritten: written(whole),
        readBack: (n: string) => {
          const op = state.operation(n);
          if (op?.verifierKey === undefined) throw new Error(`the account holds no key for ${n}`);
          return op.verifierKey;
        },
        key
      };
    };

    it('THE HEADLINE: after all three steps the account carries every circuit, each with its own key', async () => {
      const r = await run();
      /* RED WHEN the later steps insert less than the rest of the account. */
      expect(r.operations).toEqual([...DEPLOYED_CIRCUITS]);
      for (const n of DEPLOYED_CIRCUITS) expect(Array.from(r.readBack(n))).toEqual(Array.from(r.key(n)));
      /* Each update moved the maintenance counter on once, so neither can be replayed. */
      expect(r.counter).toBe(2n);
    });

    it('each of the three steps fits under the per-transaction ceiling, and the whole account in one deploy does not', async () => {
      const r = await run();
      const ceiling = extrinsicCeiling(BYTES_WRITTEN_LIMIT);
      expect(ceiling).toBe(31_997);
      /* RED WHEN a step is changed so it no longer fits: the chain refuses a transaction over the ceiling. */
      for (const w of r.written) expect(w).toBeLessThan(ceiling);
      /* And the reason there are several steps at all, measured rather than assumed. */
      expect(r.wholeWritten).toBeGreaterThan(ceiling);
      /* Unproven and unbalanced: a proven deploy has moved by about 260 either way, so keep that room. */
      for (const w of r.written) expect(ceiling - w).toBeGreaterThan(260);
    });
  }
);
