/** The client's own vault state against the real contract: the chain holds only commitments, so a client that blinds differently builds a vault whose money cannot move. */
import {
  ContractState,
  createCircuitContext,
  createConstructorContext,
  sampleContractAddress
} from '@midnight-ntwrk/compact-runtime';
import * as ocrt from '@midnightntwrk/onchain-runtime-v4';
import { NIGHT as NIGHT_TOKEN } from 'vaults-core/core/assets.js';
import { fromHex, type Hex, toHex } from 'vaults-core/core/crypto.js';
import type { ChainReadIndex } from 'vaults-core/midnight/note-index.js';
import { recipientOf } from 'vaults-core/midnight/payee-address.js';
import { buildRetryRun, buildRun, type PaymentFacts, type PayrollRun } from 'vaults-core/midnight/payout-tree.js';
import type { RunIdentity } from 'vaults-core/midnight/run-keys.js';
import { changeCoinOf } from 'vaults-core/midnight/vault-coins.js';
import {
  afterDeposit,
  afterStep,
  balanceOf,
  notesToSpend,
  type VaultNotes,
  withIndexRead,
  witnessesOver
} from 'vaults-core/midnight/vault-notes.js';
import { noFurtherNote, notePlaces } from 'vaults-core/midnight/vault-step-notes.js';
import { OTHER_TEST_TOKEN, TEST_TOKEN } from 'vaults-core/testing/assets.js';
import { payeeFor, payFor, unshieldedPayeeFor } from 'vaults-core/testing/payees.js';
import { vaultDetails } from 'vaults-core/testing/vault-details.js';
import { beforeEach, describe, expect, it } from 'vitest';

import { ledger as accountLedger, pureCircuits } from '../managed/contract/index.js';
import {
  Contract as Vault,
  ledger as vaultLedger,
  pureCircuits as vaultCircuits,
  type Witnesses
} from '../managed-vault/contract/index.js';
import { aDepositInto, type VaultState } from './a-vault-spending-one-note.js';
import { provingKeysHere } from './keys-on-disk.js';
import {
  AccountSimulator,
  type Change,
  change,
  NOT_IN_THE_APPROVED_RUN,
  privateStateFor,
  tokenBytes,
  vaultRunOf
} from './simulator.js';
import { carryTheAccount, type StartCircuits, startTheVault, TEST_VAULT_SECRET } from './start-a-vault.js';

/* The one place this test stands in for the chain: in process there is no commitment tree, so `0n` goes through the single door a chain-read index does. */
// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the one place a chain-read index is branded in a test.
const noTreeHere = 0n as ChainReadIndex;

/** Every call records the transaction that made its note, as the client does; with no chain to name a real hash, each call gets the next of these. */
let transactions = 0;
const aTransaction = (): Hex => {
  transactions += 1;
  return transactions.toString(16).padStart(64, '0');
};

/* A vault's call into its account binds to the account's verifier keys, read from this build's own keys folder. */
const ACCOUNT_KEYS_ON_DISK = provingKeysHere(['account']);

const NOW = 1_800_000_000;
const FROM = BigInt(NOW - 3_600);
const UNTIL = BigInt(NOW + 3_600);
const BLOCK = '0'.repeat(64);

const bytes = (n: number) => new Uint8Array(32).fill(n);
const A = privateStateFor(1);
const B = privateStateFor(2);
/* Each token is the asset a run names, since the account checks a payment's token against the asset the run's root commits to; the fixture token has both forms. */
const TOKEN_BYTES = tokenBytes(TEST_TOKEN);
/** The token the product launches with, and it is UNSHIELDED by definition. */
const NIGHT = tokenBytes(NIGHT_TOKEN);
const ALICE = bytes(0x0a);
const BOB = bytes(0x0b);
const CAROL = bytes(0x0c);

const carrying = (sim: AccountSimulator, d: ReturnType<typeof privateStateFor>, c: Change) => sim.applying(d, c);
const ledgerOf = (state: VaultState) => vaultLedger(state instanceof ContractState ? state.data : state);
/** The raw token a ledger entry is keyed by, or undefined when the entry is not of an unshielded or shielded token. */
const rawOf = (token: ocrt.TokenType): string | undefined => ('raw' in token ? token.raw : undefined);

