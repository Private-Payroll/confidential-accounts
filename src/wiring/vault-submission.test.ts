import * as runtime from '@midnight-ntwrk/compact-runtime';
import { CompiledContract } from '@midnightntwrk/compact-js';
import * as L from '@midnightntwrk/ledger-v9';
import { NodeZkConfigProvider } from '@midnightntwrk/midnight-js-node-zk-config-provider';
import { ACCOUNT_KEYS, keysOnDisk, provingKeysHere, VAULT_KEYS } from 'vaults-contracts/test/keys-on-disk';
import { callsTheProductBuilds } from 'vaults-contracts/test/the-calls-the-product-builds';
import * as vaultModule from 'vaults-contracts/vault';
import type { Hex } from 'vaults-core/core/crypto.js';
import { depositCoinFor, depositReferenceOf } from 'vaults-core/midnight/deposits-on-the-chain.js';
import type { OnChainAuthority } from 'vaults-core/midnight/ledger.js';
import {
  circuitsRefusal,
  startingLedgerFrom,
  vaultBornHeldRefusal,
  type VaultStartingLedger
} from 'vaults-core/midnight/vault-circuits.js';
import { type Committee, committeeReplacement } from 'vaults-core/midnight/vault-committee.js';
import { VAULT_CIRCUITS } from 'vaults-core/midnight/vault-contract.js';
import {
  type AClaim,
  aCoinMadeAndSpent,
  aCoinPaid,
  aCoinSpent,
  aCoinToAPerson,
  aPersonsCoinSpent,
  aPublicCoinSpent,
  aPublicCoinToAPerson,
  type Beside,
  type Call,
  callsIn,
  noIntent,
  publicMoney,
  sending
} from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import {
  anAccountCountingNoRemovals,
  aVaultTakingDepositsUnder
} from 'vaults-core/testing/a-vault-that-takes-a-deposit.js';
import { keyFileAround } from 'vaults-core/testing/an-operation-holding.js';
import {
  refusalForSecretCopy,
  refusalForSetNonceSecret,
  refusalForStartAccountCall
} from 'vaults-core/wiring/calls-moving-nothing.js';
import { refusalForMerge, refusalForPayout, refusalForPublicPayout } from 'vaults-core/wiring/payout-submission.js';
import { buildDeposit, buildVaultBornHeld, type VaultBuilderDeps } from 'vaults-web-shared/vault-builder.js';
import { beforeAll, describe, expect, it } from 'vitest';

import { readVaultDeploy, refusalForHandover } from './deploy-and-handover-submission.js';
import { refusalForDeposit } from './deposit-submission.js';
import { type ContractAnswer, refusalToPutMoneyIn, vaultIsTheCompanys } from './vault-funding-gate.js';

/** What the fee payer pays for on a vault, read off the transactions the device's builder makes, unproven. */
const NET = 'undeployed';
const ACCOUNT = 'c0'.repeat(32);
const zk = new NodeZkConfigProvider(new URL('../../contracts/managed-vault', import.meta.url).pathname);
const noWitness = (): never => {
  throw new Error('no witness runs in this file');
};
const notReached = (): never => {
  throw new Error('not reached');
};
const deps: VaultBuilderDeps = {
  ledger: L,
  runtimeState: runtime.ContractState,
  contracts: callsTheProductBuilds(),
  compiled: CompiledContract.make<vaultModule.Contract<object>>('Vault', vaultModule.Contract).pipe(
    CompiledContract.withWitnesses({ noteToSpend: noWitness, nonceSecret: noWitness })
  ),
  zkConfig: zk,
  prove: async (tx) => tx,
  network: NET
};
type Unproven = L.Transaction<L.SignatureEnabled, L.PreProof, L.PreBinding>;
const readDeploy = (b: Uint8Array): Unproven => L.Transaction.deserialize('signature', 'pre-proof', 'pre-binding', b);
/** The one deploy a vault's creation transaction carries. */
const theDeployIn = (tx: Unproven): L.ContractDeploy => {
  const action = tx.intents?.values().next().value?.actions[0];
  if (!(action instanceof L.ContractDeploy)) throw new Error('the transaction carries no deploy');
  return action;
};
const canSerialize = (value: unknown): value is { serialize(): Uint8Array } =>
  typeof value === 'object' && value !== null && 'serialize' in value && typeof value.serialize === 'function';
const startingLedgerOf = (state: unknown): VaultStartingLedger => {
  if (!canSerialize(state)) throw new Error('this is not a contract state');
  return startingLedgerFrom(vaultModule.ledger(runtime.ContractState.deserialize(state.serialize()).data));
};
const vk = (n: number) => L.signatureVerifyingKey(L.signingKeyFromBip340(new Uint8Array(32).fill(n)));
const byValue = (a: L.SignatureVerifyingKey, b: L.SignatureVerifyingKey) => (a.value < b.value ? -1 : 1);
const keys = [vk(1), vk(2)].sort(byValue);
const committee: Committee = { committee: keys, threshold: 2 };

/** These assertions read the account's and the vault's verifier keys, which only the two compiles produce; the job that builds them runs this file. */
const KEYS = keysOnDisk([ACCOUNT_KEYS, VAULT_KEYS]);
const KEYS_ON_DISK = provingKeysHere();
if (!KEYS_ON_DISK) {
  console.log(
    "  NOT CHECKED HERE: the account's and the vault's verifier keys are not on disk as this build compiled them, so what" +
      ' the fee payer will pay for on a vault was not read off real transactions: ' +
      KEYS.why
  );
}

/* Reads plain objects only, so it runs on a checkout with no verifying keys. */
describe("A VAULT'S AUTHORITY, READ OFF ITS STATE", () => {
  it("READS A VAULT'S AUTHORITY WITH EVERY KEY IN LOWER CASE, AND REFUSES A KEY WRITTEN WITH A 0x PREFIX", async () => {
    const { authorityOfState } = await import('vaults-core/midnight/vault-circuits.js');
    const ck = keys;
    const held = (value: (v: string) => string, counter: unknown = 0n) => ({
      maintenanceAuthority: { committee: ck.map((k) => ({ tag: k.tag, value: value(k.value) })), threshold: 2, counter }
    });
    /* RED WHEN: a vault's authority is read by anything but `authorityIn`, so a key's digits are kept as written. */
    expect(authorityOfState(held((v) => v.toUpperCase()))?.committee.map((k) => k.value)).toEqual(
      ck.map((k) => k.value.toLowerCase())
    );
    /* RED WHEN: a key with a prefix is read as the key without it. */
    expect(authorityOfState(held((v) => `0x${v}`))).toBeNull();
    /* RED WHEN: a counter below zero, or one that is not a bigint, is read as how often the vault changed hands. */
    expect(authorityOfState(held((v) => v, -1n))).toBeNull();
    expect(authorityOfState(held((v) => v, 0))).toBeNull();
    expect(authorityOfState(held((v) => v, 3n))?.counter).toBe(3n);
  });

  it('A DEPLOY HELD BY EXACTLY THE COMMITTEE IT WAS ASKED FOR IS STILL REFUSED WHEN THAT COMMITTEE IS ONE NO CONTRACT MAY HOLD', () => {
    const [k] = keys;
    const bornHeldBy = (holders: Committee) =>
      vaultBornHeldRefusal(
        {
          maintenanceAuthority: {
            committee: holders.committee.map((x) => ({ ...x })),
            threshold: holders.threshold,
            counter: 0n
          }
        },
        { account: ACCOUNT, holders, verifierKeys: new Map(), startingLedgerOf: notReached },
        'a vault this service pays for'
      );
    /* RED WHEN: a deploy whose committee is the one expected is paid for though it lists one key twice. */
    expect(bornHeldBy({ committee: [k!, k!], threshold: 1 })).toMatch(
      /^this is not a vault this service pays for: .*are the same key.*Nothing was sent\.$/u
    );
    /* RED WHEN: a deploy held at a threshold above its keys - which nobody could ever change - is paid for. */
    expect(bornHeldBy({ committee: [k!], threshold: 2 })).toMatch(/can never be met.*Nothing was sent\.$/u);
  });
});

