/** A vault started over a live account and holding two deposits, with the chain log its rebuilds are read against. */
import {
  type ChargedState,
  createCircuitContext,
  createConstructorContext,
  sampleContractAddress
} from '@midnight-ntwrk/compact-runtime';
import { fromHex, type Hex, toHex } from 'vaults-core/core/crypto.js';
import { depositsOpened } from 'vaults-core/midnight/deposits-on-the-chain.js';
import {
  indexForSpend,
  type NoteEvents,
  type ServedEvent,
  vaultNoteCommitment,
  type VaultTransactions
} from 'vaults-core/midnight/note-index.js';
import type { buildPayoutTree, PayoutLeafInput } from 'vaults-core/midnight/payout-tree.js';
import { changeCoinOf, type VaultCoin } from 'vaults-core/midnight/vault-coins.js';
import { type Note, notesToSpend, paymentsFitAnswer, smallestNoteCovering } from 'vaults-core/midnight/vault-notes.js';
import { reconcileVaultPool } from 'vaults-core/midnight/vault-pool-reconciled.js';
import { commitmentForNote, replayVault, type VaultEvent } from 'vaults-core/midnight/vault-recovery.js';
import { noFurtherNote } from 'vaults-core/midnight/vault-step-notes.js';

import { pureCircuits } from '../managed/contract/index.js';
import {
  Contract as Vault,
  ledger as vaultLedger,
  pureCircuits as vaultCircuits,
  type Witnesses
} from '../managed-vault/contract/index.js';
import { aDepositInto, type VaultState } from './a-vault-spending-one-note.js';
import { provingKeysHere } from './keys-on-disk.js';
import { AccountSimulator, type Change, change, payoutTreeOf, privateStateFor, vaultRunOf } from './simulator.js';
import { carryTheAccount, type StartCircuits, startTheVault, TEST_VAULT_SECRET } from './start-a-vault.js';

/* A vault's call into its account binds to the account's verifier keys, read from this build's own keys folder. */
export const ACCOUNT_KEYS_ON_DISK = provingKeysHere(['account']);

/* Payments must fall inside the window the signers approved, so the account simulator and the vault's context
 * share one clock, in seconds since the Unix epoch. */
const VAULT_NOW = 1_800_000_000;
const WIN_FROM = BigInt(VAULT_NOW - 3_600);
const WIN_UNTIL = BigInt(VAULT_NOW + 3_600);
const BLOCK = '0'.repeat(64);

export const bytes = (n: number) => new Uint8Array(32).fill(n);

const A = privateStateFor(1);
const B = privateStateFor(2);
export const TOKEN_BYTES = bytes(0x9b);
export const ALICE = bytes(0x0a);
export const BOB = bytes(0x0b);
export const CAROL = bytes(0x0c);

/* The device's pool, read by a witness that hands over the smallest covering note: a model of the circuit's input,
 * not the product's choice, which the tests that take the product's path ask through theProductChooses. */
interface VaultPrivate {
  notes: Note[];
  readonly secret?: Uint8Array;
}

const vaultWitnesses: Witnesses<VaultPrivate> = {
  noteToSpend: (ctx, token, amount) => {
    const n = smallestNoteCovering(ctx.privateState.notes, toHex(token), amount);
    if (n === undefined) throw new Error(`the test pool has no note covering ${amount}`);
    if (n.index === undefined) throw new Error(`the test pool's note ${n.nonce} carries no tree index`);
    return [
      ctx.privateState,
      {
        nonce: fromHex(n.nonce),
        color: fromHex(n.token),
        value: n.value,
        mt_index: n.index
      }
    ];
  },
  nonceSecret: (ctx) => [ctx.privateState, ctx.privateState.secret ?? TEST_VAULT_SECRET]
};

/* A note's tree index is not recovered but asked of the chain again; with no real tree here this placeholder stands in,
 * and nothing here is evidence that an index is recoverable. */
export const NO_INDEX_YET = 0n;

const carrying = (sim: AccountSimulator, d: ReturnType<typeof privateStateFor>, c: Change) => sim.applying(d, c);

let sim: AccountSimulator;
let vault: Vault<VaultPrivate>;
export let vaultAddr: string;
export let vaultState: ChargedState;
let priv: VaultPrivate;

/* Two notes of one token: a vault holding several notes of a token is the normal case. */
export let FIRST: VaultCoin;
export let SECOND: VaultCoin;
/** The history that produced the two notes every test starts from. */
export let OPENING: VaultEvent[];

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

/** The vault's note set exactly as the chain publishes it: commitments. */
export const chainNotes = (): Hex[] => [...vaultLedger(vaultState).notes].map((c: Uint8Array) => toHex(c));

export const held = (coin: { nonce: Hex; token: Hex; value: bigint }) =>
  commitmentForNote(vaultCircuits, vaultAddr as Hex, coin);

export const asNotes = (coins: readonly { nonce: Hex; token: Hex; value: bigint }[]): Note[] =>
  coins.map((c) => ({ ...c, index: NO_INDEX_YET }));

