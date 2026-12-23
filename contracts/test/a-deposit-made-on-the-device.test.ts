// A deposit filed on a signer's device through the server's records route, then the vault's notes rebuilt from the
// chain by a signer who deposited nothing and joined last, and every rebuilt note spent.
import {
  type ChargedState,
  type CircuitResults,
  ContractState,
  createCircuitContext,
  createConstructorContext,
  sampleContractAddress
} from '@midnight-ntwrk/compact-runtime';
import express from 'express';
import { identityFromWords, newWords } from 'midnight-identity';
import { drawCompanyLabel, readAccountAddress } from 'midnight-identity/profile/company-label';
import { parseAsk } from 'midnight-identity/profile/request';
import { unlockKeyFor } from 'midnight-identity/profile/unlock';
import { fromHex, type Hex, newSigningKeypair, newWrappingKeypair, toHex } from 'vaults-core/core/crypto.js';
import { UNLOCK_PURPOSE, UNLOCK_WINDOW_MS, unlockAsk } from 'vaults-core/core/wallet-unlock.js';
import {
  admitToNonceSecret,
  newNonceSecret,
  openNewestNonceSecrets,
  rotateNonceSecret
} from 'vaults-core/midnight/company-nonce-secret.js';
import { depositCoinFor, depositReferenceOf, depositsOpened } from 'vaults-core/midnight/deposits-on-the-chain.js';
import { type NoteEvents, type ServedEvent, type VaultTransactions } from 'vaults-core/midnight/note-index.js';
import { type PayoutLeafInput } from 'vaults-core/midnight/payout-tree.js';
import {
  type CompanyRecords,
  compiledOutputCommitment,
  walkCompanyRecords
} from 'vaults-core/midnight/rebuild-from-records.js';
import type { WireRecord } from 'vaults-core/midnight/sealed-record-wire.js';
import { changeCoinOf, type VaultCoin } from 'vaults-core/midnight/vault-coins.js';
import { PaymentJournalInStore } from 'vaults-core/midnight/vault-journal.js';
import { changeNoteOf } from 'vaults-core/midnight/vault-made-coins.js';
import { type Note, smallestNoteCovering } from 'vaults-core/midnight/vault-notes.js';
import { vaultOutputHistoryFrom } from 'vaults-core/midnight/vault-output-history.js';
import {
  type FiledPoolVersion,
  MemorySealedPoolStore,
  type PoolSigner,
  SealedNotePool
} from 'vaults-core/midnight/vault-pool.js';
import { reconcileVaultPool } from 'vaults-core/midnight/vault-pool-reconciled.js';
import { commitmentForNote, describeRecovery } from 'vaults-core/midnight/vault-recovery.js';
import { noFurtherNote } from 'vaults-core/midnight/vault-step-notes.js';
import { aSealedAccount } from 'vaults-core/testing/a-sealed-account-of-members.js';
import { type ASeat, aSeat, readerOf } from 'vaults-core/testing/a-seat-that-opens-its-own-copy.js';
import { portOf } from 'vaults-core/testing/port-of.js';
import { servedBytes } from 'vaults-core/testing/served-state.js';
import { keptInMemory } from 'vaults-core/testing/vault-records-kept-in-memory.js';
import {
  depositCoinOnThisDevice,
  type DeviceSigner,
  startVaultNonceSecretOnThisDevice,
  VaultSecretBeingChanged
} from 'vaults-web-shared/deposit-on-device.js';
import { HttpSealedPoolStore } from 'vaults-web-shared/http-sealed-pool-store.js';
import type { InvitationSend as WireSend } from 'vaults-web-shared/invitation-on-device.js';
import { answeredTo, workerDepsWith } from 'vaults-web-shared/testing/a-worker-built-with-only-what-a-test-hands-it.js';
import { readRoutesOverSend } from 'vaults-web-shared/testing/service-routes-in-memory.js';
import { manifestKept, storeReachOpenedEachTime } from 'vaults-web-shared/testing/writes-over-a-send.js';
import { answerVaultAsk } from 'vaults-web-shared/vault-worker-entry.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { CompanyWritesAt } from '../../src/db/company-at.js';
import { partVersionsOf } from '../../src/db/postgres-store.js';
import { companyCheck } from '../../src/server/readers-route.js';
import {
  companyVaultAt,
  mountVaultRecords,
  vaultAccountFromTheIndexer
} from '../../src/server/vault-records-authority.js';
import { aServedDatabase, type ServedDatabase } from '../../src/testing/fresh-store.js';
import { aCompanyMade } from '../../src/testing/scopes-through-their-checks.js';
import { signedInByTheTestHeader } from '../../src/testing/signed-in-here.js';
import { pureCircuits } from '../managed/contract/index.js';
import {
  Contract as Vault,
  ledger as vaultLedger,
  pureCircuits as vaultCircuits,
  type Witnesses as VaultWitnesses
} from '../managed-vault/contract/index.js';
import { copyFor, secretLeaf, treeOf } from './a-vault-with-its-account.js';
import { provingKeysHere } from './keys-on-disk.js';
import {
  A_RETIREMENT,
  AccountSimulator,
  type Change,
  change,
  payoutTreeOf,
  privateStateFor,
  vaultRunOf
} from './simulator.js';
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
const PAYEE = bytes(0x0a);
const NO_INDEX_YET = 0n;
const RECORDS: readonly WireRecord[] = ['pool', 'deposit-journal', 'payment-journal', 'nonce-secret'];
const COMPANY_ID = 'acc_company';