describe('A PRIVATE DEPOSIT INTO THE VAULT, AS THE FEE PAYER READS IT', () => {
  const VAULT = 'ab'.repeat(32);
  const DEPOSIT: Call[] = [[VAULT, 'deposit']];
  const expect_ = { vault: VAULT, account: ACCOUNT };
  /* A coin into the vault paid for by the depositor's own coin, so the offer states no token and no amount. */
  const hidden = () => aPersonsCoinSpent(5n).merge(aCoinPaid(5n, VAULT));

  it('REFUSES ANOTHER ENTRY POINT, PUBLIC MONEY, A FEE PAID ELSEWHERE, OR NO CALL AT ALL', () => {
    /* RED WHEN: the call, the public offers, the fee or the count of calls is not read. */
    expect(refusalForDeposit(callsIn([[VAULT, 'payout']]), expect_)).toMatch(
      /something other than this vault's deposit/
    );
    expect(refusalForDeposit(callsIn([[VAULT, new TextEncoder().encode('deposit')]]), expect_)).toBeNull();
    expect(refusalForDeposit(callsIn(DEPOSIT, { guaranteedUnshieldedOffer: aPublicCoinSpent() }), expect_)).toMatch(
      /moves public money/
    );
    expect(refusalForDeposit(callsIn(DEPOSIT, { dustRegistered: true }), expect_)).toMatch(
      /network fee from somewhere else/
    );
    expect(refusalForDeposit(callsIn([], { deploy: true }), expect_)).toMatch(/something other than call the vault/);
    expect(refusalForDeposit(callsIn([]), expect_)).toMatch(/calls nothing/);
    expect(refusalForDeposit(noIntent(), expect_)).toMatch(/calls nothing/);
  });

  it('REFUSES A DEPOSIT WHOSE PRIVATE PART STILL STATES A TOKEN OR AN AMOUNT, IN ANY PART, AND SENDS ONE THAT STATES NEITHER', () => {
    const states = /could have seen which token it moves/;
    expect(refusalForDeposit(callsIn(DEPOSIT, { guaranteedOffer: hidden() }), expect_)).toBeNull();
    /* RED WHEN: neither an offer's deltas nor the sums are read - the deposit's token and amount are published. */
    expect(refusalForDeposit(callsIn(DEPOSIT, { guaranteedOffer: aCoinPaid(5n, VAULT) }), expect_)).toMatch(states);
    /* RED WHEN: a fallible part's coins are read neither for their deltas nor for its own sums. */
    const fallible = { guaranteedOffer: hidden(), fallibleOffer: aCoinPaid(5n, VAULT, 1) };
    expect(refusalForDeposit(callsIn(DEPOSIT, fallible), expect_)).toMatch(states);
    /* RED WHEN: the transaction's own imbalances are not read, here the call's own public money. */
    const owing = callsIn([[VAULT, 'deposit', sending(5n)]], { guaranteedOffer: hidden() });
    expect(refusalForDeposit(owing, expect_)).toMatch(states);
    /* RED WHEN: only the guaranteed part's imbalance is read - an imbalance in a fallible part is sent. */
    const late = callsIn([[VAULT, 'deposit', { fallible: { unshieldedOutputs: publicMoney(5n) } }]], {
      guaranteedOffer: hidden()
    });
    expect(refusalForDeposit(late, expect_)).toMatch(states);
    /* Every refusal says nothing was sent and what to do. */
    expect(refusalForDeposit(owing, expect_)).toMatch(/Nothing was sent and no money moved\. Put the money in again/);
  });

  it("PAYS FOR THE ACCOUNT CALL THE VAULT'S DEPOSIT CLAIMS, ONCE, BY ITS CONTRACT, CIRCUIT AND COMMITMENT, AND NO OTHER", () => {
    const other = /something other than this vault's deposit/;
    const deposit = (claim: AClaim): Call => [VAULT, 'deposit', { claims: [claim] }];
    const count: Call = [ACCOUNT, 'removalCount'];
    /* RED WHEN: the account call a deposit's proof claims is refused, so no private deposit is ever paid for. */
    expect(refusalForDeposit(callsIn([deposit({ of: 1 }), count]), expect_)).toBeNull();
    /* RED WHEN: a call is paid for on a claim that names another circuit with the same commitment. */
    expect(refusalForDeposit(callsIn([deposit({ of: 1, circuit: 'recordPaymentFromVault' }), count]), expect_)).toMatch(
      other
    );
    /* RED WHEN: one claim pays for a second call with the same contract, circuit and commitment. */
    const twice = callsIn([deposit({ of: 1 }), count, [ACCOUNT, 'removalCount', { commitmentOf: 1 }]]);
    expect(refusalForDeposit(twice, expect_)).toMatch(other);
    /* RED WHEN: a call is paid for on a claim that names another contract. */
    expect(refusalForDeposit(callsIn([deposit({ of: 1, address: 'c3'.repeat(32) }), count]), expect_)).toMatch(other);
    /* RED WHEN: a call claimed only by a contract the vault did not claim through is paid for. */
    const relayed = callsIn([deposit({ of: 1 }), [ACCOUNT, 'removalCount', { claims: [{ of: 2 }] }], count]);
    expect(refusalForDeposit(relayed, expect_)).toMatch(other);
    /* RED WHEN: a call the deposit claims is paid for at a contract other than the vault's own company account. */
    const elsewhere = 'c3'.repeat(32);
    expect(
      refusalForDeposit(callsIn([deposit({ of: 1, address: elsewhere }), [elsewhere, 'removalCount']]), expect_)
    ).toMatch(other);
  });
});

