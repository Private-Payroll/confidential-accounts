// A vault whose every record of ours is gone: its pool and both journals thrown away, its notes rebuilt from the chain
// and the vault's secret alone, and every rebuilt note spent.
import {
  type ChargedState,
  type CircuitResults,
  ContractState,
  createCircuitContext,
  createConstructorContext,
  sampleContractAddress
} from '@midnight-ntwrk/compact-runtime';
import { fromHex, type Hex, newWrappingKeypair, randomBytes, toHex } from 'vaults-core/core/crypto.js';
import { newNonceSecret } from 'vaults-core/midnight/company-nonce-secret.js';
import { depositCoinFor, depositReferenceOf, depositsOpened } from 'vaults-core/midnight/deposits-on-the-chain.js';
import {
  creatingTransactionsAmong,
  type NoteEvents,
  type ServedEvent,
  vaultNoteCommitment,
  type VaultTransactions
} from 'vaults-core/midnight/note-index.js';
import { type PayoutLeafInput } from 'vaults-core/midnight/payout-tree.js';
import {
  type CompanyRecords,
  compiledOutputCommitment,
  walkCompanyRecords
} from 'vaults-core/midnight/rebuild-from-records.js';
import { changeCoinOf, type VaultCoin } from 'vaults-core/midnight/vault-coins.js';
import {
  attemptsFromJournalVersions,
  DepositJournalInStore,
  PaymentJournalInStore
} from 'vaults-core/midnight/vault-journal.js';
import { changeNoteOf } from 'vaults-core/midnight/vault-made-coins.js';
import { type Note, smallestNoteCovering } from 'vaults-core/midnight/vault-notes.js';
import { vaultOutputHistoryFrom } from 'vaults-core/midnight/vault-output-history.js';
import { MemorySealedPoolStore, type PoolSigner, SealedNotePool } from 'vaults-core/midnight/vault-pool.js';
import { reconcileVaultPool } from 'vaults-core/midnight/vault-pool-reconciled.js';
import { commitmentForNote, describeRecovery } from 'vaults-core/midnight/vault-recovery.js';
import { noFurtherNote } from 'vaults-core/midnight/vault-step-notes.js';
import { beforeEach, describe, expect, it } from 'vitest';

import { pureCircuits } from '../managed/contract/index.js';
import {
  Contract as Vault,
  ledger as vaultLedger,
  pureCircuits as vaultCircuits,
  type Witnesses as VaultWitnesses
} from '../managed-vault/contract/index.js';
import { provingKeysHere } from './keys-on-disk.js';
import { AccountSimulator, type Change, change, payoutTreeOf, privateStateFor, vaultRunOf } from './simulator.js';
import { carryTheAccount, type StartCircuits, startTheVault, TEST_VAULT_SECRET } from './start-a-vault.js';

/* A vault's call into its account binds to the account's verifier keys, read from this build's own keys folder. */
const ACCOUNT_KEYS_ON_DISK = provingKeysHere(['account']);

const VAULT_NOW = 1_800_000_000;
const WIN_FROM = BigInt(VAULT_NOW - 3_600);
const WIN_UNTIL = BigInt(VAULT_NOW + 3_600);
const BLOCK = '0'.repeat(64);
const bytes = (n: number) => new Uint8Array(32).fill(n);
const A = privateStateFor(1);
const B = privateStateFor(2);
const TOKEN_BYTES = bytes(0x9b);
const BOB = bytes(0x0b);
const CAROL = bytes(0x0c);
const DAVE = bytes(0x0d);
const NO_INDEX_YET = 0n;

interface VaultPrivate {
  notes: Note[];
}

const vaultWitnesses: VaultWitnesses<VaultPrivate> = {
  noteToSpend: (ctx: { privateState: VaultPrivate }, token: Uint8Array, amount: bigint) => {
    const n = smallestNoteCovering(ctx.privateState.notes, toHex(token), amount);
    if (n === undefined) throw new Error(`the device's pool has no note covering ${amount}`);
    return [
      ctx.privateState,
      { nonce: fromHex(n.nonce), color: fromHex(n.token), value: n.value, mt_index: n.index ?? NO_INDEX_YET }
    ];
  },
  /* This vault is started under the test secret and never given another. */
  nonceSecret: (ctx: { privateState: VaultPrivate }) => [ctx.privateState, TEST_VAULT_SECRET]
};

