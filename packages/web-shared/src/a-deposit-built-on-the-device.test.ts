/** A private deposit from the page is built on the device, and nothing it sends carries the nonce, its secret or the
 * unproven transaction; the prover and the wallet's balancing are stood in, and what the chain sees is read unbound. */
import * as runtime from '@midnight-ntwrk/compact-runtime';
import { CompiledContract } from '@midnightntwrk/compact-js';
import * as L from '@midnightntwrk/ledger-v9';
import * as contracts from '@midnightntwrk/midnight-js-contracts';
import { NodeZkConfigProvider } from '@midnightntwrk/midnight-js-node-zk-config-provider';
import * as midnightTypes from '@midnightntwrk/midnight-js-types';
import { chooseCoin } from '@midnightntwrk/wallet-sdk-capabilities';
import * as Shielded from '@midnightntwrk/wallet-sdk-shielded/v2';
import { Either } from 'effect';
import { readAccountAddress, readCompanyLabel } from 'midnight-identity/profile/company-label';
import { seatBarOf } from 'midnight-identity/profile/records-key';
import { beforeAll, describe, expect, it } from 'vitest';

import * as vaultModule from '../../../contracts/managed-vault/contract/index.js';
import { keysOnDisk } from '../../../contracts/test/keys-on-disk.js';
import { StaticAssetRegistry } from '../../../src/core/assets.js';
import { type Hex, toHex } from '../../../src/core/crypto.js';
import {
  currentDepositNonceKey,
  openNonceSecrets,
  recordsKeypairFrom
} from '../../../src/midnight/company-nonce-secret.js';
import { accountModuleFor } from '../../../src/midnight/contract-modules.js';
import { transactionSettingsFor } from '../../../src/midnight/providers.js';
import type { WireRecord } from '../../../src/midnight/sealed-record-wire.js';
import { MemorySealedPoolStore } from '../../../src/midnight/vault-pool.js';
import { aWorkerOnThePageThread } from '../../../src/testing/a-worker-answering-on-the-page-thread.js';
import { workerDepsWith } from '../../../src/testing/a-worker-built-with-only-what-a-test-hands-it.js';
import { refusalForDeposit } from '../../../src/wiring/vault-submission.js';
import { contractCallsOf } from './contract-call-built.js';
import { depositFromSource, privateTokenFromTheWallet } from './deposit-source.js';
import { inFlightInMemory, type InFlightRecords, sealedOnThisDevice } from './in-flight-on-this-device.js';
import { buildVaultDeploy, readTransaction, type TransactionRead, type VaultBuilderDeps } from './vault-builder.js';
import { type VaultChainView } from './vault-doors.js';
import { openCompanyVaultPool } from './vault-pool-opened.js';
import { type DepositInFlight, type DepositsInFlight } from './vault-private-deposit.js';
import type { Provable } from './vault-proof-workers.js';
import { type ServedVaultChain, type VaultService } from './vault-service.js';
import { vaultBuilderOver } from './vault-worker-client.js';
/** A test stand-in for what a chain read says: the device's view, the service's answer and the one knob the worker stand-in turns into `started`. */
type TestView = VaultChainView & ServedVaultChain & { readonly started?: boolean };

/** The value, or a failure that says one was missing: an index that finds nothing is a broken test, not a value to carry on with. */
function present<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('expected a value here, and there was none');
  return value;
}

/** Deposits in flight, sealed as the page keeps them, over this test's own record of every write. */
const inFlightOver = (records: InFlightRecords, wrappingSecret: string): DepositsInFlight =>
  sealedOnThisDevice<DepositInFlight>(records, { signerId: 'ada', wrappingSecret }, 'deposit');

const NET = 'undeployed';
/* The company's account, and the label it carries. */
const ACCOUNT = present(readAccountAddress('c0'.repeat(32)) ?? undefined);
const LABEL = present(readCompanyLabel(`co_${'c1'.repeat(32)}`) ?? undefined);
/* A token and an amount no other bytes in a transaction are likely to repeat, so finding either means it is there. */
const TOKEN = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 29 + 7) & 0xff)).toString('hex');
const OTHER_TOKEN = '5c'.repeat(32);
const VALUE = 0x3a7f19c2d4e5n;
/* The transaction the vault's history names for the deposit, when the send itself named none. */
const LANDED_IN = '7e'.repeat(32);

/* The deposit is built from every verifier key this build compiled, which only a full vault compile produces. */
const KEYS = keysOnDisk();
const KEYS_ON_DISK = KEYS.ok;
if (!KEYS_ON_DISK) {
  console.log(
    `  NOT CHECKED HERE: a deposit was not built on the device and searched for what it sends, because ${KEYS.why}`
  );
}