/** The company's label, drawn once, as its founding signer's wallet draws it. */
const LABEL = drawCompanyLabel();

/** The key a person's wallet releases for the company, from their words alone, through the wallet's own code. */
const releasedCompanyKey = (words: string, account: string): Uint8Array => {
  const ask = parseAsk(
    unlockAsk({
      name: 'Confidential Accounts',
      rdns: 'social.lemonade.confidential-accounts',
      purpose: UNLOCK_PURPOSE,
      nonce: 'derivation-has-no-conversation',
      expiresAt: 0 + UNLOCK_WINDOW_MS,
      company: LABEL,
      account: readAccountAddress(account)
    }),
    'https://payroll.example',
    0
  );
  if (ask.kind !== 'unlock') throw new Error(`built a ${ask.kind}, not an unlock`);
  return unlockKeyFor(identityFromWords(words), ask);
};

interface VaultPrivate {
  notes: Note[];
  secret?: Uint8Array;
}

const vaultWitnesses: VaultWitnesses<VaultPrivate> = {
  noteToSpend: (ctx: { privateState: VaultPrivate }, token: Uint8Array, amount: bigint) => {
    const n = smallestNoteCovering(ctx.privateState.notes, toHex(token), amount);
    if (n === undefined) throw new Error(`the device's pool has no note covering ${amount}`);
    return [
      ctx.privateState,
      {
        nonce: fromHex(n.nonce),
        color: fromHex(n.token),
        value: n.value,
        mt_index: n.index ?? NO_INDEX_YET
      }
    ];
  },
  nonceSecret: (ctx: { privateState: VaultPrivate }) => [ctx.privateState, ctx.privateState.secret ?? TEST_VAULT_SECRET]
};