describe.skipIf(!ACCOUNT_KEYS_ON_DISK)(
  'a vault whose every record of ours is gone [needs contracts/managed/keys; `npm run compact` builds them]',
  () => {
    let sim: AccountSimulator;
    let vault: Vault<VaultPrivate>;
    let vaultAddr: Hex;
    let vaultState: ContractState | ChargedState;
    let priv: VaultPrivate;
    let chainLog: { hash: Hex; made: VaultCoin | undefined; index: bigint }[];
    let outputCommitmentOf: Awaited<ReturnType<typeof compiledOutputCommitment>>;

    const ctx = (circuit: string) =>
      createCircuitContext<VaultPrivate>({
        circuitId: circuit,
        contractAddress: vaultAddr,
        coinPublicKeyOrZswapState: BLOCK,
        contractState: vaultState,
        privateState: priv,
        crossContract: sim.crossContract(),
        time: VAULT_NOW,
        parentBlockHash: BLOCK
      });
    const charged = (): ChargedState => (vaultState instanceof ContractState ? vaultState.data : vaultState);
    const carried = (r: CircuitResults<VaultPrivate, unknown>): void => {
      vaultState = r.context.callContext.currentQueryContext.state;
      carryTheAccount(sim, r.context);
    };
    const chainNotes = (): Hex[] => [...vaultLedger(charged()).notes].map((c: Uint8Array) => toHex(c));
    const held = (coin: VaultCoin) => commitmentForNote(vaultCircuits, vaultAddr, coin);
    /* The vault's secret as the company holds it, and the vault's split journal, as the chain holds them now. */
    const nonceSecrets = () => ({
      secrets: [toHex(TEST_VAULT_SECRET)],
      commitment: toHex(vaultLedger(charged()).nonceCommitment)
    });
    const splitJournal = () =>
      new Map<string, string>(
        [...vaultLedger(charged()).splitJournal].map(([k, v]: [Uint8Array, Uint8Array]) => [toHex(k), toHex(v)])
      );

    const logCall = (r: { context: { callContext: { currentZswapLocalState: unknown } } }) => {
      const hash = (chainLog.length + 1).toString(16).padStart(64, '0') as Hex;
      chainLog.push({
        hash,
        made: changeCoinOf(r.context.callContext.currentZswapLocalState, vaultAddr),
        index: BigInt(100 + chainLog.length)
      });
    };
    /* The chain's outputs are committed by the compiled contract's own runtime, and the walk looks them up with
     * `vaultNoteCommitment`: were the two to disagree, the walk would name nothing and this test would say so. */
    const theChain = (): { transactions: VaultTransactions; events: NoteEvents } => ({
      transactions: { of: async () => [...chainLog].reverse().map((t) => t.hash) },
      events: {
        eventsOf: async (tx) => {
          const t = chainLog.find((x) => 'hash' in tx && x.hash === tx.hash);
          if (!t) throw new Error(`the test chain holds no transaction ${JSON.stringify(tx)}`);
          const events: ServedEvent[] = [{ transactionHash: t.hash, details: { tag: 'zswapInput' } }];
          if (t.made) {
            events.push({
              transactionHash: t.hash,
              details: {
                tag: 'zswapOutput',
                commitment: outputCommitmentOf(t.made, vaultAddr),
                contract: vaultAddr,
                mtIndex: t.index
              }
            });
          }
          return events;
        }
      }
    });

    const approvedRun = async (payment: { to: Uint8Array; amount: bigint; nonce: number }, c: Change) => {
      const leaves: PayoutLeafInput[] = [
        {
          details: toHex(vaultCircuits.payoutDetails(payment.to, TOKEN_BYTES, payment.amount, bytes(0x40))),
          nonce: toHex(bytes(payment.nonce))
        }
      ];
      const tree = payoutTreeOf(leaves, [payment.amount], TOKEN_BYTES);
      const payload = pureCircuits.runPayload(fromHex(tree.root), tree.payees, WIN_FROM, WIN_UNTIL, 0n);
      const vaultBytes = fromHex(vaultAddr);
      await sim.as(sim.applying(A, c)).proposeRun({
        root: fromHex(tree.root),
        payees: tree.payees,
        from: WIN_FROM,
        until: WIN_UNTIL,
        vault: vaultBytes
      });
      const id = sim.proposalId(payload, c.salt, vaultBytes);
      await sim.as(sim.applying(B, c)).approve(id);
      return { tree, id };
    };

    const pay = async (to: Uint8Array, amount: bigint, seed: number) => {
      const c = change(0n, seed);
      const run = await approvedRun({ to, amount, nonce: seed }, c);
      const r = await vault.impureCircuits.payout(
        ctx('payout'),
        vaultRunOf({
          proposal: run.id,
          vault: fromHex(vaultAddr),
          tree: run.tree,
          i: 0,
          opensAt: WIN_FROM,
          closesAt: WIN_UNTIL,
          salt: c.salt,
          nonce: bytes(seed)
        }),
        to,
        TOKEN_BYTES,
        amount,
        bytes(0x40),
        noFurtherNote()
      );
      vaultState = r.context.callContext.currentQueryContext.state;
      logCall(r);
      return r;
    };

    beforeEach(async () => {
      sim = await AccountSimulator.liveAccount([A, B], 2n);
      sim.at(VAULT_NOW);
      vault = new Vault<VaultPrivate>(vaultWitnesses);
      outputCommitmentOf = await compiledOutputCommitment();
      vaultAddr = sampleContractAddress() as Hex;
      const init = await vault.initialState(createConstructorContext<VaultPrivate>({ notes: [] }, BLOCK), {
        bytes: fromHex(String(sim.address))
      });
      vaultState = init.currentContractState;
      priv = { notes: [] };
      chainLog = [];
      /* A vault takes no money until the account has adopted it and approved its first secret. */
      await startTheVault({
        sim,
        vault: fromHex(vaultAddr),
        approvers: [A, B],
        now: VAULT_NOW,
        call: async (circuit, ...a) => {
          const circuits: StartCircuits<VaultPrivate> = vault.impureCircuits;
          carried(await circuits[circuit](ctx(circuit), ...a));
        }
      });
    });

    /** A company that deposits and pays through the product's own records, kept as the product keeps them. */
    const aCompanyAtWork = async () => {
      const me = newWrappingKeypair();
      const signers = async (): Promise<readonly PoolSigner[]> => [{ id: 'owner', wrappingPublicKey: me.publicKey }];
      const opener = { id: 'owner', wrappingSecret: me.secret };
      const pool = new SealedNotePool(
        new MemorySealedPoolStore(),
        { signerId: 'owner', wrappingSecret: me.secret },
        signers
      );
      const depositJournal = new DepositJournalInStore(new MemorySealedPoolStore(), vaultAddr, opener, signers);
      const paymentJournal = new PaymentJournalInStore(new MemorySealedPoolStore(), vaultAddr, opener, signers);
      await pool.create(vaultAddr, { notes: [] });

      const record = async (next: (notes: Note[]) => Note[]) => {
        const now = await pool.load(vaultAddr);
        await pool.save(vaultAddr, { notes: next(now.notes) }, now.readAt);
        priv = { notes: (await pool.load(vaultAddr)).notes };
      };

      /* A deposit as the product makes one: its coin from the vault's deposit key, journalled, called, recorded. */
      const deposit = async (value: bigint, opts: { abandon?: boolean } = {}): Promise<VaultCoin> => {
        const money = { token: toHex(TOKEN_BYTES), value };
        const { coin, sender } = depositCoinFor(vaultLedger(charged()), vaultCircuits, money);
        await depositJournal.file(vaultAddr, coin, new Date().toISOString());
        if (opts.abandon) return coin;
        const r = await vault.impureCircuits.deposit(
          ctx('deposit'),
          { nonce: fromHex(coin.nonce), color: fromHex(coin.token), value: coin.value },
          sender,
          depositReferenceOf()
        );
        vaultState = r.context.callContext.currentQueryContext.state;
        logCall(r);
        await record((notes) => [...notes, { ...coin, index: NO_INDEX_YET }]);
        return coin;
      };

      /* A payment as the product makes one: the attempt journalled, the call, the change recorded. */
      const payFromThePool = async (to: Uint8Array, amount: bigint, seed: number) => {
        const spent = smallestNoteCovering(priv.notes, toHex(TOKEN_BYTES), amount)!;
        await paymentJournal.record(vaultAddr, {
          spent: { nonce: spent.nonce, token: spent.token, value: spent.value },
          amount,
          attemptedAt: new Date().toISOString()
        });
        const r = await pay(to, amount, seed);
        const kept = changeCoinOf(r.context.callContext.currentZswapLocalState, vaultAddr);
        await record((notes) => [
          ...notes.filter((n) => n.nonce !== spent.nonce),
          ...(kept ? [{ ...kept, index: NO_INDEX_YET }] : [])
        ]);
        return { spent, kept };
      };

      return { opener, deposit, payFromThePool };
    };

    /* The vault's notes from the chain alone: its deposit records opened with its secret, then the books' payments. */
    const rebuiltFromTheChain = async (
      records: CompanyRecords,
      versions: readonly { version: number; notes: readonly VaultCoin[] }[] = []
    ) => {
      const { opened } = depositsOpened(vaultLedger(charged()), vaultCircuits, {
        vault: vaultAddr,
        secrets: nonceSecrets().secrets
      });
      const walk = await walkCompanyRecords({
        vault: vaultAddr,
        deposits: opened.map((d) => d.coin),
        records,
        everCreated: await vaultOutputHistoryFrom(theChain()).everCreated(vaultAddr),
        commitmentOf: vaultNoteCommitment,
        nonceSecrets: nonceSecrets(),
        splitJournal: splitJournal()
      });
      const rebuilt = reconcileVaultPool({
        vault: vaultAddr,
        chain: chainNotes(),
        versions,
        named: walk.coins,
        circuits: vaultCircuits
      });
      priv = { notes: rebuilt.held.map((n) => ({ ...n, index: NO_INDEX_YET })) };
      return { walk, rebuilt };
    };

    /* Pays `amount` to Dave from the smallest rebuilt note covering it, and drops that note from the device's notes. */
    const spendRebuilt = async (amount: bigint, seed: number) => {
      const spent = smallestNoteCovering(priv.notes, toHex(TOKEN_BYTES), amount)!;
      const paymentsBefore = vaultLedger(charged()).payments;
      const r = await pay(DAVE, amount, seed);
      expect(vaultLedger(charged()).payments, 'RED WHEN: a rebuilt note does not spend').toBe(paymentsBefore + 1n);
      expect(chainNotes(), 'RED WHEN: a rebuilt note is still in the vault after it was spent').not.toContain(
        held(spent)
      );
      priv = { notes: priv.notes.filter((n) => n.nonce !== spent.nonce) };
      return { spent, left: changeCoinOf(r.context.callContext.currentZswapLocalState, vaultAddr) };
    };

    it('THE POOL AND BOTH JOURNALS DELETED, EVERY DEPOSIT THE VAULT STILL HOLDS REBUILT FROM THE CHAIN AND ITS SECRET, AND SPENT', async () => {
      const work = await aCompanyAtWork();
      const first = await work.deposit(1_000n);
      const second = await work.deposit(400n);
      await work.deposit(5_000n, { abandon: true }); // filed, never called
      const third = await work.deposit(1_000n);
      expect(third.nonce, 'RED WHEN: two deposits of one amount share a nonce').not.toBe(first.nonce);

      const toBob = await work.payFromThePool(BOB, 250n, 0xb1); // 400 -> change 150
      expect(toBob.spent.nonce).toBe(second.nonce);
      const toCarol = await work.payFromThePool(CAROL, 100n, 0xc1); // 150 -> change 50: a change of a change
      expect(toCarol.spent.nonce, 'the setup meant to spend the 150 here').toBe(toBob.kept!.nonce);
      expect(priv.notes.map((n) => n.value).sort((a, b) => Number(a - b))).toEqual([50n, 1_000n, 1_000n]);
      const records: CompanyRecords = { paid: [250n, 100n].map((amount) => ({ token: toHex(TOKEN_BYTES), amount })) };

      /* ---------------- THE POOL AND BOTH JOURNALS DELETED ---------------- */
      const gone = { pool: new MemorySealedPoolStore(), deposits: new MemorySealedPoolStore() };
      const payments = new MemorySealedPoolStore();
      for (const s of [gone.pool, gone.deposits, payments]) expect(await s.versions(vaultAddr)).toEqual([]);
      priv = { notes: [] };
      const journals = attemptsFromJournalVersions({
        payments: await payments.versions(vaultAddr),
        opener: work.opener
      });
      expect(journals.payments.length, 'nothing of ours is left to read').toBe(0);
      expect(
        () => reconcileVaultPool({ vault: vaultAddr, chain: chainNotes(), versions: [], circuits: vaultCircuits }),
        'RED WHEN: a rebuild with nothing to propose answers as though the vault were empty'
      ).toThrow(/no filed versions/);

      /* ---------------- REBUILT FROM THE CHAIN, THE VAULT'S SECRET AND THE BOOKS ---------------- */
      const { walk, rebuilt } = await rebuiltFromTheChain(records);
      expect(
        walk.found,
        'RED WHEN: a deposit the vault holds is not named from its record on the chain, or a change is guessed'
      ).toEqual({ deposits: 2, changes: 0, pieces: 0 });
      expect(
        rebuilt.held.map((n) => n.nonce).sort(),
        `RED WHEN: a deposit the vault holds is not rebuilt under its own nonce: ${describeRecovery(rebuilt)}`
      ).toEqual([first.nonce, third.nonce].sort());
      expect(
        rebuilt.unexplained,
        'RED WHEN: the change a payment left from a spent deposit is dropped or counted as found, not listed as unopened'
      ).toEqual([held(toCarol.kept!)]);
      const created = await creatingTransactionsAmong(vaultAddr, rebuilt.held, theChain());
      expect(
        created.found.every((f) => 'createdIn' in f),
        'RED WHEN: a rebuilt note cannot be given its creating transaction'
      ).toBe(true);

      /* ---------------- AND EVERY REBUILT NOTE COMES BACK SPENT ---------------- */
      const partly = await spendRebuilt(700n, 0xd1);
      /* RED WHEN the change a payment made is worked out with anything but the vault's secret and the spent note */
      expect(partly.left?.nonce).toBe(
        changeNoteOf(partly.spent, 700n, {
          circuits: vaultCircuits,
          vault: vaultAddr,
          secret: toHex(TEST_VAULT_SECRET)
        })?.nonce
      );
      expect((await spendRebuilt(1_000n, 0xd2)).left, 'the setup meant an exact spend here').toBeUndefined();
      expect(chainNotes().sort(), 'RED WHEN: a rebuilt deposit is left unspent in the vault').toEqual(
        [held(toCarol.kept!), held(partly.left!)].sort()
      );
    });

    it('A DEPOSIT WHOSE POOL VERSION WAS IN A BATCH A RECOVERY GAVE UP IS NEVER LOST: UNEXPLAINED BY THE VERSIONS BELIEVED, REBUILT FROM ITS RECORD ON THE CHAIN, AND SPENT', async () => {
      const work = await aCompanyAtWork();
      const hexOf = (b: Uint8Array | undefined) => toHex(b ?? new Uint8Array(0));
      /* Each batch's pool version keyed by the head that anchored it, believed only on the chain of heads back from the
       * head the account holds now, as a device reads the record tree. */
      interface Batch {
        readonly from: string;
        readonly pool?: { version: number; notes: VaultCoin[] };
      }
      const batches = new Map<string, Batch>();
      const anchoredBy = (head: Uint8Array | undefined, from: Uint8Array, pool?: Batch['pool']) => {
        batches.set(hexOf(head), { from: hexOf(from), ...(pool === undefined ? {} : { pool }) });
      };
      const versionsAsTheAnchorStands = () => {
        const believed: Batch[] = [];
        for (let h = hexOf(sim.anchorHead()); batches.has(h); h = batches.get(h)!.from)
          believed.unshift(batches.get(h)!);
        return believed.flatMap((b) => (b.pool === undefined ? [] : [b.pool]));
      };
      /* Batch 0 anchors the pool as it was created, holding nothing. */
      await sim.as(A).anchor(new Uint8Array(32), bytes(0xb0));
      const head0 = sim.anchorHead()!;
      anchoredBy(head0, new Uint8Array(32), { version: 1, notes: [] });
      /* Batch 1 anchors the pool's version holding the deposit: a batch no device can check, so the quorum gives it up. */
      const deposited = await work.deposit(1_000n);
      await sim.as(B).anchor(head0, bytes(0xb1));
      const head1 = sim.anchorHead()!;
      anchoredBy(head1, head0, { version: 2, notes: [deposited] });
      const { id, c, latest } = await sim.approvedRecovery(head0, bytes(0xbf), [A, B]);
      await sim.as(sim.applying(A, c)).recoverAnchor(head1, bytes(0xbf), head0, latest, id);
      anchoredBy(sim.anchorHead(), head0);
      /* RED WHEN: the recovery did not move the anchor on past the batch it gave up. */
      expect(hexOf(sim.anchorHead())).not.toBe(hexOf(head1));
      expect(sim.isOpen(id)).toBe(false);

      priv = { notes: [] };
      const versions = versionsAsTheAnchorStands();
      /* RED WHEN: the given-up batch is still read as the company's - the recovery gave up nothing. */
      expect(versions).toEqual([{ version: 1, notes: [] }]);
      const short = reconcileVaultPool({ vault: vaultAddr, chain: chainNotes(), versions, circuits: vaultCircuits });
      /* RED WHEN: the coin the given-up version named is counted from that version - it is believed no longer. */
      expect(short.held).toEqual([]);
      expect(short.unexplained).toEqual([held(deposited)]);

      const { rebuilt } = await rebuiltFromTheChain({ paid: [] }, versions);
      /* RED WHEN: the deposit the given-up batch held is not rebuilt from its record on the chain under its own nonce. */
      expect(rebuilt.unexplained).toEqual([]);
      expect(rebuilt.held.map((n) => [n.nonce, n.value])).toEqual([[deposited.nonce, 1_000n]]);
      /* RED WHEN: a coin a recovery's given-up batch held cannot be spent. */
      expect((await spendRebuilt(600n, 0xd2)).left?.value).toBe(400n);
    });

    it("ANOTHER PERSON'S SECRET OPENS NO DEPOSIT, AND THE REBUILD SAYS SO RATHER THAN GUESSING", async () => {
      const deposited = await (await aCompanyAtWork()).deposit(1_234n);
      const stranger = depositsOpened(vaultLedger(charged()), vaultCircuits, {
        vault: vaultAddr,
        secrets: [newNonceSecret()]
      });
      expect(
        stranger.opened,
        "RED WHEN: a deposit opens without the vault's secret, so a guessed amount can be confirmed against the chain"
      ).toEqual([]);
      expect(stranger.unopened, 'RED WHEN: a deposit record no secret opens is dropped instead of listed').toEqual([
        held(deposited)
      ]);
      const said = reconcileVaultPool({
        vault: vaultAddr,
        chain: chainNotes(),
        versions: [],
        named: [{ nonce: toHex(bytes(1)), token: toHex(TOKEN_BYTES), value: 1n }],
        circuits: vaultCircuits
      });
      expect(said.unexplained, 'RED WHEN: a note nothing names is dropped silently instead of reported').toEqual([
        held(deposited)
      ]);
      expect(said.held).toEqual([]);
    });

    it('THE VAULT REFUSES A COIN WHOSE NONCE IS NOT MADE FROM ITS DEPOSIT KEY, SO IT TAKES NO NOTE ITS SIGNERS CANNOT NAME AGAIN', async () => {
      const { sender } = depositCoinFor(vaultLedger(charged()), vaultCircuits, {
        token: toHex(TOKEN_BYTES),
        value: 900n
      });
      const before = chainNotes();
      await expect(
        vault.impureCircuits.deposit(
          ctx('deposit'),
          { nonce: randomBytes(32), color: TOKEN_BYTES, value: 900n },
          sender,
          depositReferenceOf()
        ),
        'RED WHEN: the vault takes a coin whose nonce its signers cannot make again from the chain'
      ).rejects.toThrow(/not one this vault's signers can make again/);
      expect(chainNotes(), 'nothing was taken').toEqual(before);
    });
  }
);