/** Every string and byte array inside a value, however deep, whatever holds it. */
const leaves = (x: unknown, out: (string | Uint8Array)[] = []): (string | Uint8Array)[] => {
  if (typeof x === 'string') out.push(x);
  else if (x instanceof Uint8Array) out.push(x);
  else if (x instanceof ArrayBuffer) out.push(new Uint8Array(x));
  else if (ArrayBuffer.isView(x)) out.push(new Uint8Array(x.buffer, x.byteOffset, x.byteLength));
  else if (typeof x === 'bigint' || typeof x === 'number') out.push(String(x));
  else if (x instanceof Map) [...x.entries()].forEach((e) => leaves(e, out));
  else if (x instanceof Set) [...x.values()].forEach((y) => leaves(y, out));
  else if (Array.isArray(x)) x.forEach((y) => leaves(y, out));
  else if (x !== null && typeof x === 'object') Object.values(x).forEach((y) => leaves(y, out));
  return out;
};
/* A secret is searched for as every 16-byte run of it, either way round, and as a decimal number: the ledger writes a
   nonce as a field element whose last byte is not beside the other thirty-one, so a whole-value search would miss it. */
const WINDOW = 16;
const runsOf = (secret: Uint8Array): Buffer[] => {
  if (secret.length > 32) return [Buffer.from(secret)];
  const forwards = Array.from({ length: secret.length - WINDOW + 1 }, (_, i) =>
    Buffer.from(secret.subarray(i, i + WINDOW))
  );
  return [...forwards, ...forwards.map((r) => Buffer.from(r).reverse())];
};
const decimalsOf = (secret: Uint8Array): string[] =>
  secret.length > 32
    ? []
    : [
        BigInt(`0x${Buffer.from(secret).toString('hex')}`).toString(),
        BigInt(`0x${Buffer.from(secret).reverse().toString('hex')}`).toString()
      ];
/** Every stretch of a string that could be base64 or base64url, decoded from each of its four alignments. */
const decodedRuns = (l: string): Buffer[] =>
  (l.match(/[A-Za-z0-9+/_-]{22,}/gu) ?? []).flatMap((run) => {
    const std = run.replace(/-/gu, '+').replace(/_/gu, '/');
    return [0, 1, 2, 3].map((skip) => Buffer.from(std.slice(skip), 'base64'));
  });
/** Whether any leaf carries these bytes: raw, as hex in any case, as a number, or inside base64 of anything. */
const carries = (caught: unknown[], secret: Uint8Array): boolean => {
  const runs = runsOf(secret);
  const hexRuns = runs.map((r) => r.toString('hex'));
  const decimals = decimalsOf(secret);
  const within = (b: Uint8Array) => runs.some((r) => Buffer.from(b).indexOf(r) >= 0);
  return caught.some((c) =>
    leaves(c).some((l) => {
      if (l instanceof Uint8Array) return within(l);
      const lower = l.toLowerCase();
      if (hexRuns.some((h) => lower.includes(h)) || decimals.some((d) => l.includes(d))) return true;
      return decodedRuns(l).some(within);
    })
  );
};

/** Every 16-byte run of the unproven transaction found in none of `publicParts` and not a run of a few repeated bytes:
 * the parts the proof hides, so a piece of it is found however it was cut. */
const privateRunsOf = (unprovenTx: Uint8Array, publicParts: readonly Uint8Array[]): Set<string> => {
  const inPublic = new Set<string>();
  for (const publicPart of publicParts) {
    for (let i = 0; i + WINDOW <= publicPart.length; i += 1)
      inPublic.add(Buffer.from(publicPart.subarray(i, i + WINDOW)).toString('hex'));
  }
  const out = new Set<string>();
  for (let i = 0; i + WINDOW <= unprovenTx.length; i += 1) {
    const run = unprovenTx.subarray(i, i + WINDOW);
    if (new Set(run).size < 8) continue;
    const hex = Buffer.from(run).toString('hex');
    if (!inPublic.has(hex)) out.add(hex);
  }
  return out;
};
/** Whether any leaf holds one of these runs: raw, as hex at either nibble, or inside base64 of anything. */
const carriesAnyRun = (caught: unknown[], runs: ReadonlySet<string>): boolean => {
  const within = (b: Uint8Array) => {
    for (let i = 0; i + WINDOW <= b.length; i += 1)
      if (runs.has(Buffer.from(b.subarray(i, i + WINDOW)).toString('hex'))) return true;
    return false;
  };
  const hexRuns = (l: string): Buffer[] =>
    (l.match(/[0-9a-fA-F]{32,}/gu) ?? []).flatMap((h) =>
      [h, h.slice(1)].map((x) => Buffer.from(x.slice(0, x.length - (x.length % 2)), 'hex'))
    );
  return caught.some((c) =>
    leaves(c).some((l) =>
      l instanceof Uint8Array
        ? within(l)
        : within(Buffer.from(l, 'latin1')) || hexRuns(l).some(within) || decodedRuns(l).some(within)
    )
  );
};
/* An amount as the ledger may write it: its significant bytes either way round, as itself and as its 128-bit negative,
   and as a decimal; the amount chosen has six significant bytes, so a match is the amount and not a coincidence. */