/* Each call is logged as one transaction with its vault output read off the call's own Zswap state, so a rebuild can
 * only match a note to a transaction that made that coin. The index is this log's counter, not a tree's. */
export let chainLog: { hash: Hex; made: { nonce: Hex; token: Hex; value: bigint } | undefined; index: bigint }[];
const logCall = (r: { context: { callContext: { currentZswapLocalState: unknown } } }) => {
  const hash = (chainLog.length + 1).toString(16).padStart(64, '0') as Hex;
  chainLog.push({
    hash,
    made: changeCoinOf(r.context.callContext.currentZswapLocalState, vaultAddr as Hex),
    index: BigInt(100 + chainLog.length)
  });
};
export const theChain = (): { transactions: VaultTransactions; events: NoteEvents } => ({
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
            commitment: await vaultNoteCommitment(t.made, vaultAddr as Hex),
            contract: vaultAddr,
            mtIndex: t.index
          }
        });
      }
      return events;
    }
  }
});

/** Deposits `value` of the token from `sender`, and answers the coin the vault now holds. */
export const deposit = async (value: bigint, sender: bigint): Promise<VaultCoin> => {
  const { coin, args } = aDepositInto(vaultState, { color: TOKEN_BYTES, value }, sender);
  const r = await vault.impureCircuits.deposit(ctx('deposit'), ...args);
  vaultState = r.context.callContext.currentQueryContext.state;
  logCall(r);
  return { nonce: toHex(coin.nonce), token: toHex(TOKEN_BYTES), value };
};

/** Starts the vault over a live account and deposits FIRST then SECOND, as every test here begins. */
export async function aVaultHoldingTwoDeposits(): Promise<void> {
  sim = await AccountSimulator.liveAccount([A, B], 2n);
  sim.at(VAULT_NOW);

  vault = new Vault<VaultPrivate>(vaultWitnesses);
  vaultAddr = sampleContractAddress();
  const init = await vault.initialState(createConstructorContext<VaultPrivate>({ notes: [] }, BLOCK), {
    bytes: Uint8Array.from(Buffer.from(String(sim.address), 'hex'))
  });
  let starting: VaultState = init.currentContractState;
  const circuits: StartCircuits<VaultPrivate> = vault.impureCircuits;
  /* A vault takes no money until the account has adopted it and approved its first secret. */
  await startTheVault({
    sim,
    vault: Uint8Array.from(Buffer.from(String(vaultAddr), 'hex')),
    approvers: [A, B],
    now: VAULT_NOW,
    call: async (circuit, ...a) => {
      const r = await circuits[circuit](
        createCircuitContext<VaultPrivate>({
          circuitId: circuit,
          contractAddress: vaultAddr,
          coinPublicKeyOrZswapState: BLOCK,
          contractState: starting,
          privateState: { notes: [] },
          crossContract: sim.crossContract(),
          time: VAULT_NOW,
          parentBlockHash: BLOCK
        }),
        ...a
      );
      vaultState = r.context.callContext.currentQueryContext.state;
      starting = vaultState;
      carryTheAccount(sim, r.context);
    }
  });

  priv = { notes: [] };
  chainLog = [];
  FIRST = await deposit(1_000n, 0x77n);
  priv = { notes: asNotes([FIRST]) };
  SECOND = await deposit(400n, 0x88n);
  priv = { notes: asNotes([FIRST, SECOND]) };
  OPENING = [
    { kind: 'deposit', coin: FIRST },
    { kind: 'deposit', coin: SECOND }
  ];
}

/** The device pool the vault's witness reads from now on. */
export const poolHolds = (notes: Note[]): void => {
  priv = { notes };
};

export const approvedRun = async (payments: { to: Uint8Array; amount: bigint; nonce: number }[], c: Change) => {
  const leaves: PayoutLeafInput[] = payments.map((p, i) => ({
    details: toHex(vaultCircuits.payoutDetails(p.to, TOKEN_BYTES, p.amount, bytes(0x40 + i))),
    nonce: toHex(bytes(p.nonce))
  }));
  const tree = payoutTreeOf(
    leaves,
    payments.map((p) => p.amount),
    TOKEN_BYTES
  );
  const payload = pureCircuits.runPayload(fromHex(tree.root), tree.payees, WIN_FROM, WIN_UNTIL, 0n);
  const vaultBytes = Uint8Array.from(Buffer.from(vaultAddr, 'hex'));
  await sim.as(carrying(sim, A, c)).proposeRun({
    root: fromHex(tree.root),
    payees: tree.payees,
    from: WIN_FROM,
    until: WIN_UNTIL,
    vault: vaultBytes
  });
  const id = sim.proposalId(payload, c.salt, vaultBytes);
  await sim.as(carrying(sim, B, c)).approve(id);
  return { tree, id };
};

/**
 * Splits `amount` off the note the device's pool offers for it, under a run the
 * signers approved for exactly that note and that piece. Returns the call.
 */