describe.skipIf(!KEYS_ON_DISK)(
  'what the fee payer pays for on a vault [needs contracts/managed/keys and contracts/managed-vault/keys; `npm run compact` then `npm run compact:vault -- --full` build them]',
  () => {
    let deploy: Unproven;
    let temporary: L.SigningKey;
    let vault: string;
    let verifierKeys: Map<string, Uint8Array>;

    beforeAll(async () => {
      const built = await buildVaultBornHeld(deps, { account: ACCOUNT, holders: committee });
      deploy = readDeploy(built.proven);
      /* Any key outside the committee: what the old hand-over was signed with, which the readers below still refuse. */
      temporary = L.signingKeyFromBip340(new Uint8Array(32).fill(9));
      vault = built.address;
      verifierKeys = new Map(
        await Promise.all(VAULT_CIRCUITS.map(async (c) => [c, await zk.getVerifierKey(c)] as const))
      );
    });

    const expectations = () => ({ account: ACCOUNT, holders: committee, verifierKeys, startingLedgerOf });
    const deploying = (...states: L.ContractState[]) => callsIn([], { deploys: states });
    const refusalOf = (v: { vault: string } | { refusal: string }) => ('refusal' in v ? v.refusal : null);

    describe('A VAULT DEPLOYED FOR THIS COMPANY', () => {
      it("is read, held by the company's committee from its first transaction, at the address the device built", () => {
        expect(readVaultDeploy(deploy, expectations())).toEqual({ vault });
      });

      it("REFUSES A VAULT PINNED TO ANOTHER COMPANY'S ACCOUNT", () => {
        expect(refusalOf(readVaultDeploy(deploy, { ...expectations(), account: 'd0'.repeat(32) }))).toMatch(
          /pinned to a different company's account/
        );
      });

      it('REFUSES A VAULT THAT STARTS WITH ANYTHING WRITTEN BESIDES ITS ACCOUNT', () => {
        const d = theDeployIn(deploy);
        /* What the device's builder writes, read through the vault's own ledger: nothing besides the account. */
        expect(startingLedgerOf(d.initialState)).toEqual({
          account: ACCOUNT,
          notes: 0n,
          payments: 0n,
          nonceCommitment: '00'.repeat(32),
          copiesWritten: '00'.repeat(32),
          splitJournal: 0n,
          secretCopies: 0n,
          deposits: 0n,
          reserved: 0n,
          retired: false,
          converterSet: false,
          started: false
        });
        /* RED WHEN a deploy that starts marked retired is read as a new vault: it would never take the money it is made for. */
        expect(
          refusalOf(
            readVaultDeploy(deploy, {
              ...expectations(),
              startingLedgerOf: (s) => ({ ...startingLedgerOf(s), retired: true })
            })
          )
        ).toMatch(/starts marked retired/);
        for (const written of [{ notes: 1n }, { deposits: 1n }, { payments: 1n }]) {
          const withIt = (s: unknown) => ({ ...startingLedgerOf(s), ...written });
          expect(
            refusalOf(readVaultDeploy(deploy, { ...expectations(), startingLedgerOf: withIt })),
            JSON.stringify(written, (_k, v) => String(v))
          ).toMatch(/starts with records a new vault does not have/);
        }
        /* RED WHEN a deploy that wrote its own secret, a copy, a split or a reserved entry is read as a new vault: it would take money before the account approved anything. */
        for (const written of [
          { nonceCommitment: '00'.repeat(31) + '01' },
          { copiesWritten: '00'.repeat(31) + '01' },
          { splitJournal: 1n },
          { secretCopies: 1n },
          { reserved: 1n }
        ]) {
          const withIt = (s: unknown) => ({ ...startingLedgerOf(s), ...written });
          expect(
            refusalOf(readVaultDeploy(deploy, { ...expectations(), startingLedgerOf: withIt })),
            JSON.stringify(written, (_k, v) => String(v))
          ).toMatch(/only the company's approved runs may write/);
        }
        expect(
          refusalOf(
            readVaultDeploy(deploy, {
              ...expectations(),
              startingLedgerOf: (s) => ({ ...startingLedgerOf(s), account: 'c0' })
            })
          )
        ).toMatch(/not a vault's/);
        expect(
          refusalOf(
            readVaultDeploy(deploy, {
              ...expectations(),
              startingLedgerOf: () => {
                throw new Error('no');
              }
            })
          )
        ).toMatch(/not a vault's/);
      });

      it('REFUSES A CIRCUIT THIS BUILD DID NOT COMPILE, AND NAMES IT', () => {
        const swapped = new Map(verifierKeys);
        const k = new Uint8Array(swapped.get('payout')!);
        k[k.length - 1] = (k[k.length - 1] ?? 0) ^ 1;
        swapped.set('payout', k);
        expect(refusalOf(readVaultDeploy(deploy, { ...expectations(), verifierKeys: swapped }))).toMatch(
          /its 'payout' circuit is not the one this service's build compiled/
        );
      });

      it('REFUSES A CIRCUIT THAT HIDES A SECOND KEY IN ITS OTHER SLOT, AND NAMES IT', () => {
        const d = theDeployIn(deploy);
        const state = L.ContractState.deserialize(d.initialState.serialize());
        const op = state.operation('payout');
        if (op === undefined) throw new Error('the vault has no payout circuit');
        op.verifierKey = keyFileAround('a key nobody compiled', 'older');
        state.setOperation('payout', op);
        /* RED WHEN: the service pays for a vault whose circuits are judged by the one key the ledger's own reading shows. */
        expect(refusalOf(readVaultDeploy(deploying(state), expectations()))).toMatch(
          /its 'payout' circuit is not the one this service's build compiled/
        );
      });

      it("REFUSES ANY AUTHORITY BUT EXACTLY THE COMPANY'S COMMITTEE AT ITS THRESHOLD, NEVER CHANGED, AND A STATE THAT HOLDS MONEY", () => {
        const d = theDeployIn(deploy);
        const state = d.initialState;
        const as = (mutate: (s: L.ContractState) => void) => {
          const copy = L.ContractState.deserialize(state.serialize());
          mutate(copy);
          return deploying(copy);
        };
        const held = /held from its first transaction by the company's committee/;
        const ck = keys;
        /* RED WHEN a vault held by one key outside the committee - the old temporary key - is read as the company's. */
        expect(
          refusalOf(
            readVaultDeploy(
              as((s) => {
                s.maintenanceAuthority = new L.ContractMaintenanceAuthority([vk(9)], 1, 0n);
              }),
              expectations()
            )
          )
        ).toMatch(held);
        /* RED WHEN the committee is compared by its size, its first key, or as a set rather than exactly. */
        expect(
          refusalOf(
            readVaultDeploy(
              as((s) => {
                s.maintenanceAuthority = new L.ContractMaintenanceAuthority([ck[0]!, vk(9)], 2, 0n);
              }),
              expectations()
            )
          )
        ).toMatch(held);
        expect(
          refusalOf(
            readVaultDeploy(
              as((s) => {
                s.maintenanceAuthority = new L.ContractMaintenanceAuthority([...ck].reverse(), 2, 0n);
              }),
              expectations()
            )
          )
        ).toMatch(held);
        expect(
          refusalOf(
            readVaultDeploy(
              as((s) => {
                s.maintenanceAuthority = new L.ContractMaintenanceAuthority([...ck, vk(9)], 2, 0n);
              }),
              expectations()
            )
          )
        ).toMatch(held);
        /* RED WHEN the threshold is not compared, or a deploy at a counter other than 0 is read as born. */
        expect(
          refusalOf(
            readVaultDeploy(
              as((s) => {
                s.maintenanceAuthority = new L.ContractMaintenanceAuthority([...ck], 1, 0n);
              }),
              expectations()
            )
          )
        ).toMatch(held);
        expect(
          refusalOf(
            readVaultDeploy(
              as((s) => {
                s.maintenanceAuthority = new L.ContractMaintenanceAuthority([...ck], 2, 1n);
              }),
              expectations()
            )
          )
        ).toMatch(held);
        /* RED WHEN several keys at a threshold of one, matching the company's committee, are refused: the company may choose them. */
        const severalAtOne = { committee: [...committee.committee], threshold: 1 };
        expect(
          refusalOf(
            readVaultDeploy(
              as((s) => {
                s.maintenanceAuthority = new L.ContractMaintenanceAuthority([...ck], 1, 0n);
              }),
              { ...expectations(), holders: severalAtOne }
            )
          )
        ).toBeNull();
        expect(
          refusalOf(
            readVaultDeploy(
              as(() => undefined),
              expectations()
            )
          )
        ).toBeNull();
        const rich = L.ContractState.deserialize(state.serialize());
        rich.balance = new Map([[{ tag: 'shielded', raw: L.shieldedToken().raw }, 1n]]);
        expect(refusalOf(readVaultDeploy(deploying(rich), expectations()))).toMatch(/start holding money/);
        const fewer = new L.ContractState();
        fewer.data = state.data;
        fewer.maintenanceAuthority = state.maintenanceAuthority;
        for (const name of state.operations().slice(1)) {
          const op = state.operation(name);
          if (op !== undefined) fewer.setOperation(name, op);
        }
        expect(refusalOf(readVaultDeploy(deploying(fewer), expectations()))).toMatch(
          /circuits other than the vault's own/
        );
      });

      it("REFUSES A VAULT WHOSE COMMITTEE KEYS ARE NOT PLAIN HEX STRINGS, EVEN WHEN THEY NAME THE COMPANY'S KEYS", () => {
        const d = theDeployIn(deploy);
        const state = d.initialState;
        const ck = keys;
        const holding = (tag: (t: string) => unknown) => ({
          maintenanceAuthority: {
            committee: ck.map((k) => ({ tag: tag(k.tag), value: k.value })),
            threshold: 2,
            counter: 0n
          },
          serialize: () => state.serialize(),
          operations: () => state.operations(),
          operation: (n: string) => state.operation(n)
        });
        const what = 'a new vault for this company';
        /* The control: the same keys written as plain strings are the company's committee. */
        expect(
          vaultBornHeldRefusal(
            holding((t) => t),
            expectations(),
            what
          )
        ).toBeNull();
        /* RED WHEN: a vault's authority is read by anything but `authorityIn`, so a key whose kind is not a plain string is taken. */
        expect(
          vaultBornHeldRefusal(
            holding((t) => new String(t)),
            expectations(),
            what
          )
        ).toMatch(/held from its first transaction by the company's committee/);
      });

      it('REFUSES ANYTHING BUT ONE DEPLOY: a call, two actions, two intents, or coins', () => {
        const state = theDeployIn(deploy).initialState;
        expect(refusalOf(readVaultDeploy(callsIn([[vault, 'deposit']]), expectations()))).toMatch(
          /something other than deploy/
        );
        expect(refusalOf(readVaultDeploy(deploying(state, state), expectations()))).toMatch(/exactly one thing/);
        const twice = callsIn([], { deploys: [state], secondIntent: true });
        expect(refusalOf(readVaultDeploy(twice, expectations()))).toMatch(/exactly one set of actions/);
        const coins = callsIn([], { deploys: [state], guaranteedOffer: aCoinToAPerson() });
        expect(refusalOf(readVaultDeploy(coins, expectations()))).toMatch(/moves coins/);
        const fee = callsIn([], { deploys: [state], dustRegistered: true });
        expect(refusalOf(readVaultDeploy(fee, expectations()))).toMatch(/moves coins/);
        expect(refusalOf(readVaultDeploy(noIntent(), expectations()))).toMatch(/exactly one set of actions/);
      });
    });

    describe("THE VAULT HANDED TO THE COMPANY'S COMMITTEE", () => {
      const onChain = (over: Partial<OnChainAuthority> = {}): OnChainAuthority => ({
        committee: [{ tag: 'schnorr', value: 'aa'.repeat(32) }],
        threshold: 1,
        counter: 0n,
        shape: 'one-key',
        hasDuplicateMembers: false,
        ...over
      });
      const handover = (to: Committee, counter = 0n, sign = true) => {
        let u = committeeReplacement(L, { vault, counter, to });
        if (sign) u = u.addSignature(0n, L.signData(temporary, u.dataToSign));
        return L.Transaction.fromParts(
          NET,
          undefined,
          undefined,
          L.Intent.new(new Date(Date.now() + 60_000)).addMaintenanceUpdate(u)
        );
      };

      it('is paid for when it installs exactly the committee, against the counter the chain holds', () => {
        expect(refusalForHandover(handover(committee), { vault, to: committee, onChain: onChain() })).toBeNull();
      });

      it('REFUSES OTHER KEYS, ANOTHER THRESHOLD, ANOTHER ORDER, OR ONE KEY FEWER', () => {
        const other: Committee = {
          committee: [vk(1), vk(3)].sort((a, b) => (a.value < b.value ? -1 : 1)),
          threshold: 2
        };
        expect(refusalForHandover(handover(other), { vault, to: committee, onChain: onChain() })).toMatch(
          /not this company's committee/
        );
        const lower: Committee = { ...committee, threshold: 1 };
        expect(refusalForHandover(handover(lower), { vault, to: committee, onChain: onChain() })).toMatch(
          /not this company's committee/
        );
        const reversed = { committee: [...committee.committee].reverse(), threshold: 2 };
        expect(refusalForHandover(handover(committee), { vault, to: reversed, onChain: onChain() })).toMatch(
          /not this company's committee/
        );
        const one: Committee = { committee: [vk(1)], threshold: 1 };
        expect(refusalForHandover(handover(one), { vault, to: committee, onChain: onChain() })).toMatch(
          /not this company's committee/
        );
      });

      it('REFUSES A VAULT WHOSE TEMPORARY KEY ALREADY CHANGED ITS RULES, however the handover is built', () => {
        /* One key, counter 1: the key it was created with has signed a change already - perhaps to its circuits. */
        for (const builtAt of [1n, 0n]) {
          expect(
            refusalForHandover(handover(committee, builtAt), {
              vault,
              to: committee,
              onChain: onChain({ counter: 1n })
            })
          ).toMatch(/already changed by the key it was created with/);
        }
      });

      it('REFUSES A STALE COUNTER, ANOTHER VAULT, A VAULT ALREADY HANDED OVER, AND AN UNSIGNED CHANGE', () => {
        expect(refusalForHandover(handover(committee, 1n), { vault, to: committee, onChain: onChain() })).toMatch(
          /built against counter 1/
        );
        expect(
          refusalForHandover(handover(committee), { vault: 'ee'.repeat(32), to: committee, onChain: onChain() })
        ).toMatch(/changes a different contract/);
        expect(
          refusalForHandover(handover(committee), { vault, to: committee, onChain: onChain({ shape: 'committee' }) })
        ).toMatch(/nothing to hand over/);
        expect(
          refusalForHandover(handover(committee, 0n, false), { vault, to: committee, onChain: onChain() })
        ).toMatch(/nobody signed it/);
      });

      it('REFUSES A DEPLOY OR A CALL SENT AS A HANDOVER', () => {
        expect(refusalForHandover(deploy, { vault, to: committee, onChain: onChain() })).toMatch(
          /something other than change the vault's rules/
        );
        expect(refusalForHandover(callsIn([[vault, 'deposit']]), { vault, to: committee, onChain: onChain() })).toMatch(
          /something other than change the vault's rules/
        );
      });
    });

    describe('A DEPOSIT INTO THE VAULT', () => {
      /* The block both contracts are read at: the vault as given, and the company's account answering its removal count. */
      const blockOf = async (vaultState: Uint8Array) => ({
        blockHash: '99'.repeat(32),
        vaultState,
        zswapState: new L.ZswapChainState().serialize(),
        /* A fresh chain's parameters: this file reads the transaction's shape, not what it costs. */
        parameters: L.LedgerParameters.initialParameters().serialize(),
        accountState: await anAccountCountingNoRemovals()
      });

      it('IS REFUSED BY THE VAULT ITSELF WHILE IT HAS NO SECRET, before anything is built or sent', async () => {
        const vaultState = theDeployIn(deploy).initialState.serialize();
        /* RED WHEN a vault fresh from its deploy, which no account has adopted, takes a deposit. */
        await expect(
          buildDeposit(deps, {
            vault,
            account: ACCOUNT,
            coin: { nonce: 'c1'.repeat(32), token: 'ab'.repeat(32), value: 5n },
            sender: 1n,
            reference: new Uint8Array(32),
            chain: await blockOf(vaultState)
          })
        ).rejects.toThrow(/takes no money yet/);
      });

      it("IS NOT SENT BEFORE THE WALLET HAS BALANCED IT, BECAUSE IT THEN STATES ITS TOKEN AND AMOUNT; AND IT CALLS ONLY THIS VAULT'S DEPOSIT", async () => {
        /* The vault as an approved secret run and its last sealed copy leave it, taking deposits under that secret. */
        const vaultState = await aVaultTakingDepositsUnder(
          theDeployIn(deploy).initialState.serialize(),
          new Uint8Array(32).fill(0x51)
        );
        const { coin, sender } = depositCoinFor(
          vaultModule.ledger(runtime.ContractState.deserialize(vaultState).data),
          vaultModule.pureCircuits,
          { token: 'ab'.repeat(32) as Hex, value: 5n }
        );
        const built = await buildDeposit(deps, {
          vault,
          account: ACCOUNT,
          coin: { nonce: coin.nonce, token: coin.token, value: coin.value },
          sender,
          reference: depositReferenceOf(),
          chain: await blockOf(vaultState)
        });
        const tx = readDeploy(built.proven);
        expect(tx.guaranteedOffer?.outputs.length).toBe(1);
        expect(
          [...(tx.guaranteedOffer?.deltas.entries() ?? [])],
          'the control: the unbalanced deposit states both'
        ).toEqual([['ab'.repeat(32), -5n]]);
        /* RED WHEN: the refusal stops reading the private offer's deltas and imbalances. */
        expect(refusalForDeposit(tx, { vault, account: ACCOUNT })).toMatch(
          /could have seen which token it moves and how much/
        );
        expect(refusalForDeposit(tx, { vault: 'ee'.repeat(32), account: ACCOUNT })).toMatch(
          /something other than this vault's deposit/
        );
      });
    });

    describe('WHETHER MONEY MAY GO IN, READ FROM THE CHAIN', () => {
      /* The chain answered for the contract's state: all the gate is handed of it, never who holds its rules. */
      const read = (_: Record<string, unknown> = {}): ContractAnswer => ({ state: 'answered' });

      /* The account half is handed a read that passes, so each row below is about the vault and nothing else. */
      const ok = read({});
      const gate = (vaultRead: ContractAnswer, over: Record<string, unknown> = {}): string | null =>
        refusalToPutMoneyIn({
          label: 'v',
          what: 'no money goes in',
          vault: vaultRead,
          vaultCircuits: null,
          pinnedAccount: 'acc',
          started: true,
          companyAccount: 'acc',
          account: ok,
          accountCircuits: null,
          bornHeld: { vault: true, account: true },
          ...over
        })?.why ?? null;

      it('NOT INTO A VAULT THAT IS NOT STARTED: no secret approved, or a secret whose sealed copies are not all on the chain', () => {
        /* RED WHEN the gate offers a deposit the vault will refuse in its circuit, after the money was booked. */
        expect(gate(read({}), { started: false })).toMatch(/has not yet adopted it and approved its first secret/);
        expect(gate(read({}), { started: false })).toMatch(/Nothing was sent\./);
        expect(gate(read({}))).toBeNull();
      });

      it('A VAULT NOT YET STARTED IS STILL HELD BY THE COMMITTEE: its handover is not sent again, and its start is what is owed', () => {
        const facts = {
          label: 'v',
          what: 'no money goes in',
          vault: read({}),
          vaultCircuits: null,
          pinnedAccount: 'acc',
          started: false,
          companyAccount: 'acc',
          account: ok,
          accountCircuits: null,
          bornHeld: { vault: true, account: true }
        };
        /* RED WHEN: the question a handover waits on folds in the start - a handed-over vault is then handed over again and refused. */
        expect(vaultIsTheCompanys(facts)).toBeNull();
        /* RED WHEN: a vault not started is not named as one whose start is owed. */
        expect(refusalToPutMoneyIn(facts)).toMatchObject({ notStarted: true, heldByOthers: false });
      });

      it("READS A VAULT AS STARTED ONLY WHEN ITS LAST SEALED COPY CLOSED THE CURRENT SECRET'S LIST", () => {
        const zero = (n: number) => ({ size: () => BigInt(n) });
        const ledgerWith = (commitment: Uint8Array, written: Uint8Array) => ({
          account: { bytes: new Uint8Array(32).fill(1) },
          notes: zero(0),
          payments: 0n,
          reserved0: zero(0),
          nonceCommitment: commitment,
          splitJournal: zero(0),
          copiesRoot: zero(1),
          copiesCount: zero(1),
          copiesLeft: zero(1),
          copiesWritten: written,
          earlierSecrets: zero(0),
          copies: zero(1),
          reserved1: zero(0),
          reserved2: zero(0),
          reserved3: zero(0),
          reserved4: zero(0),
          reserved5: zero(0),
          reserved6: zero(0),
          retired: false,
          converter: { bytes: new Uint8Array(32) },
          deposits: zero(0),
          depositKeys: zero(1),
          secretRemovals: zero(1)
        });
        const c = new Uint8Array(32).fill(0x51);
        /* RED WHEN a vault with a secret but copies still to write is read as started. */
        expect(startingLedgerFrom(ledgerWith(c, new Uint8Array(32))).started).toBe(false);
        /* RED WHEN a list finished for an earlier secret counts for this one. */
        expect(startingLedgerFrom(ledgerWith(c, new Uint8Array(32).fill(0x52))).started).toBe(false);
        /* RED WHEN a vault with no secret at all is read as started. */
        expect(startingLedgerFrom(ledgerWith(new Uint8Array(32), new Uint8Array(32))).started).toBe(false);
        expect(startingLedgerFrom(ledgerWith(c, c)).started).toBe(true);
      });

      it('whoever holds the vault and the account on the chain, and never when the chain could not be asked', () => {
        /* RED WHEN: the gate is handed, or reaches for, anything of a contract but whether the chain answered for it -
         * who holds its rules would then be a fact a payment could stop on. */
        const seen: string[] = [];
        const watched = (): ContractAnswer =>
          new Proxy({ state: 'answered' } as ContractAnswer, {
            get(t, p, r) {
              if (typeof p === 'string') seen.push(p);
              return Reflect.get(t, p, r);
            }
          });
        expect(gate(watched(), { account: watched() })).toBeNull();
        expect(seen.filter((p) => p !== 'state' && p !== 'why')).toEqual([]);
        /* RED WHEN: a read that went unanswered is taken for an answer. */
        expect(gate({ state: 'unreachable', why: 'down' })).toMatch(/could not be asked/);
        expect(gate({ state: 'absent', why: 'none' })).toMatch(/could not be asked/);
        expect(gate(read({}), { account: { state: 'unreachable', why: 'down' } })).toMatch(/could not be asked/);
      });

      it("A VAULT WHOSE PROOFS ARE NOT THIS BUILD'S IS NOT FUNDED, whoever holds it", () => {
        const d = theDeployIn(deploy);
        expect(circuitsRefusal(d.initialState, verifierKeys, 'no')).toBeNull();
        const swapped = new Map(verifierKeys);
        const k = new Uint8Array(swapped.get('payout')!);
        k[0] = (k[0] ?? 0) ^ 1;
        swapped.set('payout', k);
        expect(circuitsRefusal(d.initialState, swapped, 'this vault is not funded')).toMatch(
          /^this vault is not funded: its 'payout' circuit/
        );
        const fewer = {
          operations: () => d.initialState.operations().slice(1),
          operation: (n: string) => d.initialState.operation(n)
        };
        expect(circuitsRefusal(fewer, verifierKeys, 'no')).toMatch(/circuits other than the vault's own/);
        expect(circuitsRefusal(null, verifierKeys, 'no')).toMatch(/circuits other than the vault's own/);
      });

      it('a door that keeps no record of how a contract was created funds nothing, whoever holds it', () => {
        /* RED WHEN: a door with no record of the creation stops refusing - a stranger's vault pinned to the company's
         * account would then be funded. */
        expect(gate(read({}), { bornHeld: null })).toMatch(/this tool keeps no record of how/);
      });
    });
  }
);

/** A private payment out as the fee payer reads it, over transactions the ledger built. */
describe('A PRIVATE PAYMENT OUT OF THE VAULT', () => {
  const VAULT = 'ab'.repeat(32);
  const OTHER = 'ee'.repeat(32);
  const PAYOUT: Call[] = [
    [ACCOUNT, 'recordPaymentFromVault'],
    [VAULT, 'payout']
  ];
  const coins = (...offers: L.ZswapOffer<L.PreProof>[]) => offers.reduce((all, one) => all.merge(one));
  const paid = (offer: L.ZswapOffer<L.PreProof>) => callsIn(PAYOUT, { guaranteedOffer: offer });
  const payout = () => paid(coins(aCoinSpent(10n, VAULT), aCoinPaid(7n), aCoinPaid(3n, VAULT)));
  const expect_ = { vault: VAULT, account: ACCOUNT };

  it("is paid for when it spends one of this vault's coins into one person's, with the change back to the vault, and asks this company's account", () => {
    expect(refusalForPayout(payout(), expect_)).toBeNull();
    /* A payment that spends a note exactly has no change. RED WHEN: the change output is required. */
    expect(refusalForPayout(paid(coins(aCoinSpent(7n, VAULT), aCoinPaid(7n))), expect_)).toBeNull();
    /* The coins may sit in a fallible part. RED WHEN: only the guaranteed offer is read. */
    const fallible = coins(aCoinSpent(5n, VAULT, 1), aCoinPaid(5n, undefined, 1));
    expect(refusalForPayout(callsIn(PAYOUT, { fallibleOffer: fallible }), expect_)).toBeNull();
  });

  it("REFUSES ANY CALL BUT THE VAULT'S PAYOUT AND THIS COMPANY'S APPROVAL OF IT", () => {
    /* RED WHEN: the call set is not compared exactly. */
    const refuse = /must call this vault's payout and this company's approval of it/;
    const calling = (calls: Call[]) => callsIn(calls, { guaranteedOffer: coins(aCoinSpent(7n, VAULT), aCoinPaid(7n)) });
    expect(refusalForPayout(calling([[VAULT, 'payout']]), expect_)).toMatch(refuse);
    expect(refusalForPayout(calling([[OTHER, 'recordPaymentFromVault'], PAYOUT[1]!]), expect_)).toMatch(refuse);
    expect(refusalForPayout(calling([PAYOUT[0]!, [OTHER, 'payout']]), expect_)).toMatch(refuse);
    expect(refusalForPayout(calling([PAYOUT[0]!, [VAULT, 'splitNote']]), expect_)).toMatch(refuse);
    expect(refusalForPayout(calling([...PAYOUT, [VAULT, 'payout']]), expect_)).toMatch(refuse);
    expect(refusalForPayout(callsIn([PAYOUT[0]!], { deploy: true }), expect_)).toMatch(
      /something other than call the vault and the account/
    );
    expect(refusalForPayout(callsIn(PAYOUT, { secondIntent: true }), expect_)).toMatch(/exactly one set of actions/);
    expect(refusalForPayout(noIntent(), expect_)).toMatch(/exactly one set of actions/);
  });

  it('REFUSES PUBLIC MONEY AND A FEE PAID FROM ELSEWHERE', () => {
    /* RED WHEN: either offer check is removed. */
    expect(refusalForPayout(callsIn(PAYOUT, { fallibleUnshieldedOffer: aPublicCoinToAPerson() }), expect_)).toMatch(
      /moves public money/
    );
    expect(refusalForPayout(callsIn(PAYOUT, { guaranteedUnshieldedOffer: aPublicCoinToAPerson() }), expect_)).toMatch(
      /moves public money/
    );
    expect(refusalForPayout(callsIn(PAYOUT, { dustRegistered: true }), expect_)).toMatch(
      /network fee from somewhere else/
    );
  });

  it("REFUSES A COIN THAT IS NOT THIS VAULT'S, A THIRD COIN, A SECOND PERSON, CHANGE SENT ELSEWHERE, OR A COIN MADE AND SPENT", () => {
    /* RED WHEN: the input's owner is not compared - another contract's coin would be spent under the company's fee. */
    const spends = /must spend one to 2 coins, every one of them this vault's/;
    expect(refusalForPayout(paid(coins(aCoinSpent(7n, OTHER), aCoinPaid(7n))), expect_)).toMatch(spends);
    /* RED WHEN: the bound is not the contract's own: a payment draws on one or two of the vault's notes, never a third. */
    const two = coins(aCoinSpent(3n, VAULT), aCoinSpent(4n, VAULT), aCoinPaid(7n));
    expect(refusalForPayout(paid(two), expect_)).toBeNull();
    const three = coins(aCoinSpent(2n, VAULT), aCoinSpent(2n, VAULT), aCoinSpent(3n, VAULT), aCoinPaid(7n));
    expect(refusalForPayout(paid(three), expect_)).toMatch(spends);
    /* RED WHEN: only the first coin's owner is compared - a second coin of anybody else's would ride on the company's fee. */
    const another = coins(aCoinSpent(3n, VAULT), aCoinSpent(4n, OTHER), aCoinPaid(7n));
    expect(refusalForPayout(paid(another), expect_)).toMatch(spends);
    /* RED WHEN: a person's own coin, which names no contract, is taken for the vault's. */
    expect(refusalForPayout(paid(coins(aPersonsCoinSpent(7n), aCoinPaid(7n))), expect_)).toMatch(spends);
    expect(refusalForPayout(paid(aCoinPaid(7n)), expect_)).toMatch(spends);
    /* RED WHEN: the person count is not checked. */
    const person = /pay exactly one person/;
    expect(refusalForPayout(paid(coins(aCoinSpent(7n, VAULT), aCoinPaid(3n), aCoinPaid(4n))), expect_)).toMatch(person);
    expect(refusalForPayout(paid(coins(aCoinSpent(7n, VAULT), aCoinPaid(7n, VAULT))), expect_)).toMatch(person);
    /* RED WHEN: a contract-owned output's owner is not compared. */
    const back = /may only go back to this vault/;
    const elsewhere = coins(aCoinSpent(7n, VAULT), aCoinPaid(4n), aCoinPaid(3n, OTHER));
    expect(refusalForPayout(paid(elsewhere), expect_)).toMatch(back);
    const twice = coins(aCoinSpent(7n, VAULT), aCoinPaid(3n), aCoinPaid(2n, VAULT), aCoinPaid(2n, VAULT));
    expect(refusalForPayout(paid(twice), expect_)).toMatch(back);
    const madeAndSpent = coins(aCoinSpent(7n, VAULT), aCoinPaid(7n), aCoinMadeAndSpent(VAULT));
    expect(refusalForPayout(paid(madeAndSpent), expect_)).toMatch(/makes and spends a coin in one go/);
  });

  it('REFUSES A PAYMENT THAT DOES NOT BALANCE IN ITS OWN MONEY, IN ANY PART', () => {
    /* RED WHEN: the imbalance check is removed, or reads only the guaranteed part. */
    const unbalanced = /does not balance in its own money/;
    expect(refusalForPayout(paid(coins(aCoinSpent(10n, VAULT), aCoinPaid(7n))), expect_)).toMatch(unbalanced);
    const anotherToken = coins(aCoinSpent(7n, VAULT), aCoinPaid(7n), aCoinPaid(1n, VAULT, 0, L.sampleRawTokenType()));
    expect(refusalForPayout(paid(anotherToken), expect_)).toMatch(unbalanced);
    const fallible = coins(aCoinSpent(5n, VAULT, 1), aCoinPaid(2n, undefined, 1));
    expect(refusalForPayout(callsIn(PAYOUT, { fallibleOffer: fallible }), expect_)).toMatch(unbalanced);
  });
});

/** A public payment out as the fee payer reads it, over transactions the ledger built. */
describe('A PUBLIC PAYMENT OUT OF THE VAULT', () => {
  const VAULT = 'ab'.repeat(32);
  const PUBLIC_ACCOUNT = 'cd'.repeat(32);
  const OTHER = 'ee'.repeat(32);
  const RECORD: Call = [PUBLIC_ACCOUNT, 'recordPaymentFromVault'];
  const SENDS: Call = [VAULT, 'payoutUnshielded', sending(1n)];
  const payout = (beside: Beside = {}, calls: Call[] = [RECORD, SENDS]) =>
    callsIn(calls, { guaranteedUnshieldedOffer: aPublicCoinToAPerson(), ...beside });
  const expect_ = { vault: VAULT, account: PUBLIC_ACCOUNT };

  it("is paid for when the vault's public payout pays one public address and asks this company's account", () => {
    expect(refusalForPublicPayout(payout(), expect_)).toBeNull();
    /* RED WHEN: a public payment is taken by the private payout's reader. */
    expect(refusalForPayout(payout(), expect_)).toMatch(/moves public money/);
  });

  it("REFUSES ANY CALL BUT THE VAULT'S PUBLIC PAYOUT AND THIS COMPANY'S APPROVAL OF IT", () => {
    const refuse = /must call this vault's public payout and this company's approval of it/;
    /* RED WHEN: the call set is not compared exactly, or the private payout is taken for the public one. */
    expect(refusalForPublicPayout(payout({}, [RECORD, [VAULT, 'payout', sending(1n)]]), expect_)).toMatch(refuse);
    expect(refusalForPublicPayout(payout({}, [[OTHER, 'recordPaymentFromVault'], SENDS]), expect_)).toMatch(refuse);
    expect(refusalForPublicPayout(payout({}, [RECORD, [OTHER, 'payoutUnshielded', sending(1n)]]), expect_)).toMatch(
      refuse
    );
    expect(refusalForPublicPayout(payout({}, [SENDS]), expect_)).toMatch(refuse);
  });

  it("REFUSES ONE THAT SPENDS ANYBODY'S COIN, MOVES PRIVATE MONEY, PAYS MORE THAN ONE ADDRESS, OR BRINGS ITS OWN FEE", () => {
    /* RED WHEN: a public input is let through - the fee payer would add DUST to a spend of somebody's coin. */
    expect(refusalForPublicPayout(payout({ guaranteedUnshieldedOffer: aPublicCoinSpent() }), expect_)).toMatch(
      /spends somebody's public coin/
    );
    /* RED WHEN: a private coin is let through on a public payment. */
    const privately = /moves private money as well/;
    expect(refusalForPublicPayout(payout({ guaranteedOffer: aCoinSpent(1n, VAULT) }), expect_)).toMatch(privately);
    expect(refusalForPublicPayout(payout({ fallibleOffer: aCoinPaid(1n, undefined, 1) }), expect_)).toMatch(privately);
    /* RED WHEN: the output count is not exactly one, across both parts. */
    expect(refusalForPublicPayout(payout({ fallibleUnshieldedOffer: aPublicCoinToAPerson() }), expect_)).toMatch(
      /must pay exactly one person/
    );
    expect(refusalForPublicPayout(callsIn([RECORD, SENDS]), expect_)).toMatch(/must pay exactly one person/);
    /* RED WHEN: a fee already paid from elsewhere is let through. */
    expect(refusalForPublicPayout(payout({ dustRegistered: true }), expect_)).toMatch(/already pays a network fee/);
    /* RED WHEN: anything but DUST left unbalanced is let through. */
    const unbalanced = /does not balance in its own money/;
    expect(refusalForPublicPayout(payout({}, [RECORD, [VAULT, 'payoutUnshielded', sending(2n)]]), expect_)).toMatch(
      unbalanced
    );
    /* RED WHEN: the intent's own segment is not asked - a public output left unbalanced there is paid for. */
    const inItsSegment = callsIn([RECORD, [VAULT, 'payoutUnshielded']], {
      fallibleUnshieldedOffer: aPublicCoinToAPerson()
    });
    expect(refusalForPublicPayout(inItsSegment, expect_)).toMatch(unbalanced);
  });
});

/** A vault's start as the fee payer reads it, over transactions the ledger built. */
describe("A VAULT'S START", () => {
  const VAULT = 'ab'.repeat(32);
  const OTHER = 'ee'.repeat(32);
  const tx = callsIn;
  const call = (address: string, circuit: string) => [address, circuit] as const;

  it("pays for one call to this company's account that moves nothing, and nothing else", () => {
    for (const circuit of ['propose', 'approve', 'adopt'] as const) {
      expect(refusalForStartAccountCall(tx([call(ACCOUNT, circuit)]), { account: ACCOUNT, circuit })).toBeNull();
    }
    const refuse = /Nothing was sent\./;
    /* RED WHEN: a step of a start is paid for on another account, or as another circuit than the route's. */
    expect(refusalForStartAccountCall(tx([call(OTHER, 'adopt')]), { account: ACCOUNT, circuit: 'adopt' })).toMatch(
      refuse
    );
    expect(
      refusalForStartAccountCall(tx([call(ACCOUNT, 'retireVault')]), { account: ACCOUNT, circuit: 'adopt' })
    ).toMatch(refuse);
    expect(
      refusalForStartAccountCall(tx([call(ACCOUNT, 'adopt'), call(ACCOUNT, 'approve')]), {
        account: ACCOUNT,
        circuit: 'adopt'
      })
    ).toMatch(refuse);
    /* RED WHEN: a step of a start that moves coins is paid for. */
    expect(
      refusalForStartAccountCall(tx([call(ACCOUNT, 'adopt')], { guaranteedOffer: aCoinToAPerson() }), {
        account: ACCOUNT,
        circuit: 'adopt'
      })
    ).toMatch(/moves coins/);
    expect(
      refusalForStartAccountCall(tx([call(ACCOUNT, 'adopt')], { guaranteedUnshieldedOffer: aPublicCoinToAPerson() }), {
        account: ACCOUNT,
        circuit: 'adopt'
      })
    ).toMatch(/moves coins/);
  });

  it("pays for the secret set only as this vault's setNonceSecret and this company's approval of it", () => {
    const both = [call(ACCOUNT, 'approveVaultChange'), call(VAULT, 'setNonceSecret')];
    expect(refusalForSetNonceSecret(tx(both), { vault: VAULT, account: ACCOUNT })).toBeNull();
    /* RED WHEN: a secret is set on another account's approval, on another vault, or with a third call beside it. */
    expect(refusalForSetNonceSecret(tx(both), { vault: VAULT, account: OTHER })).toMatch(/Nothing was sent/);
    expect(refusalForSetNonceSecret(tx(both), { vault: OTHER, account: ACCOUNT })).toMatch(/Nothing was sent/);
    expect(refusalForSetNonceSecret(tx([...both, call(VAULT, 'payout')]), { vault: VAULT, account: ACCOUNT })).toMatch(
      /Nothing was sent/
    );
    expect(refusalForSetNonceSecret(tx([call(VAULT, 'setNonceSecret')]), { vault: VAULT, account: ACCOUNT })).toMatch(
      /Nothing was sent/
    );
  });

  it('pays for one sealed copy written into this vault, and nothing else', () => {
    expect(refusalForSecretCopy(tx([call(VAULT, 'writeSecretCopy')]), { vault: VAULT })).toBeNull();
    /* RED WHEN: a copy written into another vault, or another call under this route, is paid for. */
    expect(refusalForSecretCopy(tx([call(OTHER, 'writeSecretCopy')]), { vault: VAULT })).toMatch(/Nothing was sent/);
    expect(refusalForSecretCopy(tx([call(VAULT, 'deposit')]), { vault: VAULT })).toMatch(/Nothing was sent/);
  });
});

describe("A MERGE OF A VAULT'S OWN NOTES", () => {
  const VAULT = 'ab'.repeat(32);
  const OTHER = 'ee'.repeat(32);
  const MERGE: Call[] = [[VAULT, 'mergeNotes']];
  const coins = (...offers: L.ZswapOffer<L.PreProof>[]) => offers.reduce((all, one) => all.merge(one));
  const spending = (n: number, owner = VAULT) => Array.from({ length: n }, () => aCoinSpent(1n, owner));
  const merge = (...offers: L.ZswapOffer<L.PreProof>[]) => callsIn(MERGE, { guaranteedOffer: coins(...offers) });
  const ofTwo = (beside: Beside = {}, calls = MERGE) =>
    callsIn(calls, { guaranteedOffer: coins(...spending(2), aCoinPaid(2n, VAULT)), ...beside });
  const expect_ = { vault: VAULT };

  it("is paid for when it spends two to four of this vault's coins into one the vault keeps, with one call to its mergeNotes", () => {
    for (const n of [2, 3, 4]) {
      /* RED WHEN: a merge of any size the vault takes is refused. */
      expect(refusalForMerge(merge(...spending(n), aCoinPaid(BigInt(n), VAULT)), expect_), String(n)).toBeNull();
    }
  });

  it("REFUSES ANY CALL BUT THIS VAULT'S MERGE, AND ANY COIN, PERSON OR PUBLIC MONEY A MERGE DOES NOT MOVE", () => {
    /* RED WHEN: the call is not compared exactly - a payout, another vault's merge, or a second call would be paid for. */
    const call = /exactly one call, this vault's mergeNotes/;
    expect(refusalForMerge(ofTwo({}, [[VAULT, 'payout']]), expect_)).toMatch(call);
    expect(refusalForMerge(ofTwo({}, [[OTHER, 'mergeNotes']]), expect_)).toMatch(call);
    expect(refusalForMerge(ofTwo({}, [...MERGE, ...MERGE]), expect_)).toMatch(call);
    /* RED WHEN: the input count or owner is not checked - one coin, five, or a coin that is not the vault's. */
    const spends = /two to 4 coins, every one of them this vault's/;
    expect(refusalForMerge(merge(...spending(1), aCoinPaid(1n, VAULT)), expect_)).toMatch(spends);
    expect(refusalForMerge(merge(...spending(5), aCoinPaid(5n, VAULT)), expect_)).toMatch(spends);
    expect(refusalForMerge(merge(...spending(1), ...spending(1, OTHER), aCoinPaid(2n, VAULT)), expect_)).toMatch(
      spends
    );
    expect(refusalForMerge(merge(...spending(1), aPersonsCoinSpent(1n), aCoinPaid(2n, VAULT)), expect_)).toMatch(
      spends
    );
    /* RED WHEN: an output to a person, a second output, or one to another contract is let through. */
    const kept = /exactly one coin, kept by this vault, and pay nobody/;
    expect(refusalForMerge(merge(...spending(2), aCoinPaid(2n)), expect_)).toMatch(kept);
    expect(refusalForMerge(merge(...spending(2), aCoinPaid(1n, VAULT), aCoinPaid(1n)), expect_)).toMatch(kept);
    expect(refusalForMerge(merge(...spending(2), aCoinPaid(2n, OTHER)), expect_)).toMatch(kept);
    expect(refusalForMerge(merge(...spending(2), aCoinPaid(2n, VAULT), aCoinMadeAndSpent(VAULT)), expect_)).toMatch(
      /makes and spends a coin in one go/
    );
    /* RED WHEN: either public offer, or a fee from elsewhere, is not checked. */
    expect(refusalForMerge(ofTwo({ guaranteedUnshieldedOffer: aPublicCoinSpent() }), expect_)).toMatch(
      /moves public money/
    );
    expect(refusalForMerge(ofTwo({ fallibleUnshieldedOffer: aPublicCoinToAPerson() }), expect_)).toMatch(
      /moves public money/
    );
    expect(refusalForMerge(ofTwo({ dustRegistered: true }), expect_)).toMatch(/network fee from somewhere else/);
    /* RED WHEN: coins in a fallible part are not read. */
    expect(refusalForMerge(ofTwo({ fallibleOffer: aCoinSpent(1n, OTHER, 1) }), expect_)).toMatch(spends);
  });

  it('REFUSES A MERGE THAT DOES NOT BALANCE IN ITS OWN MONEY', () => {
    /* RED WHEN: the imbalance check is removed. */
    expect(refusalForMerge(merge(...spending(2), aCoinPaid(1n, VAULT)), expect_)).toMatch(
      /does not balance in its own money/
    );
    expect(refusalForMerge(noIntent(), expect_)).toMatch(/exactly one set of actions/);
  });
});