const significantBytesOf = (v: bigint): Buffer =>
  Buffer.from(v.toString(16).padStart(v.toString(16).length + (v.toString(16).length % 2), '0'), 'hex');
const amountRunsOf = (value: bigint): Buffer[] =>
  [value, (1n << 128n) - value].flatMap((v) => {
    const low = significantBytesOf(v & ((1n << 48n) - 1n));
    return [low, Buffer.from(low).reverse()];
  });
const holdsAmount = (bytes: Uint8Array, value: bigint): boolean =>
  amountRunsOf(value).some((r) => Buffer.from(bytes).indexOf(r) >= 0) ||
  Buffer.from(bytes).toString('latin1').includes(value.toString());

/** The person's wallet as far as its private balancing goes: the wallet SDK's shielded balancing, built as the product
 * wallet builds it, over coins of the deposit's token and one of another. */
const aWalletHolding = (network: string) => {
  const keys = L.ZswapSecretKeys.fromSeed(new Uint8Array(32).map((_, i) => 91 + i));
  let wallet = Shielded.CoreWallet.initEmpty(keys, network);
  for (const [token, value] of [
    [TOKEN, (VALUE * 6n) / 10n],
    [TOKEN, (VALUE * 7n) / 10n],
    [OTHER_TOKEN, VALUE * 3n]
  ] as const) {
    const coin = L.createShieldedCoinInfo(token, value);
    const output = L.ZswapOutput.new(coin, 0, keys.coinPublicKey, keys.encryptionPublicKey);
    wallet = Shielded.CoreWallet.apply(wallet, keys, L.ZswapOffer.fromOutput(output, token, value));
  }
  const context = {
    coinSelection: chooseCoin,
    coinsAndBalancesCapability: Shielded.CoinsAndBalances.makeDefaultCoinsAndBalancesCapability(),
    keysCapability: Shielded.Keys.makeDefaultKeysCapability()
  };
  const balancing = Shielded.Transacting.makeDefaultTransactingCapability({ networkId: network }, () => context);
  return {
    /** The deposit as the chain would receive it once this wallet has paid for it. */
    payFor: (publicPart: L.Transaction<L.SignatureEnabled, L.NoProof, L.NoBinding>) => {
      const answered = balancing.balanceTransaction(keys, wallet, publicPart);
      if (Either.isLeft(answered)) throw answered.left;
      const [added] = answered.right;
      if (added === undefined) throw new Error('the wallet found nothing to pay for');
      return publicPart.merge(added.eraseProofs());
    }
  };
};