describe.skipIf(!ACCOUNT_KEYS_ON_DISK)(
  "a vault driven by the client's own note pool [needs contracts/managed/keys; `npm run compact` builds them]",
  () => {
    let sim: AccountSimulator;
    let vault: Vault<VaultNotes>;
    let vaultAddr: string;
    let vaultState: VaultState;
    let notes: VaultNotes;
    const pending: { spending?: string } = {};
    /** The note a payment offers the vault first, chosen before the call as the client chooses it. */
    let offered: Hex | undefined;

    const vaultBytes = () => fromHex(vaultAddr);

    /**
     * The vault's state wrapped as a ContractState holding the stated public balances, which the runtime fills only from one; `ctx` threads a ChargedState.
     * Nothing applies the stated balances, so the tests assert on the declared effects, which is what the ledger applies.
     */
    const chainSays = (balances: [Uint8Array, bigint][] = []) => {
      const cs = new ocrt.ContractState();
      cs.data = vaultState instanceof ContractState ? vaultState.data : vaultState;
      cs.balance = new Map(
        balances.map(([t, v]): [ocrt.TokenType, bigint] => [{ tag: 'unshielded', raw: toHex(t) }, v])
      );
      return cs;
    };

    const ctxWith = (circuit: string, state: VaultState) =>
      createCircuitContext<VaultNotes>({
        circuitId: circuit,
        contractAddress: vaultAddr,
        coinPublicKeyOrZswapState: BLOCK,
        contractState: state,
        privateState: notes,
        crossContract: sim.crossContract(),
        time: NOW,
        parentBlockHash: BLOCK
      });
    const ctx = (circuit: string) => ctxWith(circuit, vaultState);

    beforeEach(async () => {
      sim = await AccountSimulator.liveAccount([A, B], 2n);
      sim.at(NOW);

      /* The witnesses read `notes` through a getter, so the contract sees the pool as it stands and not a copy taken when the vault was built. */
      const over = witnessesOver(
        () => notes,
        pending,
        () => offered
      );
      const witnesses: Witnesses<VaultNotes> = {
        noteToSpend: (c, token, amount) => [c.privateState, over.noteToSpend(c, token, amount)[1]],
        /* The vault's nonce secret, opened on the paying device, as the client hands it over. */
        nonceSecret: (c) => [c.privateState, TEST_VAULT_SECRET]
      };
      vault = new Vault<VaultNotes>(witnesses);
      vaultAddr = sampleContractAddress();
      notes = { notes: [] };

      const init = await vault.initialState(createConstructorContext(notes, BLOCK), { bytes: fromHex(sim.address) });
      vaultState = init.currentContractState;
      /* A vault takes no money until the account has adopted it and approved its first secret. */
      const circuits: StartCircuits<VaultNotes> = vault.impureCircuits;
      await startTheVault({
        sim,
        vault: vaultBytes(),
        approvers: [A, B],
        now: NOW,
        call: async (circuit, ...a) => {
          const r = await circuits[circuit](ctx(circuit), ...a);
          vaultState = r.context.callContext.currentQueryContext.state;
          carryTheAccount(sim, r.context);
        }
      });
    });

    /** A deposit from `sender`, its coin made against the vault's deposit key and kept in the device's notes. */
    const deposit = async (sender: number, value: bigint, token: Uint8Array = TOKEN_BYTES) => {
      const { coin, args } = aDepositInto(vaultState, { color: token, value }, BigInt(sender));
      const r = await vault.impureCircuits.deposit(ctx('deposit'), ...args);
      vaultState = r.context.callContext.currentQueryContext.state;
      notes = afterDeposit(notes, { nonce: toHex(coin.nonce), token: toHex(token), value, createdIn: aTransaction() });
      notes = withIndexRead(notes, toHex(coin.nonce), noTreeHere);
      return toHex(coin.nonce);
    };

    /** `people` names who each payment is for, so two runs of one payroll pay two people rather than one person twice. */
    const approvedRun = async (
      payroll: PaymentFacts[],
      c: Change,
      runId: string,
      asset: string = TEST_TOKEN,
      people?: string[]
    ) => {
      const identity: RunIdentity = { accountId: 'acct-v74', runId, payKeyEpoch: 0 };
      const run = buildRun(
        identity,
        payroll,
        vaultDetails,
        payFor(payroll, people === undefined ? {} : { people }),
        asset
      );
      await sim.as(carrying(sim, A, c)).proposeRun({
        root: fromHex(run.tree.root),
        payees: run.tree.payees,
        from: FROM,
        until: UNTIL,
        vault: vaultBytes()
      });
      const id = sim.proposalId(
        pureCircuits.runPayload(fromHex(run.tree.root), run.tree.payees, FROM, UNTIL, 0n),
        c.salt,
        vaultBytes()
      );
      await sim.as(carrying(sim, B, c)).approve(id);
      return { run, id };
    };

    /** The run payee `i` of an approved run hands the account, read from the payee's own arguments. */
    const runOf = (run: PayrollRun, id: Uint8Array, c: Change, i: number) => {
      const a = run.payeeArgs(i);
      return vaultRunOf({
        proposal: id,
        vault: vaultBytes(),
        tree: run.tree,
        i: a.originalIndex,
        opensAt: FROM,
        closesAt: UNTIL,
        salt: c.salt,
        nonce: a.nonce
      });
    };

    const pay = async (run: PayrollRun, id: Uint8Array, c: Change, i: number) => {
      const a = run.payeeArgs(i);
      /* As the client chooses: the notes first, the first offered to the witness and the rest in the further place. */
      const [first, ...further] = notesToSpend(notes.notes, a.token, a.amount);
      if (first === undefined) throw new Error('no note was chosen to spend');
      offered = first.nonce;
      const r = await vault.impureCircuits.payout(
        ctx('payout'),
        runOf(run, id, c, i),
        fromHex(recipientOf(a.payee)),
        fromHex(a.token),
        a.amount,
        fromHex(a.blinding),
        notePlaces(
          further.map((n) => ({
            nonce: fromHex(n.nonce),
            color: fromHex(n.token),
            value: n.value,
            mt_index: n.index!
          })),
          1
        )
      );
      vaultState = r.context.callContext.currentQueryContext.state;
      sim.adoptFromCall(r.context);
      /* The pool moves on: `pending.spending` is the note the witness actually handed the contract, read back and not guessed at. */
      /* The change is the coin the circuit produced, read out of the call and not derived; `noTreeHere` stands in for its index. */
      const kept = changeCoinOf(r.context.callContext.currentZswapLocalState, toHex(vaultBytes()));
      notes = afterStep(
        notes,
        { spent: [pending.spending!, ...further.map((n) => n.nonce)], pays: a.amount, kept },
        aTransaction()
      );
      if (kept) notes = withIndexRead(notes, kept.nonce, noTreeHere);
      return r;
    };

    it('THE ONE THAT MATTERS: pays three people from a derived pool, with nothing carried by hand', async () => {
      /* Nothing here carries the change blinding forward by hand: if the derivation and the contract disagreed by one byte,
       * the second payment would be refused as not in the pool. */
      await deposit(0x71, 1_000n);

      const c = change(0n, 74);
      const { run, id } = await approvedRun(
        [
          { payee: payeeFor(ALICE, 'undeployed'), token: toHex(TOKEN_BYTES), amount: 100n },
          { payee: payeeFor(BOB, 'undeployed'), token: toHex(TOKEN_BYTES), amount: 250n },
          { payee: payeeFor(CAROL, 'undeployed'), token: toHex(TOKEN_BYTES), amount: 400n }
        ],
        c,
        'payroll-v74'
      );

      await pay(run, id, c, 0);
      await pay(run, id, c, 1);
      await pay(run, id, c, 2);

      expect(ledgerOf(vaultState).payments).toBe(3n);
      expect(balanceOf(notes, toHex(TOKEN_BYTES))).toBe(250n);
      // One note left, and the chain agrees there is exactly one.
      expect(notes.notes).toHaveLength(1);
      expect([...ledgerOf(vaultState).notes]).toHaveLength(1);
    });

    it('spends the LARGEST note first, as the run planner does, and the pool agrees with the chain', async () => {
      const largest = await deposit(0x81, 1_000n);
      await deposit(0x82, 300n);

      const c = change(0n, 75);
      const { run, id } = await approvedRun(
        [{ payee: payeeFor(ALICE, 'undeployed'), token: toHex(TOKEN_BYTES), amount: 200n }],
        c,
        'payroll-small'
      );
      await pay(run, id, c, 0);

      /* RED WHEN the payment's first note is not the planner's: the smallest covering note would leave [100, 1000]. */
      expect(pending.spending).toBe(largest);
      expect(notes.notes.map((n) => n.value).sort((a, b) => Number(a - b))).toEqual([300n, 800n]);
      expect([...ledgerOf(vaultState).notes]).toHaveLength(2);
    });

    it('THROUGH THE COMPILED CIRCUIT: a payment no single note covers is paid from two, and both leave the pool as they leave the chain', async () => {
      await deposit(0x83, 60n);
      const larger = await deposit(0x84, 70n);

      const c = change(0n, 79);
      const { run, id } = await approvedRun(
        [{ payee: payeeFor(ALICE, 'undeployed'), token: toHex(TOKEN_BYTES), amount: 100n }],
        c,
        'payroll-two-notes'
      );
      await pay(run, id, c, 0);

      expect(ledgerOf(vaultState).payments).toBe(1n);
      /* The larger offered first; the other in the further place; one change coin of 30, and nothing else, on chain and in the pool. */
      expect(pending.spending).toBe(larger);
      expect(notes.notes.map((n) => n.value)).toEqual([30n]);
      expect([...ledgerOf(vaultState).notes]).toHaveLength(1);
    });

    it('a note spent EXACTLY leaves no change, and the pool agrees with the chain', async () => {
      await deposit(0x91, 500n);
      await deposit(0x92, 300n);

      const c = change(0n, 76);
      const { run, id } = await approvedRun(
        [{ payee: payeeFor(ALICE, 'undeployed'), token: toHex(TOKEN_BYTES), amount: 500n }],
        c,
        'payroll-exact'
      );
      await pay(run, id, c, 0);

      expect(balanceOf(notes, toHex(TOKEN_BYTES))).toBe(300n);
      expect(notes.notes).toHaveLength(1);
      expect([...ledgerOf(vaultState).notes]).toHaveLength(1);
    });

    it("THROUGH THE COMPILED CIRCUIT: a note that records no transaction is passed over, the larger one is spent, and the passed-over note is still the vault's", async () => {
      const recorded = await deposit(0xc1, 5_000n);
      await deposit(0xc2, 150n);
      /* The 150 as a note recorded before its transaction was kept. */
      notes = { notes: notes.notes.map(({ createdIn, ...n }) => (n.value === 150n ? n : { ...n, createdIn })) };

      const c = change(0n, 78);
      const { run, id } = await approvedRun(
        [{ payee: payeeFor(ALICE, 'undeployed'), token: toHex(TOKEN_BYTES), amount: 100n }],
        c,
        'payroll-passed-over'
      );
      await pay(run, id, c, 0);

      expect(ledgerOf(vaultState).payments).toBe(1n);
      expect(
        pending.spending,
        'RED WHEN: the witness the circuit calls takes the smallest covering note whether or not a payment can spend it'
      ).toBe(recorded);
      expect(notes.notes.map((n) => n.value).sort((a, b) => Number(a - b))).toEqual([150n, 4_900n]);
      /* Both are on chain: the one passed over is the vault's, and so is the change. */
      expect([...ledgerOf(vaultState).notes]).toHaveLength(2);
      expect(notes.notes.find((n) => n.value === 150n)).not.toHaveProperty('createdIn');
    });

    it('REFUSES A PAYMENT NO TWO NOTES COVER rather than paying part of it', async () => {
      await deposit(0xa1, 40n);
      await deposit(0xa2, 40n);
      await deposit(0xa3, 40n);

      const c = change(0n, 77);
      const { run, id } = await approvedRun(
        [{ payee: payeeFor(ALICE, 'undeployed'), token: toHex(TOKEN_BYTES), amount: 100n }],
        c,
        'payroll-merge'
      );

      await expect(pay(run, id, c, 0)).rejects.toThrow(/no 2 notes a payment can spend cover 100/i);
      expect(ledgerOf(vaultState).payments).toBe(0n);
    });
    /* Kind separation at the client, where the leaf is built. */

    /**
     * The second job, and the one that loses money if wrong: `buildRun` is where a leaf's derivation is chosen, so these drive it against the real circuits.
     * Every payee is built from the same 32 bytes in the two key spaces, so a pass is down to the kind and not to differing values.
     */
    const publicAlice = () => unshieldedPayeeFor(ALICE, 'undeployed');
    const privateAlice = () => payeeFor(ALICE, 'undeployed');

    /** One payee of an approved run, paid through the PUBLIC door. */
    const payPublicly = (run: PayrollRun, id: Uint8Array, c: Change, i: number, state: VaultState) => {
      const a = run.payeeArgs(i);
      return vault.impureCircuits.payoutUnshielded(
        ctxWith('payoutUnshielded', state),
        runOf(run, id, c, i),
        fromHex(recipientOf(a.payee)),
        fromHex(a.token),
        a.amount,
        fromHex(a.blinding)
      );
    };

    it('THE SAME 32 BYTES, TWO KINDS, TWO RUNS - and the two leaves are not the same leaf', async () => {
      /* One run pays one form, so the same person paid privately and publicly is two runs side by side. */
      const priv = await approvedRun(
        [{ payee: privateAlice(), token: toHex(TOKEN_BYTES), amount: 100n }],
        change(0n, 90),
        'payroll-both-kinds:shielded'
      );
      const pub = await approvedRun(
        [{ payee: publicAlice(), token: toHex(NIGHT), amount: 100n }],
        change(0n, 97),
        'payroll-both-kinds:unshielded',
        NIGHT_TOKEN
      );
      const [run, other] = [priv.run, pub.run];

      /* The bytes reaching the two circuits are identical: if `buildRun` used one derivation for every payee the details would be too,
       * and an approval for either would satisfy the other. */
      expect(recipientOf(run.facts[0].payee)).toBe(recipientOf(other.facts[0].payee));
      expect(run.payments[0].details).not.toBe(other.payments[0].details);
      /* RED WHEN the two derivations agree on the same person, token, amount and blinding, so a kind is not part of the leaf. */
      const blinding = fromHex(run.secrets[0].blinding);
      expect(toHex(vaultCircuits.payoutDetails(ALICE, TOKEN_BYTES, 100n, blinding))).not.toBe(
        toHex(vaultCircuits.unshieldedPayoutDetails(ALICE, TOKEN_BYTES, 100n, blinding))
      );

      /* Each is the vault's own circuit's answer, not this file's: one definition, which `one-definition.test.ts` polices. */
      expect(run.payments[0].details).toBe(
        toHex(vaultCircuits.payoutDetails(ALICE, TOKEN_BYTES, 100n, fromHex(run.secrets[0].blinding)))
      );
      expect(other.payments[0].details).toBe(
        toHex(vaultCircuits.unshieldedPayoutDetails(ALICE, NIGHT, 100n, fromHex(other.secrets[0].blinding)))
      );
    });

    it('A PAYROLL WITH BOTH KINDS OF PAYEE IS TWO APPROVED RUNS, AND BOTH PEOPLE ARE PAID', async () => {
      /* Both in one token: a run's root commits to one token in one form, so a payroll with a private and a public payee
       * is two runs side by side, each approved on its own. */
      await deposit(0xb1, 1_000n);
      /* And public money arrives with no note, no nonce and nothing in the pool. */
      const funded = await vault.impureCircuits.depositUnshielded(
        ctxWith('depositUnshielded', chainSays()),
        TOKEN_BYTES,
        500n
      );
      vaultState = funded.context.callContext.currentQueryContext.state;

      const payroll = [
        { payee: privateAlice(), token: toHex(TOKEN_BYTES), amount: 100n },
        { payee: publicAlice(), token: toHex(TOKEN_BYTES), amount: 250n }
      ];
      /* RED WHEN one run is built over both kinds of payee, so one approval covers two kinds of money. */
      await expect(approvedRun(payroll, change(0n, 96), 'payroll-mixed')).rejects.toThrow(
        /^This run has both private and public payments/
      );

      const cPrivate = change(0n, 91);
      const cPublic = change(0n, 98);
      const priv = await approvedRun([payroll[0]!], cPrivate, 'payroll-mixed:shielded', TEST_TOKEN, ['person-0']);
      const pub = await approvedRun([payroll[1]!], cPublic, 'payroll-mixed:unshielded', TEST_TOKEN, ['person-1']);

      /* The private run's payee goes through the private door and moves the pool. */
      await pay(priv.run, priv.id, cPrivate, 0);
      expect(balanceOf(notes, toHex(TOKEN_BYTES))).toBe(900n);

      /* The public run's payee goes through the public one and moves nothing local. */
      const before = notes.notes.length;
      const paid = await payPublicly(pub.run, pub.id, cPublic, 0, chainSays([[TOKEN_BYTES, 500n]]));
      vaultState = paid.context.callContext.currentQueryContext.state;
      sim.adoptFromCall(paid.context);
      expect(notes.notes).toHaveLength(before);

      /* Asserted on the declared effect, which is what the ledger applies, and not on the balance this test stated. */
      const effects = paid.context.callContext.currentQueryContext.effects;
      const outs = [...effects.unshieldedOutputs];
      expect(outs).toHaveLength(1);
      expect(rawOf(outs[0]![0])).toBe(toHex(TOKEN_BYTES));
      expect(outs[0]![1]).toBe(250n);
      /* And to the PERSON, in the right half of the reversed Either. */
      const spends = [...effects.claimedUnshieldedSpends];
      const ofPay = spends.filter(([[token]]) => rawOf(token) === toHex(TOKEN_BYTES));
      /* RED WHEN the public payment is claimed to anyone but the person, or more than once. */
      expect(ofPay.map(([[, to], v]) => [to.tag, to.address, v])).toEqual([['user', publicAlice().userAddress, 250n]]);

      /* The account recorded BOTH leaves, one from each run, and it never learned there was a difference. */
      const acct = accountLedger(paid.context.queryContexts[sim.address]!.state);
      expect(acct.movements.member(pureCircuits.paidMovementOf(fromHex(priv.run.tree.leaves[0])))).toBe(true);
      expect(acct.movements.member(pureCircuits.paidMovementOf(fromHex(pub.run.tree.leaves[0])))).toBe(true);
    });

    /* A leaf approved for one token is not paid by moving another: the vault hands the account the token it moves,
     * and the leaf and the run's root commit to the approved token, so the contracts refuse. */
    it('A LEAF APPROVED FOR ONE TOKEN IS REFUSED WHEN A COIN OF ANOTHER IS WHAT MOVES, privately and publicly', async () => {
      const OTHER = tokenBytes(OTHER_TEST_TOKEN);
      /* The vault holds only the other token: a note of it, and a public balance of it. */
      const other = await deposit(0xd1, 1_000n, OTHER);
      vaultState = (
        await vault.impureCircuits.depositUnshielded(ctxWith('depositUnshielded', chainSays()), OTHER, 5_000n)
      ).context.callContext.currentQueryContext.state;

      const c = change(0n, 120);
      const priv = await approvedRun(
        [{ payee: privateAlice(), token: toHex(TOKEN_BYTES), amount: 250n }],
        c,
        'payroll-token:shielded',
        TEST_TOKEN,
        ['person-0']
      );
      const a = priv.run.payeeArgs(0);
      /* RED WHEN the vault pays out a coin whose colour is not the token the approved leaf and root commit to. */
      offered = other;
      await expect(
        vault.impureCircuits.payout(
          ctx('payout'),
          runOf(priv.run, priv.id, c, 0),
          fromHex(recipientOf(a.payee)),
          OTHER,
          a.amount,
          fromHex(a.blinding),
          noFurtherNote()
        )
      ).rejects.toThrow(NOT_IN_THE_APPROVED_RUN);

      const cp = change(0n, 121);
      const pub = await approvedRun(
        [{ payee: publicAlice(), token: toHex(TOKEN_BYTES), amount: 250n }],
        cp,
        'payroll-token:unshielded',
        TEST_TOKEN,
        ['person-1']
      );
      const p = pub.run.payeeArgs(0);
      /* RED WHEN the vault sends a public token other than the one the approved leaf and root commit to. */
      await expect(
        vault.impureCircuits.payoutUnshielded(
          ctxWith('payoutUnshielded', chainSays([[OTHER, 5_000n]])),
          runOf(pub.run, pub.id, cp, 0),
          fromHex(recipientOf(p.payee)),
          OTHER,
          p.amount,
          fromHex(p.blinding)
        )
      ).rejects.toThrow(NOT_IN_THE_APPROVED_RUN);

      /* Nothing was paid, and neither person is recorded as paid. */
      expect(ledgerOf(vaultState).payments).toBe(0n);
      expect(sim.ledger.movements.member(pureCircuits.paidMovementOf(fromHex(priv.run.tree.leaves[0])))).toBe(false);
      expect(sim.ledger.movements.member(pureCircuits.paidMovementOf(fromHex(pub.run.tree.leaves[0])))).toBe(false);

      /* The control: once the vault holds the approved token, the same two payments are made, so the refusals were the token's. */
      await deposit(0xd2, 1_000n);
      await pay(priv.run, priv.id, c, 0);
      vaultState = (
        await vault.impureCircuits.depositUnshielded(
          ctxWith('depositUnshielded', chainSays([[OTHER, 5_000n]])),
          TOKEN_BYTES,
          500n
        )
      ).context.callContext.currentQueryContext.state;
      const paid = await payPublicly(
        pub.run,
        pub.id,
        cp,
        0,
        chainSays([
          [OTHER, 5_000n],
          [TOKEN_BYTES, 500n]
        ])
      );
      sim.adoptFromCall(paid.context);
      expect(sim.ledger.movements.member(pureCircuits.paidMovementOf(fromHex(priv.run.tree.leaves[0])))).toBe(true);
      expect(sim.ledger.movements.member(pureCircuits.paidMovementOf(fromHex(pub.run.tree.leaves[0])))).toBe(true);
    });

    it('THE ONE THAT LOSES THE MONEY: a payee the client approved PRIVATELY cannot be paid publicly', async () => {
      await deposit(0xb2, 1_000n);
      vaultState = (
        await vault.impureCircuits.depositUnshielded(ctxWith('depositUnshielded', chainSays()), NIGHT, 5_000n)
      ).context.callContext.currentQueryContext.state;

      const c = change(0n, 92);
      /* One payee, shielded — so `buildRun` derives the leaf with `payoutDetails`. */
      const { run, id } = await approvedRun(
        [{ payee: privateAlice(), token: toHex(NIGHT), amount: 250n }],
        c,
        'payroll-private-only',
        NIGHT_TOKEN
      );

      /* The balance is generous (5,000 against 250), so it cannot be why this is refused; without the domain separator the money leaves to a coin-key address. */
      /* RED WHEN a leaf approved for private money settles in public money, or this is refused for another reason. */
      await expect(payPublicly(run, id, c, 0, chainSays([[NIGHT, 5_000n]]))).rejects.toThrow(NOT_IN_THE_APPROVED_RUN);
      expect(ledgerOf(vaultState).payments).toBe(0n);
    });

    it('AND THE REVERSE: a payee the client approved PUBLICLY is not a private one either', async () => {
      /* A note the vault genuinely holds, so the refusal cannot come from the pool. */
      await deposit(0xb3, 1_000n);

      const c = change(0n, 93);
      const { run, id } = await approvedRun(
        [{ payee: publicAlice(), token: toHex(TOKEN_BYTES), amount: 250n }],
        c,
        'payroll-public-only'
      );

      /* RED WHEN a leaf approved for public money settles in private money, or this is refused for another reason. */
      await expect(pay(run, id, c, 0)).rejects.toThrow(NOT_IN_THE_APPROVED_RUN);
      expect(ledgerOf(vaultState).payments).toBe(0n);
    });

    /**
     * A retry keeps each payee's kind: `buildRetryRun` reuses the original secrets and payments, so a rebuilt leaf of the wrong kind
     * would leave half a mixed run unpayable or paid through the wrong door.
     */
    it('a RETRY of a run keeps each payee on their own side', async () => {
      /* One run pays one form, so a retry of the public run pays publicly and of the private run privately. */
      const pub = await approvedRun(
        [
          { payee: publicAlice(), token: toHex(TOKEN_BYTES), amount: 100n },
          { payee: unshieldedPayeeFor(BOB, 'undeployed'), token: toHex(TOKEN_BYTES), amount: 250n }
        ],
        change(0n, 94),
        'payroll-retry:unshielded'
      );
      const priv = await approvedRun(
        [
          { payee: privateAlice(), token: toHex(TOKEN_BYTES), amount: 100n },
          { payee: payeeFor(BOB, 'undeployed'), token: toHex(TOKEN_BYTES), amount: 250n }
        ],
        change(0n, 99),
        'payroll-retry:shielded'
      );

      for (const [run, kind] of [
        [pub.run, 'unshielded'],
        [priv.run, 'shielded']
      ] as const) {
        const retry = buildRetryRun(run, [1, 0]);
        expect(retry.facts.map((f) => f.payee.kind)).toEqual([kind, kind]);
        /* Byte for byte the originals, in the new order, which is why paid-once
         * still holds. */
        expect(retry.payments[0].details).toBe(run.payments[1].details);
        expect(retry.payments[1].details).toBe(run.payments[0].details);
      }
    });
  }
);