describe.skipIf(!ACCOUNT_KEYS_ON_DISK)(
  'a deposit whose record is made on the device [needs contracts/managed/keys; `npm run compact` builds them]',
  () => {
    let sim: AccountSimulator;
    let vault: Vault<VaultPrivate>;
    let vaultAddr: Hex;
    let vaultState: ContractState | ChargedState;
    let priv: VaultPrivate;
    let company: string;
    let chainLog: { hash: Hex; made: { nonce: Hex; token: Hex; value: bigint } | undefined; index: bigint }[];
    let server: ReturnType<express.Express['listen']>;
    let base: string;
    let serverStores: Map<WireRecord, MemorySealedPoolStore>;
    let members: string[];
    let served: ServedDatabase;
    let companyAt: CompanyWritesAt;
    /** Every request body any device sent, exactly as sent. */
    let sent: string[];
    /** The seats that approve beside the raiser: the second, until the company removes it. */
    let coApprovers: (typeof B)[];
    let bodyReadBeforeSignIn: boolean;
    /** The vault's nonce secret the device hands the vault, once the company's own record holds it. */
    let vaultSecret: Uint8Array | undefined;

    const ctx = (circuit: string) =>
      createCircuitContext<VaultPrivate>({
        circuitId: circuit,
        contractAddress: vaultAddr,
        coinPublicKeyOrZswapState: BLOCK,
        contractState: vaultState,
        privateState: vaultSecret === undefined ? priv : { ...priv, secret: vaultSecret },
        crossContract: sim.crossContract(),
        time: VAULT_NOW,
        parentBlockHash: BLOCK
      });
    const charged = (): ChargedState => (vaultState instanceof ContractState ? vaultState.data : vaultState);
    /* The vault's state as the chain serves it: its data, whichever form the last call left it in. */
    const stateNow = (): ContractState => {
      if (vaultState instanceof ContractState) return vaultState;
      const s = new ContractState();
      s.data = vaultState;
      return s;
    };
    const chainNotes = (): Hex[] => [...vaultLedger(charged()).notes].map((c: Uint8Array) => toHex(c));
    const held = (coin: { nonce: Hex; token: Hex; value: bigint }) => commitmentForNote(vaultCircuits, vaultAddr, coin);
    const logCall = (r: { context: { callContext: { currentZswapLocalState: unknown } } }) => {
      const hash = (chainLog.length + 1).toString(16).padStart(64, '0') as Hex;
      chainLog.push({
        hash,
        made: changeCoinOf(r.context.callContext.currentZswapLocalState, vaultAddr),
        index: BigInt(100 + chainLog.length)
      });
    };
    /* The ledger's commitment of an output, from the compiled contract's runtime: what its circuits claim and the ledger checks. */
    let commitmentOf: Awaited<ReturnType<typeof compiledOutputCommitment>>;
    const outputCommitment = (coin: { nonce: Hex; token: Hex; value: bigint }): string => commitmentOf(coin, vaultAddr);
    const carried = (r: CircuitResults<VaultPrivate, unknown>): void => {
      vaultState = r.context.callContext.currentQueryContext.state;
      carryTheAccount(sim, r.context);
    };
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
                commitment: outputCommitment(t.made),
                contract: vaultAddr,
                mtIndex: t.index
              }
            });
          }
          return events;
        }
      }
    });

    const approvedRun = async (to: Uint8Array, amount: bigint, seed: number, c: Change) => {
      const leaves: PayoutLeafInput[] = [
        { details: toHex(vaultCircuits.payoutDetails(to, TOKEN_BYTES, amount, bytes(0x40))), nonce: toHex(bytes(seed)) }
      ];
      const tree = payoutTreeOf(leaves, [amount], TOKEN_BYTES);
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
      for (const s of coApprovers) await sim.as(sim.applying(s, c)).approve(id);
      return { tree, id };
    };
    const pay = async (amount: bigint, seed: number) => {
      const c = change(0n, seed);
      const run = await approvedRun(PAYEE, amount, seed, c);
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
        PAYEE,
        TOKEN_BYTES,
        amount,
        bytes(0x40),
        noFurtherNote()
      );
      vaultState = r.context.callContext.currentQueryContext.state;
      logCall(r);
      return r;
    };

    /* ---------------------------- the people ---------------------------- */
    interface Person {
      readonly name: string;
      readonly words: string;
      readonly device: DeviceSigner;
      /* Their seat, which the vault's secret is sealed to and only their wallet opens. */
      readonly seat: ASeat;
      readonly signing: ReturnType<typeof newSigningKeypair>;
      readonly wrapping: ReturnType<typeof newWrappingKeypair>;
    }
    const personNamed = (name: string, n: number): Person => {
      const words = newWords().join(' ');
      const wrapping = newWrappingKeypair();
      const seat = aSeat(n);
      return {
        name,
        words,
        wrapping,
        seat,
        signing: newSigningKeypair(),
        device: {
          signerId: seat.seat,
          wrappingSecret: wrapping.secret,
          companyKey: releasedCompanyKey(words, company),
          ownCopy: seat.open
        }
      };
    };
    let ada: Person;
    let bo: Person;
    let carol: Person;
    /* Who the pool and the journals are wrapped to: nobody is taken off, as those records refuse a write that would. */
    let poolReaders: string[];
    const poolSigners = (): PoolSigner[] =>
      [ada, bo, carol]
        .filter((p) => poolReaders.includes(p.name))
        .map((p) => ({ id: p.device.signerId, wrappingPublicKey: p.wrapping.publicKey }));

    const sendAs =
      (p: Person): WireSend =>
      async (path, init) => {
        if (init.body !== undefined) sent.push(init.body);
        const r = await fetch(base + path, {
          method: init.method,
          ...(init.body === undefined ? {} : { body: init.body }),
          headers: { 'content-type': 'application/json', 'x-test-person': p.name }
        });
        return { status: r.status, body: await r.json().catch(() => ({})) };
      };
    /* A version is believed when one of the people's own filing keys signed it, in place of the seat directory: no seat
     * leaves the chain here, so a person taken off the roster below still counts as seated to this judge. */
    const judge = async () => (filer: string | null) =>
      filer !== null && [ada, bo, carol].some((p) => p.signing.publicKey === filer)
        ? null
        : 'it is signed by nobody of this company';
    /* A device's stores live across its steps, so each read and filing opens the company's view anew. */
    const recordsOf = (p: Person) => (record: WireRecord) =>
      new HttpSealedPoolStore(
        record,
        storeReachOpenedEachTime(
          readRoutesOverSend(sendAs(p), { joined: true, directory: 'empty' }),
          COMPANY_ID,
          manifestKept().manifest
        ),
        p.signing.secret,
        judge
      );

    beforeEach(async () => {
      sim = await AccountSimulator.liveAccount([A, B], 2n);
      sim.at(VAULT_NOW);
      company = String(sim.address);
      vault = new Vault<VaultPrivate>(vaultWitnesses);
      commitmentOf = await compiledOutputCommitment();
      vaultAddr = sampleContractAddress() as Hex;
      const init = await vault.initialState(createConstructorContext<VaultPrivate>({ notes: [] }, BLOCK), {
        bytes: fromHex(company)
      });
      vaultState = init.currentContractState;
      priv = { notes: [] };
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
      chainLog = [];
      sent = [];
      coApprovers = [B];
      bodyReadBeforeSignIn = false;
      vaultSecret = undefined;
      ada = personNamed('ada', 1);
      bo = personNamed('bo', 2);
      carol = personNamed('carol', 3);
      members = ['ada', 'bo'];
      poolReaders = ['ada', 'bo'];

      /* The server, mounted the way the product mounts it. */
      serverStores = new Map(RECORDS.map((r) => [r, new MemorySealedPoolStore()]));
      const app = express();
      served = await aServedDatabase();
      companyAt = served.store.at(
        await aCompanyMade(served.store, aSealedAccount(COMPANY_ID, members, { contractAddress: company }))
      );
      const kept = { deployedAt: 'now', deployRef: 'tx', intended: { committee: [], threshold: 1 } };
      await companyAt.write((ops) => ops.putCompanyVault({ accountId: COMPANY_ID, vault: vaultAddr, ...kept }, 0));
      const theSignIn = signedInByTheTestHeader(() => served.sql);
      const signedIn: express.RequestHandler = (req, res, next) => {
        if (req.body !== undefined) bodyReadBeforeSignIn = true;
        theSignIn(req, res, next);
      };
      mountVaultRecords(app, {
        signedIn,
        member: companyCheck,
        records: keptInMemory((r) => serverStores.get(r)!),
        accountOf: vaultAccountFromTheIndexer({
          queryContractState: async (a) => (a === vaultAddr ? servedBytes(stateNow().serialize()) : null)
        }),
        vaultOf: companyVaultAt(served.store),
        /* Each person files only under their own filing key, as the product's seat directory binds it. */
        mayFileUnder: (_company, person, filer) =>
          [ada, bo, carol].find((p) => p.name === person)?.signing.publicKey === filer
      });
      /* The API's general parser, after the mount, as the product has it. */
      app.use(express.json({ limit: '1mb' }));
      await new Promise<void>((resolve) => {
        server = app.listen(0, '127.0.0.1', () => resolve());
      });
      base = `http://127.0.0.1:${portOf(server)}`;
    });
    afterEach(() => new Promise<void>((resolve) => server.close(() => resolve())));

    /** A device at work: deposits it builds itself, payments it journals first. */
    const deviceOf = (p: Person) => {
      const records = recordsOf(p);
      const pool = new SealedNotePool(
        records('pool'),
        { signerId: p.device.signerId, wrappingSecret: p.wrapping.secret },
        async () => poolSigners()
      );
      const payments = new PaymentJournalInStore(
        records('payment-journal'),
        vaultAddr,
        { id: p.device.signerId, wrappingSecret: p.wrapping.secret },
        async () => poolSigners()
      );
      const record = async (next: (notes: Note[]) => Note[]) => {
        const now = await pool.load(vaultAddr);
        await pool.save(vaultAddr, { notes: next(now.notes) }, now.readAt);
        priv = { notes: (await pool.load(vaultAddr)).notes };
      };
      const deposit = async (
        value: bigint,
        opts: { abandon?: boolean; poolless?: boolean } = {}
      ): Promise<{ coin: VaultCoin }> => {
        const onChain = vaultLedger(charged());
        const { coin, sender } = depositCoinFor(onChain, vaultCircuits, { token: toHex(TOKEN_BYTES), value });
        await depositCoinOnThisDevice({
          vault: vaultAddr,
          me: p.device,
          signers: async () => poolSigners(),
          records,
          chain: {
            coin,
            sender,
            secretMadeAt: Number(onChain.secretRemovals.lookup(onChain.nonceCommitment)),
            removals: Number(sim.removals())
          }
        });
        if (opts.abandon) return { coin };
        const r = await vault.impureCircuits.deposit(
          ctx('deposit'),
          { nonce: fromHex(coin.nonce), color: fromHex(coin.token), value: coin.value },
          sender,
          depositReferenceOf()
        );
        vaultState = r.context.callContext.currentQueryContext.state;
        logCall(r);
        if (!opts.poolless) await record((notes) => [...notes, { ...coin, index: NO_INDEX_YET }]);
        return { coin };
      };
      const payOut = async (amount: bigint, seed: number) => {
        const spent = smallestNoteCovering(priv.notes, toHex(TOKEN_BYTES), amount)!;
        await payments.record(vaultAddr, {
          spent: { nonce: spent.nonce, token: spent.token, value: spent.value },
          amount,
          attemptedAt: 'now'
        });
        const r = await pay(amount, seed);
        const kept = changeCoinOf(r.context.callContext.currentZswapLocalState, vaultAddr);
        await record((notes) => [
          ...notes.filter((n) => n.nonce !== spent.nonce),
          ...(kept ? [{ ...kept, index: NO_INDEX_YET }] : [])
        ]);
        return { spent, kept };
      };
      return { pool, deposit, payOut, records };
    };

    /* The vault was started under a test secret; a secret run the account approves sets it to the one the company's
     * record holds, before any money moves out, so every coin a payment makes is one the record can name. */
    const setTheVaultSecretTo = async (next: Uint8Array, seed: number) => {
      const vaultBytes = fromHex(vaultAddr);
      const previous = vaultLedger(charged()).nonceCommitment;
      const commitment = vaultCircuits.secretCommitmentOf(vaultBytes, next);
      const copy = copyFor(2);
      const copies = treeOf(commitment, [copy]);
      const tree = payoutTreeOf(secretLeaf(vaultBytes, previous, commitment, copies, seed), [0n], TOKEN_BYTES);
      const c = change(0n, seed);
      await sim.as(sim.applying(A, c)).proposeRun({
        root: fromHex(tree.root),
        payees: tree.payees,
        from: WIN_FROM,
        until: WIN_UNTIL,
        vault: vaultBytes
      });
      const id = sim.proposalId(
        pureCircuits.runPayload(fromHex(tree.root), tree.payees, WIN_FROM, WIN_UNTIL, 0n),
        c.salt,
        vaultBytes
      );
      for (const s of coApprovers) await sim.as(sim.applying(s, c)).approve(id);
      const run = vaultRunOf({
        proposal: id,
        vault: vaultBytes,
        tree,
        i: 0,
        opensAt: WIN_FROM,
        closesAt: WIN_UNTIL,
        salt: c.salt,
        nonce: bytes(seed)
      });
      carried(
        await vault.impureCircuits.setNonceSecret(
          ctx('setNonceSecret'),
          run,
          previous,
          commitment,
          copies.root,
          copies.count,
          copies.edge,
          next,
          vaultSecret ?? TEST_VAULT_SECRET
        )
      );
      carried(
        await vault.impureCircuits.writeSecretCopy(
          ctx('writeSecretCopy'),
          commitment,
          copy.reader,
          copy.parts,
          copies.paths[0]!
        )
      );
      vaultSecret = next;
    };

    const rebuildAs = async (p: Person, filedSecrets: readonly FiledPoolVersion[], records: CompanyRecords) => {
      const started = performance.now();
      const opened = openNewestNonceSecrets(filedSecrets, vaultAddr, p.seat);
      const everCreated = await vaultOutputHistoryFrom(theChain()).everCreated(vaultAddr);
      const onChain = depositsOpened(vaultLedger(charged()), vaultCircuits, {
        vault: vaultAddr,
        secrets: opened.secrets
      });
      const walk = await walkCompanyRecords({
        vault: vaultAddr,
        deposits: onChain.opened.map((d) => d.coin),
        records,
        everCreated,
        commitmentOf: await compiledOutputCommitment(),
        /* The secrets the signer's own record holds, and the vault's split journal and commitment as the chain holds them. */
        nonceSecrets: { secrets: opened.secrets, commitment: toHex(vaultLedger(charged()).nonceCommitment) },
        splitJournal: new Map(
          [...vaultLedger(charged()).splitJournal].map(([k, v]: [Uint8Array, Uint8Array]) => [toHex(k), toHex(v)])
        )
      });
      const rebuilt = reconcileVaultPool({
        vault: vaultAddr,
        chain: chainNotes(),
        versions: [],
        named: walk.coins,
        circuits: vaultCircuits
      });
      return { opened, walk, rebuilt, ms: performance.now() - started };
    };

    /* Pays `amount` from the smallest rebuilt note covering it, and drops that note from the device's notes. */
    const spendRebuilt = async (amount: bigint, seed: number) => {
      const spent = smallestNoteCovering(priv.notes, toHex(TOKEN_BYTES), amount)!;
      const paymentsBefore = vaultLedger(charged()).payments;
      const r = await pay(amount, seed);
      expect(vaultLedger(charged()).payments, 'RED WHEN: a rebuilt note does not spend').toBe(paymentsBefore + 1n);
      expect(chainNotes(), 'RED WHEN: a rebuilt note is still in the vault after it was spent').not.toContain(
        held(spent)
      );
      priv = { notes: priv.notes.filter((n) => n.nonce !== spent.nonce) };
      return { spent, left: changeCoinOf(r.context.callContext.currentZswapLocalState, vaultAddr) };
    };

    it('A DEPOSIT FILED ON THE DEVICE THROUGH THE MOUNTED ROUTE, AND EVERY DEPOSIT THE VAULT STILL HOLDS REBUILT FROM THE CHAIN BY A SIGNER WHO DEPOSITED NOTHING, AND SPENT', async () => {
      const adas = deviceOf(ada);
      await startVaultNonceSecretOnThisDevice(
        vaultAddr,
        [readerOf(ada.seat), readerOf(bo.seat)],
        adas.records,
        new Set(chainNotes())
      );
      const companysSecret = openNewestNonceSecrets(
        await serverStores.get('nonce-secret')!.versions(vaultAddr),
        vaultAddr,
        ada.seat
      ).secrets[0]!;
      await setTheVaultSecretTo(fromHex(companysSecret), 0x93);
      await adas.pool.create(vaultAddr, { notes: [] });

      const first = await adas.deposit(1_000n);
      const second = await adas.deposit(400n);
      await adas.deposit(5_000n, { abandon: true });
      const bos = deviceOf(bo);
      const byBo = await bos.deposit(1_000n);
      expect(byBo.coin.nonce, 'RED WHEN: two deposits of one amount share a coin').not.toBe(first.coin.nonce);

      const toOne = await adas.payOut(250n, 0xb1); // 400 -> change 150
      expect(toOne.spent.nonce).toBe(second.coin.nonce);
      const toTwo = await adas.payOut(100n, 0xc1); // 150 -> change 50, a change of a change
      expect(toTwo.spent.nonce, 'the setup meant to spend the 150 here').toBe(toOne.kept!.nonce);

      /* Bo leaves: a new epoch, wrapped to Ada, made on Ada's device. Carol joins and is given it. */
      const secrets = adas.records('nonce-secret');
      const adasKey = ada.seat;
      const rotated = rotateNonceSecret(
        (await secrets.get(vaultAddr))!,
        vaultAddr,
        adasKey,
        { remaining: [readerOf(ada.seat)], leaving: [readerOf(bo.seat)] },
        newNonceSecret(),
        0
      );
      await secrets.put(vaultAddr, rotated);
      members = ['ada', 'carol'];
      await companyAt.write(async (ops) =>
        ops.writeMembers(members, partVersionsOf((await ops.getAccount())!).members)
      );
      poolReaders = ['ada', 'bo', 'carol'];
      await secrets.put(vaultAddr, admitToNonceSecret(rotated, vaultAddr, adasKey, [readerOf(carol.seat)]));
      /* The company removes Bo's seat on the chain. */
      const leaving = change(0n, 0x95);
      const removal = pureCircuits.removeAndSetThresholdPayload(sim.leafOf(B), 1n, A_RETIREMENT);
      await sim.as(sim.applying(A, leaving)).propose(removal);
      const removalId = sim.proposalId(removal, leaving.salt);
      await sim.as(B).approve(removalId);
      await sim.as(sim.applying(A, leaving)).removeSignerAndSetThreshold(sim.leafOf(B), 1n, removalId);
      coApprovers = [];
      const notesAtRemoval = chainNotes();
      /* RED WHEN a device deposits under the secret made before a removal: the leaver could recognise the deposit. */
      await expect(
        bos.deposit(10n),
        'RED WHEN: a deposit is made under a secret made before a removal'
      ).rejects.toThrow(VaultSecretBeingChanged);
      expect(chainNotes()).toEqual(notesAtRemoval);

      const rotatedSecret = openNewestNonceSecrets(await secrets.versions(vaultAddr), vaultAddr, adasKey).secrets[1]!;
      await setTheVaultSecretTo(fromHex(rotatedSecret), 0x94);
      const afterRotation = await adas.deposit(600n);
      /* A vault takes payment from anyone, so Bo, removed, deposits like any outside payer under the secret in force. */
      const byLeaver = await bos.deposit(10n, { poolless: true });
      /* RED WHEN a removed signer's deposit under the secret made after the removal does not land. */
      expect(chainNotes()).toContain(held(byLeaver.coin));
      const bosOwn = openNewestNonceSecrets(await secrets.versions(vaultAddr), vaultAddr, bo.seat);
      expect(bosOwn.epoch, 'RED WHEN: a signer who left is handed the epoch made after').toBe(1);
      expect(
        depositsOpened(vaultLedger(charged()), vaultCircuits, { vault: vaultAddr, secrets: bosOwn.secrets }).unopened,
        "RED WHEN: a signer who has left opens a deposit made after the vault's secret was replaced"
      ).toContain(held(afterRotation.coin));
      const before = priv.notes.map((n) => n.value).sort((a, b) => Number(a - b));
      expect(before).toEqual([50n, 600n, 1_000n, 1_000n]);

      /* ------------- NOTHING THE SERVER HOLDS IS A NONCE, A SECRET OR A KEY ------------- */
      const allSecrets = openNewestNonceSecrets(await secrets.versions(vaultAddr), vaultAddr, adasKey).secrets;
      const never = [
        ...[first, second, byBo, afterRotation, byLeaver].map((d) => d.coin.nonce),
        ...allSecrets,
        ...[ada, bo, carol].flatMap((p) => [toHex(p.device.companyKey), p.signing.secret, p.wrapping.secret])
      ];
      const everythingTheServerSaw = sent.join('\n');
      for (const secret of never) {
        expect(
          everythingTheServerSaw.includes(secret),
          'RED WHEN: a nonce, a nonce secret or a key reaches the server in any request'
        ).toBe(false);
      }

      /* ------------- THE COMPANY'S BOOKS, AND THE FILED NONCE SECRET ------------- */
      const books: CompanyRecords = { paid: [250n, 100n].map((amount) => ({ token: toHex(TOKEN_BYTES), amount })) };
      const filedSecrets = await serverStores.get('nonce-secret')!.versions(vaultAddr);
      expect(filedSecrets.map((v) => v.version)).toEqual([1, 2, 3]);

      /* ------------- THE POOL AND BOTH JOURNALS GONE ------------- */
      for (const r of ['pool', 'deposit-journal', 'payment-journal'] as const)
        serverStores.set(r, new MemorySealedPoolStore());
      priv = { notes: [] };
      await expect(adas.pool.load(vaultAddr), 'nothing of the pool is left to read').rejects.toThrow(
        /no pool for it at all/
      );

      /* ------------- CAROL REBUILDS FROM HER OWN WORDS AND THE CHAIN ------------- */
      const byCarol = await rebuildAs(carol, filedSecrets, books);
      expect(byCarol.opened.epoch, 'RED WHEN: a signer who joined later is not given every epoch').toBe(2);
      expect(
        byCarol.walk.found,
        'RED WHEN: a deposit the vault holds, by anybody and under either secret, is not named, or a change is guessed'
      ).toEqual({ deposits: 4, changes: 0, pieces: 0 });
      expect(
        byCarol.rebuilt.held.map((n) => n.nonce).sort(),
        `RED WHEN: a deposit the vault holds is not rebuilt under its own nonce: ${describeRecovery(byCarol.rebuilt)}`
      ).toEqual([first, byBo, afterRotation, byLeaver].map((d) => d.coin.nonce).sort());
      expect(
        byCarol.rebuilt.unexplained,
        'RED WHEN: the change a payment left from a spent deposit is dropped or counted as found, not listed as unopened'
      ).toEqual([held(toTwo.kept!)]);
      expect(byCarol.ms, 'the whole rebuild, words to held notes, took well under a minute here').toBeLessThan(60_000);

      /* ------------- THE SAME REBUILD AS CAROL'S DEVICE RUNS IT: THE VAULT WORKER'S OWN TASK ------------- */
      const vaultModule = await import('../managed-vault/contract/index.js');
      const answer = await answerVaultAsk(async () => workerDepsWith({ vault: vaultModule }), {
        id: 1,
        network: 'undeployed',
        ask: 'vault-rebuilt',
        vault: vaultAddr,
        state: Buffer.from(stateNow().serialize()).toString('base64'),
        chain: {
          notes: chainNotes(),
          everCreated: [...(await vaultOutputHistoryFrom(theChain()).everCreated(vaultAddr))],
          nonceCommitment: toHex(vaultLedger(charged()).nonceCommitment),
          splitJournal: [...vaultLedger(charged()).splitJournal].map(([k, v]: [Uint8Array, Uint8Array]) => [
            toHex(k),
            toHex(v)
          ])
        },
        secrets: byCarol.opened.secrets,
        versions: [],
        attempted: { payments: [] },
        walk: { paid: books.paid.map((x) => ({ token: x.token, amount: x.amount.toString() })) }
      });
      /* RED WHEN: the device's rebuild in the vault worker names anything but what the rebuild above named. */
      const onHerDevice = answeredTo(answer, 'vault-rebuilt');
      expect(onHerDevice.unexplained).toEqual(byCarol.rebuilt.unexplained);
      expect(onHerDevice.held.map((n) => `${n.nonce}:${n.value}`).sort()).toEqual(
        byCarol.rebuilt.held.map((n) => `${n.nonce}:${n.value}`).sort()
      );

      /* ------------- AND EVERY REBUILT NOTE COMES BACK SPENT ------------- */
      priv = {
        notes: byCarol.rebuilt.held.map((n) => ({
          nonce: n.nonce,
          token: n.token,
          value: n.value,
          index: NO_INDEX_YET
        }))
      };
      const fromTheNewest = await spendRebuilt(40n, 0xd1);
      expect(fromTheNewest.spent.nonce, 'the smallest note covering 40 is the rebuilt 600').toBe(
        afterRotation.coin.nonce
      );
      /* RED WHEN the change a payment made is worked out with anything but the vault's secret and the spent note */
      expect(fromTheNewest.left?.nonce).toBe(
        changeNoteOf(fromTheNewest.spent, 40n, {
          circuits: vaultCircuits,
          vault: vaultAddr,
          secret: toHex(vaultSecret!)
        })?.nonce
      );
      expect((await spendRebuilt(1_000n, 0xd2)).left, 'the setup meant an exact spend here').toBeUndefined();
      expect((await spendRebuilt(1_000n, 0xd3)).left, 'the setup meant an exact spend here').toBeUndefined();
      expect((await spendRebuilt(10n, 0xd4)).left, 'the setup meant an exact spend here').toBeUndefined();
      expect(chainNotes().sort(), 'RED WHEN: a rebuilt deposit is left unspent in the vault').toEqual(
        [held(toTwo.kept!), held(fromTheNewest.left!)].sort()
      );

      /* ------------- BO, WHO LEFT, NAMES NOTHING ONCE THE VAULT HOLDS THE NEXT EPOCH ------------- */
      await expect(
        rebuildAs(bo, filedSecrets, books),
        'RED WHEN: a signer who left can name what the vault holds now'
      ).rejects.toThrow(/none of the 1 nonce secret\(s\) given is the one vault/);
    });

    it("A STRANGER'S WORDS OPEN NOTHING, AND NOBODY BUT A SIGNER OF THE VAULT'S COMPANY FILES ANYTHING", async () => {
      const adas = deviceOf(ada);
      await startVaultNonceSecretOnThisDevice(vaultAddr, [readerOf(ada.seat)], adas.records, new Set());
      const filed = await serverStores.get('nonce-secret')!.versions(vaultAddr);
      const stranger = personNamed('mallory', 4);
      expect(
        () => openNewestNonceSecrets(filed, vaultAddr, stranger.seat),
        'RED WHEN: somebody the secret was never wrapped to opens it'
      ).toThrow(/no version filed for this vault has a copy/);
      await expect(
        adas.records('pool').get(vaultAddr),
        'the same read by a signer of the company'
      ).resolves.toBeDefined();
      await expect(
        deviceOf(stranger).records('pool').get(vaultAddr),
        "RED WHEN: a person who is not a signer of the vault's company reads its records"
      ).rejects.toThrow(/^account not found$/u);
      await expect(
        startVaultNonceSecretOnThisDevice(vaultAddr, [readerOf(ada.seat)], adas.records, new Set()),
        'RED WHEN: a second secret can be started for a vault that has one'
      ).rejects.toThrow(/already has a nonce secret/);
      /* A large body is read only after the sign-in, and one from a signer is read whole, past the API's general limit. */
      const big = JSON.stringify({ pad: 'x'.repeat(3 * 1024 * 1024) });
      const nobody = await fetch(`${base}/api/accounts/${COMPANY_ID}/vaults/${vaultAddr}/records/pool/1`, {
        method: 'PUT',
        body: big,
        headers: { 'content-type': 'application/json' }
      });
      expect(nobody.status, 'RED WHEN: somebody who is not signed in can make the server read a large body').toBe(401);
      const fromAda = await fetch(`${base}/api/accounts/${COMPANY_ID}/vaults/${vaultAddr}/records/pool/1`, {
        method: 'PUT',
        body: big,
        headers: { 'content-type': 'application/json', 'x-test-person': 'ada' }
      });
      expect(fromAda.status, 'RED WHEN: the general body limit refuses a vault record before the route reads it').toBe(
        400
      );
      expect(bodyReadBeforeSignIn, 'RED WHEN: a body is read before the sign-in has decided who is asking').toBe(false);
      const elsewhere = sampleContractAddress() as Hex;
      await expect(
        adas.records('pool').get(elsewhere),
        'RED WHEN: a vault the chain does not know is served to anybody'
      ).rejects.toThrow(/403|may not read/);
    });
  }
);