describe.skipIf(!KEYS_ON_DISK)(
  'A DEPOSIT FROM THE PAGE, BUILT ON THE DEVICE [needs contracts/managed-vault/keys; `npm run compact:vault -- --full` builds them]',
  () => {
    const zk = new NodeZkConfigProvider(new URL('../../../contracts/managed-vault', import.meta.url).pathname);
    const compiled = CompiledContract.make('Vault', vaultModule.Contract).pipe(
      CompiledContract.withWitnesses({
        noteToSpend: () => {
          throw new Error('a deposit spends no note');
        },
        nonceSecret: () => {
          throw new Error('a deposit spends no note');
        }
      })
    );
    const PROVEN = new Uint8Array(96).map((_, i) => (i * 37 + 11) & 0xff);
    /* Parameters the chain could hold that are not the ledger's starting ones: one field of them changed. */
    const STARTING = L.LedgerParameters.initialParameters().serialize();
    const CHAIN_PARAMETERS = STARTING.slice();
    CHAIN_PARAMETERS[CHAIN_PARAMETERS.length - 1] = present(CHAIN_PARAMETERS[CHAIN_PARAMETERS.length - 1]) ^ 0x01;
    let unproven: Uint8Array[];
    let erased: Uint8Array[];
    let builtWith: Uint8Array[];
    const deps = () =>
      ({
        ledger: L,
        vault: vaultModule,
        runtimeState: runtime.ContractState,
        compiled,
        zkConfig: zk,
        network: NET,
        contracts: (() => {
          const real = contractCallsOf({
            contracts,
            types: midnightTypes,
            ledger: L,
            ContractState: runtime.ContractState,
            settingsFor: transactionSettingsFor,
            accountModuleFor
          });
          return {
            ...real,
            buildCall: (zkc: unknown, asked: Parameters<typeof real.buildCall>[1], enc: unknown) => {
              builtWith.push(asked.read.parameters);
              return real.buildCall(zkc, asked, enc);
            }
          };
        })(),
        prove: async (handed: Provable) => {
          /* A call comes as Midnight.js's sealed handle, a deploy as the ledger's own transaction. */
          const tx = midnightTypes.LedgerTransaction.isLedgerTransaction(handed)
            ? handed.deserialize({ v9: L.Transaction })
            : handed;
          unproven.push(tx.serialize());
          erased.push(tx.eraseProofs().serialize());
          return { serialize: () => PROVEN };
        }
      }) satisfies VaultBuilderDeps & { vault: typeof vaultModule };
    let vault: Hex;
    let state: string;
    /* The vault's state with its commitment to `secret`: the vault holds the secret the company's records hold. */
    let stateHolding: (secret: string) => string;

    beforeAll(async () => {
      unproven = [];
      erased = [];
      builtWith = [];
      const built = await buildVaultDeploy({ ...deps(), prove: async (tx) => tx }, { account: ACCOUNT });
      vault = built.vault;
      const deploy = L.Transaction.deserialize('signature', 'pre-proof', 'pre-binding', built.proven);
      /* The vault as its account leaves it once adopted, its first secret approved and every sealed copy written; a vault
         fresh from its deploy takes no money (`src/wiring/vault-submission.test.ts` pins that). */
      const action = present([...(deploy.intents?.values() ?? [])][0]?.actions[0]);
      if (!(action instanceof L.ContractDeploy)) throw new Error('the vault deploy carries no deploy');
      const initial = action.initialState.serialize();
      stateHolding = (secret: string): string => {
        const deployed = L.ContractState.deserialize(initial);
        const fields = present(deployed.data.state.asArray());
        const held = vaultModule.pureCircuits.secretCommitmentOf(Buffer.from(vault, 'hex'), Buffer.from(secret, 'hex'));
        const bytes32 = new runtime.CompactTypeBytes(32);
        const aligned = (b: Uint8Array) => ({ value: bytes32.toValue(b), alignment: bytes32.alignment() });
        const commitment = L.StateValue.newCell(aligned(held));
        let next = L.StateValue.newArray();
        /* And the mark the last sealed copy leaves, without which the vault still takes no money. */
        const written = L.StateValue.newMap(
          present(present(fields[7]).asMap()).insert(
            aligned(vaultModule.pureCircuits.copiesWrittenKey()),
            L.StateValue.newCell(aligned(held))
          )
        );
        fields.forEach((f, i) => {
          next = next.arrayPush(i === 5 ? commitment : i === 7 ? written : f);
        });
        deployed.data = new L.ChargedState(next);
        return Buffer.from(deployed.serialize()).toString('base64');
      };
      state = stateHolding('51'.repeat(31) + '00');
    });

    it('SENDS THE SERVICE ONLY THE DEPOSIT THE WALLET FINISHED, WHICH SHOWS NO TOKEN OR AMOUNT, AND NOTHING SENT ANYWHERE CARRIES THE NONCE, ITS SECRET OR ANY PART OF THE UNPROVEN TRANSACTION', async () => {
      unproven = [];
      erased = [];
      builtWith = [];
      const wallet = aWalletHolding(NET);
      const finished: Uint8Array[] = [];
      const caught: { to: string; what: unknown }[] = [];
      const catching = (to: string, what: unknown) => {
        caught.push({ to, what });
      };

      /* The worker's own handler behind the page's own client, on this device. */
      const builder = vaultBuilderOver(
        aWorkerOnThePageThread(async () => workerDepsWith(deps())),
        NET
      );
      let chosen: { nonce: string; token: string; value: string } | null = null;
      const reads: (TransactionRead | null)[] = [];
      const notes: string[] = [];
      const sentToTheService: unknown[] = [];
      const askedOfTheWallet: string[] = [];
      /* The vault as this device's worker reads it at the wallet's indexer; the read of a real state is
         `vault-on-chain-here.test.ts`'s. */
      const watched = {
        ...builder,
        deposit: async (i: Parameters<typeof builder.deposit>[0]) => {
          chosen = i.coin;
          return builder.deposit(i);
        },
        /* Nothing here is proved, so the product's own reader reads what the prover was given and what the wallet finished,
           with their proofs left out; the built one ends an hour on, as the call is built. */
        readTransaction: async (i: { transaction: string }) => {
          const bytes =
            i.transaction === Buffer.from(PROVEN).toString('base64')
              ? erased[erased.length - 1]!
              : Buffer.from(i.transaction, 'base64');
          const unproved = {
            Transaction: {
              deserialize: (s: 'signature', _p: 'proof', _b: 'binding' | 'pre-binding', raw: Uint8Array) =>
                L.Transaction.deserialize(s, 'no-proof', 'no-binding', raw)
            }
          };
          const read = readTransaction({ ledger: unproved }, bytes);
          reads.push(read);
          return read === null ? null : { ...read, timeToLive: Date.now() + 60 * 60_000 };
        },
        vaultOnChain: async (i: { vault: string; indexer: unknown }) => {
          catching('device read', [i.vault, i.indexer]);
          return {
            onChain: true as const,
            state,
            notes: [...notes],
            notesFromThisBuild: true,
            retired: false,
            everCreated: [],
            authority: { committee: [], threshold: 1 },
            account: ACCOUNT,
            started: true,
            circuits: null,
            accountCircuits: null
          };
        },
        /* The block a deposit is built on, read by this device's worker at the wallet's indexer, never asked of the service. */
        chainAtOneBlock: async (i: { vault: string; account: string; indexer: unknown }) => {
          catching('device block', [i.vault, i.account, i.indexer]);
          return {
            blockHash: 'b1'.repeat(32),
            vaultState: state,
            zswapState: '',
            parameters: Buffer.from(CHAIN_PARAMETERS).toString('base64'),
            accountState: ''
          };
        },
        eventsOf: async () => {
          throw new Error('no events');
        },
        /* The account's count of removals, read at the same block: none here. */
        startStanding: async () => ({
          standing: {
            adopted: true,
            removals: 0,
            adoption: {
              proposal: 'a0'.repeat(32),
              open: false,
              approvals: 1,
              needed: 1,
              stale: false,
              payload: 'a1'.repeat(32),
              named: vault,
              salt: 'a2'.repeat(32)
            }
          }
        }),
        /* The vault's history, asked by the output the send could not name: one transaction, which made it. */
        createdBy: async (i: { vault: string; commitment: string; indexer: unknown }) => {
          catching('device created-by', [i.vault, i.commitment, i.indexer]);
          return {
            transactionHash: LANDED_IN,
            events: [
              {
                transactionHash: LANDED_IN,
                details: { tag: 'zswapOutput', commitment: i.commitment, contract: vault, mtIndex: '0' }
              }
            ]
          };
        }
      };

      /* The records route: every record filed or asked for, as the device hands it over. */
      const kept = new Map<WireRecord, MemorySealedPoolStore>();
      const records = (r: WireRecord) => {
        const s = kept.get(r) ?? kept.set(r, new MemorySealedPoolStore()).get(r)!;
        return new Proxy(s, {
          get: (target, p) => {
            const v: unknown = Reflect.get(target, p);
            return typeof v === 'function'
              ? (...args: unknown[]) => {
                  catching(`records ${r} ${String(p)}`, args);
                  return Reflect.apply(v, target, args);
                }
              : v;
          }
        });
      };

      /* The product's service, which answers what the chain holds. */
      const view = (): TestView => ({
        vault,
        onChain: true,
        committee: null,
        heldByCommittee: true,
        started: true,
        state,
        notes: [...notes],
        everCreated: []
      });
      const service: VaultService = {
        keys: async () => {
          catching('service keys', []);
          return { committee: null, why: null, readers: [] };
        },
        deploy: async () => {
          throw new Error('no deploy');
        },
        handover: async () => {
          throw new Error('no handover');
        },
        chain: async (v) => {
          catching('service chain', [v]);
          return view();
        },
        /* Only a vault's start reads its block through the service; a deposit never does. */
        payoutState: async (v) => {
          catching('service payout-state', [v]);
          throw new Error('a deposit never asks the service for its block');
        },
        deposit: async (v, tx) => {
          catching('service deposit', [v, tx]);
          sentToTheService.push(tx);
          /* The chain shows the note: its held commitment, worked out by the test from what the device chose. */
          notes.push((await builder.commitments({ vault, coin: chosen! })).held);
          return { txRef: 'r1', transactionHash: null };
        },
        payout: async () => {
          throw new Error('no payout');
        },
        merge: async () => {
          throw new Error('no merge');
        },
        payoutPublicly: async () => {
          throw new Error('no payout');
        }
      };
      /* What this browser keeps of the deposit on its way, every write watched. */
      const sealedStore = inFlightInMemory();
      const inFlightRecords: InFlightRecords = {
        get: (slot) => sealedStore.get(slot),
        add: (slot, record) => {
          catching('browser in-flight', [slot, record]);
          return sealedStore.add(slot, record);
        },
        replace: (slot, claim, record) => {
          catching('browser in-flight', [slot, claim, record]);
          return sealedStore.replace(slot, claim, record);
        },
        remove: (slot, claim) => sealedStore.remove(slot, claim)
      };
      const companyKey = new Uint8Array(32).map((_, i) => 200 - i);
      const wrapping = recordsKeypairFrom(companyKey);
      const me = { signerId: 'ada', wrappingSecret: wrapping.secret, companyKey };
      const doors = {
        sleep: async () => undefined,
        waitMs: 3,
        everyMs: 1,
        service,
        me,
        records,
        /* The wallet's read: the account has adopted this vault. */
        account: ACCOUNT,
        onChain: async (v: string) => ({
          holders: {
            committee: [],
            threshold: 1,
            seats: [],
            approvals: 1,
            vaultThresholds: [],
            policyBar: null,
            seatBar: seatBarOf(1, null),
            adoptedVaults: [v],
            founding: '4a'.repeat(32),
            foundingCommittee: [{ tag: 'schnorr', value: '11'.repeat(32) }]
          }
        }),
        myRecordsKey: recordsKeypairFrom(companyKey).publicKey,
        signers: async () => [{ id: 'ada', wrappingPublicKey: wrapping.publicKey }]
      };
      /* The pool is opened from this device's own read of the vault, at the indexer the wallet names, as the deposit is. */
      await openCompanyVaultPool(
        {
          ...doors,
          builder: watched,
          indexer: async () => ({
            indexerUri: 'https://indexer.example/api/v3/graphql',
            indexerWsUri: 'wss://indexer.example/api/v3/graphql/ws'
          })
        },
        vault,
        async () => undefined
      );
      /* The vault holds the secret the company's records now hold, as a started vault does: the worker checks it. */
      state = stateHolding(
        openNonceSecrets((await kept.get('nonce-secret')!.get(vault))!, vault, recordsKeypairFrom(companyKey))
          .secrets[0]!
      );
      /* RED WHEN: the worker's own comparison says yes for a secret the vault's commitment does not name. */
      expect(await builder.secretIsTheVaults({ vault, state, secret: '52'.repeat(31) + '00' })).toBe(false);
      /* The page's own source, a private token paid in by the person's wallet, over an asset whose private token is this test's. */
      const source = privateTokenFromTheWallet(
        async (ask) => {
          catching('wallet', ask);
          askedOfTheWallet.push(ask.transaction);
          /* The wallet is asked with the proven bytes, and pays for the transaction they stand for: the one the prover was
             given, whose public part is what a proof leaves for the chain. */
          const paid = wallet.payFor(
            L.Transaction.deserialize('signature', 'no-proof', 'no-binding', erased[erased.length - 1]!)
          );
          finished.push(paid.serialize());
          return { transaction: Buffer.from(finished[0]!).toString('base64'), leaves: [] };
        },
        new StaticAssetRegistry([
          {
            code: TOKEN,
            symbol: 'DEP',
            name: 'DEP',
            decimals: 0,
            enabled: true,
            sortOrder: 1,
            ledger: { shielded: TOKEN, unshielded: null }
          }
        ])
      );
      const done = await depositFromSource(
        {
          ...doors,
          company: LABEL,
          account: ACCOUNT,
          builder: watched,
          inFlight: inFlightOver(inFlightRecords, wrapping.secret),
          indexer: async () => ({
            indexerUri: 'https://indexer.example/api/v3/graphql',
            indexerWsUri: 'wss://indexer.example/api/v3/graphql/ws'
          })
        },
        vault,
        source,
        { code: TOKEN, value: VALUE }
      );

      /* ---- the deposit happened, and what the service was sent is what the wallet finished ---- */
      expect(done.note.value).toBe(VALUE);
      /* RED WHEN: the ledger's own record of the coin built, read off what the wallet finished, is not the commitment this device worked out for it. */
      const own = (await builder.commitments({ vault, coin: chosen! })).output;
      /* Read twice: the deposit as built, and as the wallet handed it back with its own coins and change beside it. */
      expect(reads.map((r) => r?.coinsForContracts)).toEqual([
        [{ contract: vault.toLowerCase(), commitment: own.toLowerCase() }],
        [{ contract: vault.toLowerCase(), commitment: own.toLowerCase() }]
      ]);
      /* RED WHEN: a deposit whose send named no transaction is recorded without the one its own output was found in. */
      expect(done.note.createdIn).toBe(LANDED_IN);
      expect(unproven, 'the deposit was built once, on this device').toHaveLength(1);
      const asked = askedOfTheWallet;
      /* RED WHEN: the builder hands back the unproven transaction, or the wallet is asked with anything but the proven one. */
      expect(asked).toEqual([Buffer.from(PROVEN).toString('base64')]);
      const sent = sentToTheService;
      /* RED WHEN: the page sends the service anything but what the wallet answered. */
      expect(sent).toEqual([Buffer.from(finished[0]!).toString('base64')]);
      /* RED WHEN: the deposit is built with the ledger's starting parameters, or with anything but what the chain served. */
      expect(
        Buffer.from(CHAIN_PARAMETERS).equals(Buffer.from(STARTING)),
        'the parameters served are the starting ones'
      ).toBe(false);
      expect(
        builtWith.map((b) => Buffer.from(b).toString('hex')),
        "the deposit was not built with the chain's parameters"
      ).toEqual([Buffer.from(CHAIN_PARAMETERS).toString('hex')]);
      /* Every door a deposit uses was watched, so a search over them searched something. */
      expect(
        [...new Set(caught.map((c) => c.to.split(' ').slice(0, 2).join(' ')))].sort(),
        'RED WHEN: a door stops being watched'
      ).toEqual([
        'browser in-flight',
        'device block',
        'device created-by',
        'device read',
        'records deposit-journal',
        'records nonce-secret',
        'records pool',
        'service deposit',
        'wallet'
      ]);

      /* ---- what the chain is sent states neither the deposit's token nor its amount ---- */
      const onChain = L.Transaction.deserialize('signature', 'no-proof', 'no-binding', finished[0]!);
      const before = L.Transaction.deserialize('signature', 'no-proof', 'no-binding', erased[0]!);
      type Unproved = L.Transaction<L.Signaturish, L.Proofish, L.Bindingish>;
      const deltasOf = (t: Unproved) =>
        [t.guaranteedOffer, ...(t.fallibleOffer?.values() ?? [])]
          .filter((o) => o !== undefined)
          .flatMap((o) => [...o.deltas.entries()]);
      const shieldedImbalancesOf = (t: Unproved) =>
        [0, ...(t.intents?.keys() ?? []), ...(t.fallibleOffer?.keys() ?? [])].flatMap((segment) =>
          [...t.imbalances(segment).entries()].filter(([k]) => k.tag === 'shielded')
        );
      /* The control: before the wallet pays, the chain would see the token and the amount, and the searches below see them too. */
      expect(deltasOf(before), 'the deposit before the wallet pays states its token and amount').toEqual([
        [TOKEN, -VALUE]
      ]);
      expect(
        carries([erased[0]!], Buffer.from(TOKEN, 'hex')),
        'the search cannot see the token where the chain would'
      ).toBe(true);
      expect(holdsAmount(erased[0]!, VALUE), 'the search cannot see the amount where the chain would').toBe(true);
      /* RED WHEN: the wallet pays in another section than the deposit's, or short, or not at all - a delta is left. */
      expect(deltasOf(onChain), 'the finished deposit states a token and amount in public').toEqual([]);
      expect(shieldedImbalancesOf(onChain), 'the finished deposit leaves a private token unbalanced').toEqual([]);
      /* RED WHEN: the service's deposit refusal stops reading the private offer - it then sends a deposit that states both. */
      expect(
        refusalForDeposit(before, { vault }),
        'the service would send a deposit that states its token and amount'
      ).toMatch(/could have seen which token it moves and how much/);
      /* RED WHEN: the refusal reads the network fee, or a zero entry, as money stated - the finished deposit is then never sent. */
      expect(refusalForDeposit(onChain, { vault }), 'the service refuses the finished deposit').toBeNull();
      /* RED WHEN: the token or the amount appears anywhere in what the chain is sent, however it is written. */
      expect(carries([finished[0]!], Buffer.from(TOKEN, 'hex')), 'the finished deposit names its token').toBe(false);
      expect(holdsAmount(finished[0]!, VALUE), 'the finished deposit names its amount').toBe(false);

      /* ---- and nothing any of them was sent carries a secret ---- */
      const inside = (x: string) => `{"note":"${x}"}`;
      const opened = openNonceSecrets(
        (await kept.get('nonce-secret')!.get(vault))!,
        vault,
        recordsKeypairFrom(companyKey)
      );
      const nonce = Buffer.from(done.note.nonce, 'hex');
      const secrets: [string, Uint8Array][] = [
        ["the deposit's nonce", nonce],
        ['the key the nonce is derived from', currentDepositNonceKey(opened)],
        ...opened.secrets.map(
          (s, i) => [`the vault's nonce secret, epoch ${i + 1}`, Buffer.from(s, 'hex')] as [string, Uint8Array]
        ),
        ['the key the wallet released for the company', companyKey],
        ["the signer's records key", Buffer.from(recordsKeypairFrom(companyKey).secret, 'hex')],
        ["the signer's wrapping key", Buffer.from(wrapping.secret, 'hex')],
        ['the unproven transaction', unproven[0]!]
      ];
      const leaked = secrets.flatMap(([name, secret]) =>
        caught.filter((c) => carries([c.what], secret)).map((c) => `${name}, in: ${c.to}`)
      );
      /* RED WHEN: any request, record or wallet ask carries one of them - in hex, in bytes, or inside base64. */
      expect(leaked, 'these left the device').toEqual([]);
      /* ---- and what this browser keeps of the deposit on its way states none of it ---- */
      const keptHere = caught.filter((c) => c.to === 'browser in-flight');
      expect(keptHere.length, 'the deposit was kept on its way').toBeGreaterThan(0);
      /* Searched as it is kept, and with every hex string in it read back as text, since a field could be hex-encoded. */
      const asText = (what: unknown) => {
        const json = JSON.stringify(what);
        return [
          json,
          ...(json.match(/[0-9a-f]{16,}/giu) ?? []).map((h) =>
            Buffer.from(h.length % 2 === 0 ? h : h.slice(1), 'hex').toString('latin1')
          )
        ]
          .join('\n')
          .toLowerCase();
      };
      const inTheClear = keptHere.filter(
        (c) =>
          carries([c.what], nonce) ||
          carries([c.what], Buffer.from(TOKEN, 'hex')) ||
          [nonce.toString('hex'), TOKEN, VALUE.toString(), VALUE.toString(16)].some((x) =>
            asText(c.what).includes(x.toLowerCase())
          )
      );
      /* RED WHEN: the note of a deposit on its way is kept unsealed - its nonce, its token or its amount is then in this browser. */
      expect(
        inTheClear.map((c) => c.to),
        'the deposit on its way is kept in the clear'
      ).toEqual([]);
      /* RED WHEN any request, record, wallet ask or answer carries any part of the unproven transaction the proof does not
         leave public, cut anywhere, not only whole. */
      const privateRuns = privateRunsOf(unproven[0]!, [
        erased[0]!,
        Buffer.from(vault, 'hex'),
        Buffer.from(vault, 'latin1'),
        Buffer.from(state, 'base64'),
        CHAIN_PARAMETERS
      ]);
      expect(
        privateRuns.size,
        'the unproven transaction has no part the proof hides, so this search searches nothing'
      ).toBeGreaterThan(64);
      expect(
        caught.filter((c) => carriesAnyRun([c.what], privateRuns)).map((c) => c.to),
        'part of the unproven transaction left the device'
      ).toEqual([]);
      const at = Buffer.from(unproven[0]!).indexOf(Buffer.from(nonce.subarray(0, WINDOW)));
      expect(at, 'the unproven transaction does not carry the nonce where the search looks').toBeGreaterThanOrEqual(0);
      const aroundTheNonce = unproven[0]!.subarray(Math.max(0, at - 24), at + 24);
      const elsewhere = [...privateRuns][Math.floor(privateRuns.size / 2)]!;
      for (const [how, what] of [
        ['a piece around the nonce, raw', aroundTheNonce],
        [
          'a piece around the nonce, in base64 inside a longer string',
          inside(Buffer.from(aroundTheNonce).toString('base64'))
        ],
        ['a piece around the nonce, in hex at an odd nibble', `f${Buffer.from(aroundTheNonce).toString('hex')}`],
        ['one hidden run from elsewhere in it, in base64url', Buffer.from(elsewhere, 'hex').toString('base64url')]
      ] as [string, unknown][]) {
        expect(carriesAnyRun([what], privateRuns), `the search cannot see ${how}`).toBe(true);
      }
      expect(
        carriesAnyRun([erased[0]!, finished[0]!, PROVEN], privateRuns),
        'the search finds hidden parts in public bytes'
      ).toBe(false);

      /* ---- the search finds a nonce where one is: the unproven transaction carries it ---- */
      expect(
        carries([unproven[0]!], nonce),
        'the search cannot see the nonce, so the searches above prove nothing'
      ).toBe(true);
      expect(
        carries([Buffer.from(unproven[0]!).toString('base64')], nonce),
        'the search cannot see inside base64'
      ).toBe(true);
      expect(carries([toHex(nonce).toUpperCase()], nonce), 'the search cannot see hex in capitals').toBe(true);
      const controls: [string, unknown][] = [
        ['a decimal number', BigInt(`0x${toHex(nonce)}`)],
        [
          'a decimal number, the bytes reversed',
          BigInt(`0x${Buffer.from(nonce).reverse().toString('hex')}`).toString()
        ],
        ['base64url', Buffer.from(nonce).toString('base64url')],
        ['base64 inside a longer string', inside(Buffer.from(nonce).toString('base64'))],
        [
          'base64 at an odd place in a longer string',
          `x${Buffer.concat([Buffer.from([1]), nonce]).toString('base64')}`
        ],
        ['the bytes reversed', Buffer.from(nonce).reverse()],
        ['an ArrayBuffer', new Uint8Array(nonce).buffer],
        ['a Map', new Map([['k', toHex(nonce)]])],
        ['a Set', new Set([toHex(nonce)])]
      ];
      for (const [how, what] of controls) {
        expect(carries([what], nonce), `the search cannot see the nonce as ${how}`).toBe(true);
      }
      /* ---- and the transaction's public part, which is what a proof leaves for the chain, does not ---- */
      expect(carries([erased[0]!], nonce), "the deposit's public part names its nonce").toBe(false);
      expect(carries([finished[0]!], nonce), 'the finished deposit names its nonce').toBe(false);
    }, 120_000);
  }
);