export const splitOff = async (amount: bigint, seed: number) => {
  const n = smallestNoteCovering(priv.notes, toHex(TOKEN_BYTES), amount)!;
  const vaultBytes = Uint8Array.from(Buffer.from(vaultAddr, 'hex'));
  const spent = vaultCircuits.noteNullifierOf(vaultBytes, {
    nonce: fromHex(n.nonce),
    color: fromHex(n.token),
    value: n.value
  });
  const leaves: PayoutLeafInput[] = [
    {
      details: toHex(vaultCircuits.splitDetails(vaultBytes, spent, TOKEN_BYTES, amount)),
      nonce: toHex(bytes(seed))
    }
  ];
  const c = change(0n, seed);
  const tree = payoutTreeOf(leaves, [0n], TOKEN_BYTES);
  await sim.as(carrying(sim, A, c)).proposeRun({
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
  await sim.as(carrying(sim, B, c)).approve(id);
  const r = await vault.impureCircuits.splitNote(
    ctx('splitNote'),
    vaultRunOf({
      proposal: id,
      vault: vaultBytes,
      tree,
      i: 0,
      opensAt: WIN_FROM,
      closesAt: WIN_UNTIL,
      salt: c.salt,
      nonce: bytes(seed)
    }),
    TOKEN_BYTES,
    amount
  );
  vaultState = r.context.callContext.currentQueryContext.state;
  carryTheAccount(sim, r.context);
  return r;
};

/** One payee of an approved run. Returns the call, and does NOT touch the pool. */
export const pay = async (
  run: { tree: ReturnType<typeof buildPayoutTree>; id: Uint8Array },
  c: Change,
  i: number,
  to: Uint8Array,
  amount: bigint,
  nonce: number
) => {
  const r = await vault.impureCircuits.payout(
    ctx('payout'),
    vaultRunOf({
      proposal: run.id,
      vault: Uint8Array.from(Buffer.from(vaultAddr, 'hex')),
      tree: run.tree,
      i,
      opensAt: WIN_FROM,
      closesAt: WIN_UNTIL,
      salt: c.salt,
      nonce: bytes(nonce)
    }),
    to,
    TOKEN_BYTES,
    amount,
    bytes(0x40 + i),
    noFurtherNote()
  );
  vaultState = r.context.callContext.currentQueryContext.state;
  logCall(r);
  return r;
};

/* The nonce secrets a device supplies: every secret the company's record holds, and the vault's commitment now. */
export const nonceSecrets = () => ({
  secrets: [toHex(TEST_VAULT_SECRET)],
  commitment: toHex(vaultLedger(vaultState).nonceCommitment)
});
/** What names a coin this vault made from a note it spent. */
export const under = () => ({ circuits: vaultCircuits, vault: vaultAddr as Hex, secret: toHex(TEST_VAULT_SECRET) });

export const recover = (history: VaultEvent[], pool: readonly Note[]) =>
  replayVault({
    vault: vaultAddr as Hex,
    chain: chainNotes(),
    pool,
    history,
    circuits: vaultCircuits,
    nonceSecrets: nonceSecrets()
  });

/** The coins the vault's deposit records on the chain name, opened with the vault's secret as a device opens them. */
export const chainDeposits = (): VaultCoin[] =>
  depositsOpened(vaultLedger(vaultState), vaultCircuits, {
    vault: vaultAddr as Hex,
    secrets: [toHex(TEST_VAULT_SECRET)]
  }).opened.map((d) => d.coin);

/* Rebuilds from the versions, the payment journal and coins named outside the pool: a change note no version names is
 * named from the line its payment journalled before the call, which the versions alone cannot do. */
export const rebuildWith = (
  versions: {
    version: number;
    notes: readonly Note[];
    settled?: ReturnType<typeof reconcileVaultPool>['settled'];
  }[],
  from: { payments?: readonly { spent: typeof FIRST; amount: bigint }[]; named?: readonly VaultCoin[] }
) =>
  reconcileVaultPool({
    vault: vaultAddr as Hex,
    chain: chainNotes(),
    versions,
    attempted: { payments: from.payments ?? [] },
    ...(from.named === undefined ? {} : { named: from.named }),
    circuits: vaultCircuits,
    nonceSecrets: nonceSecrets()
  });

/** What `payPrivately` does with a pool before its call: choose, then read the index from the chain. */
export const theProductChooses = async (notes: readonly Note[], amount: bigint) => {
  const fits = paymentsFitAnswer({ notes: [...notes] }, [{ token: toHex(TOKEN_BYTES), amount }]);
  if (fits.of === 'does-not-fit') throw new Error(fits.why);
  const [chosen] = notesToSpend([...notes], toHex(TOKEN_BYTES), amount);
  if (chosen === undefined) throw new Error(`the product chose no note to pay ${amount} from`);
  const index = await indexForSpend(vaultAddr as Hex, chosen, theChain().events);
  return { chosen, index };
};

/* Rebuilds from the pool's filed versions alone, with no history: the chain's own note set decides which notes of
 * their union are live. */
export const rebuild = (versions: { version: number; notes: readonly Note[] }[]) =>
  reconcileVaultPool({
    vault: vaultAddr as Hex,
    chain: chainNotes(),
    versions,
    circuits: vaultCircuits,
    nonceSecrets: nonceSecrets()
  });
