/** A company vault's transactions, built and proved in the proving worker on the signer's own device; none carries a
 * coin of the device's, and the keys the call builder asks for come from randomness nobody keeps. */
import type * as Ledger from '@midnightntwrk/ledger-v9';

import type { ImpureCircuits, Witnesses } from '../../../contracts/managed-vault/contract/index.js';
import { type Hex, HEX64 } from '../../../src/core/crypto.js';
import { INTENT_LIFETIME_MS } from '../../../src/midnight/intent-lifetime.js';
import type { NetworkName } from '../../../src/midnight/network.js';
import { isSignatureKind } from '../../../src/midnight/signature-kind.js';
import { type Committee, committeeReplacement } from '../../../src/midnight/vault-committee.js';
import { type PaymentsFitAnswer, paymentsFitAnswer } from '../../../src/midnight/vault-notes.js';
import { type ContractCalls, SPENDS_NO_COIN } from './contract-call-built.js';
import { PUBLIC_DEPOSIT_ENTRY, type PublicDepositCallRefusal, readPublicDepositCall } from './public-deposit-call.js';
import { DIGITS, noteFromWire, type NoteOnTheWire } from './vault-notes-wire.js';
import type { Provable } from './vault-proof-workers.js';

export { newestTimeToLive, readTransaction, type TransactionRead } from './transaction-read-here.js';
export {
  confirmPayment,
  DIGITS,
  type NoteOnTheWire,
  notesForPayment,
  noteToWire,
  type PaymentConfirmation,
  poolAfterPayment
} from './vault-notes-wire.js';

export interface SigningKeyLike {
  readonly tag: string;
  readonly value: string;
}

/** A key or signature handed across the worker's wire, read as the ledger takes it.
 * @throws when its kind is not one the chain signs with. */
export const ledgerSigningKey = (k: SigningKeyLike): Ledger.SigningKey => {
  if (!isSignatureKind(k.tag)) throw new Error('this key is not of a kind the chain signs with, so nothing was built.');
  return { tag: k.tag, value: k.value };
};

export interface VaultBuilderDeps {
  readonly ledger: typeof Ledger;
  /** `@midnight-ntwrk/compact-runtime`'s `ContractState`, which the call builder reads. */
  readonly runtimeState: { deserialize(bytes: Uint8Array): unknown };
  /** Midnight.js's `createUnprovenDeployTxFromVerifierKeys` and `createUnprovenCallTxFromInitialStates`. */
  readonly contracts: ContractCalls;
  /** The vault's compiled contract, with its witnesses. */
  readonly compiled: unknown;
  /** The vault's compiled contract with the witnesses a payment out hands it. Absent where nothing pays out. */
  readonly compiledWith?: (witnesses: Witnesses<unknown>) => unknown;
  /** Hands out the vault circuits' verifying keys. */
  readonly zkConfig: unknown;
  /** Proves an unproven transaction. `circuit` names the one it calls, when it calls one. */
  readonly prove: (unproven: Provable, circuit?: string) => Promise<{ serialize(): Uint8Array }>;
  readonly network: NetworkName;
  readonly random?: (n: number) => Uint8Array;
  readonly now?: () => number;
}

export const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
export const fromHex = (h: string): Uint8Array => {
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(h.slice(2 * i, 2 * i + 2), 16);
  return out;
};
export { HEX64 };

/** Keys the call builder asks for, from randomness this function drops. */
export const throwawayKeys = (deps: Pick<VaultBuilderDeps, 'ledger' | 'random'>) => {
  const seed = (deps.random ?? ((n) => crypto.getRandomValues(new Uint8Array(n))))(32);
  const keys = deps.ledger.ZswapSecretKeys.fromSeed(seed);
  const out = { coinPublicKey: keys.coinPublicKey, encryptionPublicKey: keys.encryptionPublicKey };
  seed.fill(0);
  try {
    keys.clear?.();
  } catch {
    /* nothing to clear */
  }
  return out;
};

/** The vault's deploy, held until its handover by a fresh BIP-340 key made here, which the page is given only to sign
 * that handover. */
export async function buildVaultDeploy(
  deps: VaultBuilderDeps,
  input: { readonly account: string }
): Promise<{ vault: string; temporaryKey: SigningKeyLike; proven: Uint8Array }> {
  const account = input.account.toLowerCase();
  if (!HEX64.test(account)) throw new Error("a vault is pinned to its company's account address, and this is not one.");
  const random = deps.random ?? ((n: number) => crypto.getRandomValues(new Uint8Array(n)));
  const secret = random(32);
  const temporaryKey = deps.ledger.signingKeyFromBip340(secret);
  secret.fill(0);
  const keys = throwawayKeys(deps);
  const built = await deps.contracts.buildDeploy(
    deps.zkConfig,
    keys.coinPublicKey,
    { compiledContract: deps.compiled, args: [{ bytes: fromHex(account) }], signingKey: temporaryKey },
    keys.encryptionPublicKey,
    deps.network
  );
  const vault = String(built.public.contractAddress).toLowerCase();
  const proven = await deps.prove(built.private.unprovenTx);
  return { vault, temporaryKey: { tag: temporaryKey.tag, value: temporaryKey.value }, proven: proven.serialize() };
}

/** The vault's handover to the company's committee, signed by the temporary key alone; `counter` is the vault's
 * counter as the chain reports it, read just before. */
export async function buildCommitteeHandover(
  deps: VaultBuilderDeps,
  input: {
    readonly vault: string;
    readonly counter: bigint;
    readonly temporaryKey: SigningKeyLike;
    readonly to: Committee;
  }
): Promise<{ proven: Uint8Array }> {
  const L = deps.ledger;
  let update = committeeReplacement(L, { vault: input.vault, counter: input.counter, to: input.to });
  update = update.addSignature(0n, L.signData(ledgerSigningKey(input.temporaryKey), update.dataToSign));
  const ttl = new Date((deps.now ?? Date.now)() + INTENT_LIFETIME_MS);
  const unproven = L.Transaction.fromParts(
    deps.network,
    undefined,
    undefined,
    L.Intent.new(ttl).addMaintenanceUpdate(update)
  );
  const proven = await deps.prove(unproven);
  return { proven: proven.serialize() };
}

/** A deposit of the coin the device chose and filed, made with `sender` and the payer's placed `reference`, built on the
 * vault and the company's account as one block saw them, since the vault asks the account whether a signer has left. */
export async function buildDeposit(
  deps: VaultBuilderDeps,
  input: {
    readonly vault: string;
    readonly account: string;
    readonly coin: { readonly nonce: string; readonly token: string; readonly value: bigint };
    readonly sender: bigint;
    readonly reference: Uint8Array;
    readonly chain: PayoutChain;
  }
): Promise<{ proven: Uint8Array }> {
  const { nonce, token, value } = input.coin;
  if (!HEX64.test(nonce) || !HEX64.test(token) || value <= 0n || input.sender <= 0n) {
    throw new Error('this is not a coin a deposit can be made with, so nothing was built.');
  }
  const account = input.account.toLowerCase();
  if (!HEX64.test(account)) throw new Error("a deposit is checked against its company's account, and this is not one.");
  if (input.chain.parameters.length === 0) {
    throw new Error(
      "the chain's current ledger parameters were not handed over, so nothing was built or sent. " +
        'Read them with the vault at one block and pass them with its state.'
    );
  }
  return vaultCallWithTheAccount(deps, {
    vault: input.vault.toLowerCase(),
    account,
    circuitId: 'deposit',
    args: [{ nonce: fromHex(nonce), color: fromHex(token), value }, input.sender, input.reference],
    chain: input.chain
  });
}

/** A public deposit of one public token and amount, which makes no coin; what is built is read back before it is
 * proved, and anything but exactly this one call is refused. */
export async function buildPublicDeposit(
  deps: VaultBuilderDeps,
  input: {
    readonly vault: string;
    readonly token: string;
    readonly amount: bigint;
    readonly state: Uint8Array;
    readonly parameters: Uint8Array;
  }
): Promise<{ proven: Uint8Array }> {
  const vault = String(input.vault).toLowerCase();
  if (
    !HEX64.test(vault) ||
    !HEX64.test(input.token) ||
    typeof input.amount !== 'bigint' ||
    input.amount <= 0n ||
    input.amount >= 1n << 128n
  ) {
    throw new Error(
      'this is not a public deposit a vault can take, so nothing was built. No money moved. Reload the page and try again; if it happens again, the service needs attention.'
    );
  }
  if (!(input.parameters instanceof Uint8Array) || input.parameters.length === 0) {
    throw new Error(
      "the chain's current ledger parameters were not handed over, so nothing was built or sent. No money moved. Reload the page and try again; if it happens again, the service needs attention."
    );
  }
  const keys = throwawayKeys(deps);
  const built = await deps.contracts.buildCall(
    deps.zkConfig,
    {
      compiledContract: deps.compiled,
      circuitId: PUBLIC_DEPOSIT_ENTRY,
      contractAddress: vault,
      coinPublicKey: keys.coinPublicKey,
      /* A public deposit touches no private coin, so the builder is given no commitment tree to read. */
      network: deps.network,
      read: { contract: input.state, zswap: SPENDS_NO_COIN, parameters: input.parameters },
      args: [fromHex(input.token), input.amount]
    },
    keys.encryptionPublicKey
  );
  const refused = whyNotOnlyThisPublicDeposit(built.private.transaction, {
    vault,
    token: input.token,
    amount: input.amount
  });
  if (refused !== null)
    throw new Error(
      `${refused} Nothing was built. No money moved. Reload the page and try again; if it happens again, the service needs attention.`
    );
  const proven = await deps.prove(built.private.unprovenTx, PUBLIC_DEPOSIT_ENTRY);
  return { proven: proven.serialize() };
}

/** What the page says of a call that is not a public deposit into the vault, for each reason `readPublicDepositCall` gives. */
const WHY_NOT_A_PUBLIC_DEPOSIT: Readonly<Record<PublicDepositCallRefusal, string>> = {
  'not-the-call': "this does not call this vault's public deposit.",
  split:
    'this call is split across two parts of the transaction, so the chain could apply one part and refuse the other.',
  unread: 'what this call asks for could not be read.',
  'more-than-public': 'this call asks for more than public money.',
  'not-public': 'this call asks for money that is not a public token.',
  'not-one-token': 'this call does not ask for exactly the token and amount of this deposit.'
};

/** `null` only for a transaction that is one call, to this vault's public deposit, asking for exactly `amount` of
 * `token` in one part and nothing else; otherwise why not. */
export function whyNotOnlyThisPublicDeposit(
  tx: unknown,
  expect: { readonly vault: string; readonly token: string; readonly amount: bigint }
): string | null {
  if (
    typeof tx !== 'object' ||
    tx === null ||
    !('intents' in tx) ||
    !(tx.intents instanceof Map) ||
    tx.intents.size !== 1
  )
    return 'this is not one call to the vault.';
  if ('guaranteedOffer' in tx && tx.guaranteedOffer !== undefined && tx.guaranteedOffer !== null)
    return 'this would move private money as well.';
  if (
    'fallibleOffer' in tx &&
    tx.fallibleOffer !== undefined &&
    tx.fallibleOffer !== null &&
    !(tx.fallibleOffer instanceof Map && tx.fallibleOffer.size === 0)
  )
    return 'this would move private money as well.';
  const intent: unknown = [...tx.intents.values()][0];
  if (
    typeof intent !== 'object' ||
    intent === null ||
    !('actions' in intent) ||
    !Array.isArray(intent.actions) ||
    intent.actions.length !== 1
  )
    return 'this is not one call to the vault.';
  if (
    ('guaranteedUnshieldedOffer' in intent && (intent.guaranteedUnshieldedOffer ?? null) !== null) ||
    ('fallibleUnshieldedOffer' in intent && (intent.fallibleUnshieldedOffer ?? null) !== null)
  ) {
    return 'this already moves public money of its own.';
  }
  const deposit = readPublicDepositCall(intent.actions[0], expect.vault);
  if ('refused' in deposit) return WHY_NOT_A_PUBLIC_DEPOSIT[deposit.refused];
  if (deposit.colour !== expect.token.toLowerCase() || deposit.amount !== expect.amount) {
    return 'this call does not ask for exactly the token and amount of this deposit.';
  }
  return null;
}

export { hex as hexOfBytes };
export { PUBLIC_DEPOSIT_ENTRY };

/* ------------------------------------------------------------ a payment out */

export type { EventOnTheWire } from '../../../src/midnight/note-index.js';

/** The chain as one block saw it, each value its bytes. */
export interface PayoutChain {
  readonly blockHash: string;
  readonly vaultState: Uint8Array;
  readonly zswapState: Uint8Array;
  readonly parameters: Uint8Array;
  readonly accountState: Uint8Array;
}

/**
 * The vault's states at one block, and the company account read at that same block alone: what a vault call that
 * asks the account is built on.
 */
export const atTheBlock = (chain: PayoutChain, account: string) => ({
  read: { contract: chain.vaultState, zswap: chain.zswapState, parameters: chain.parameters },
  account: { address: account, state: chain.accountState, blockHash: chain.blockHash }
});

/** Whether these notes can make these payments, one at a time, by the walk every such question is answered by.
 * @throws for a payment it cannot read, which is a failure to ask and not an answer about the notes. */
export function paymentsFitNotes(input: {
  readonly notes: readonly NoteOnTheWire[];
  readonly payments: readonly { readonly token: string; readonly amount: string }[];
}): PaymentsFitAnswer {
  const payments = input.payments.map((p) => {
    if (!HEX64.test(p.token) || !DIGITS.test(p.amount)) {
      throw new Error('a payment names no token or amount a note could cover, so the notes were not walked.');
    }
    return { token: p.token as Hex, amount: BigInt(p.amount) };
  });
  return paymentsFitAnswer({ notes: input.notes.map(noteFromWire) }, payments);
}

/** One of the vault's calls, and the arguments its compiled circuit takes after the context. */
type VaultCircuit = keyof ImpureCircuits<unknown>;
export type ArgumentsOf<C extends VaultCircuit> =
  Parameters<ImpureCircuits<unknown>[C]> extends [unknown, ...infer A] ? A : never;

/** A call into the vault that itself calls the company's account, built and proved against both contracts as one
 * block saw them. */
export async function vaultCallWithTheAccount<C extends VaultCircuit>(
  deps: VaultBuilderDeps,
  call: {
    readonly vault: string;
    readonly account: string;
    readonly circuitId: C;
    readonly args: ArgumentsOf<C>;
    readonly chain: PayoutChain;
  }
): Promise<{ proven: Uint8Array }> {
  const keys = throwawayKeys(deps);
  const built = await deps.contracts.buildCall(
    deps.zkConfig,
    {
      compiledContract: deps.compiled,
      circuitId: call.circuitId,
      contractAddress: call.vault,
      coinPublicKey: keys.coinPublicKey,
      network: deps.network,
      ...atTheBlock(call.chain, call.account),
      args: call.args
    },
    keys.encryptionPublicKey
  );
  const proven = await deps.prove(built.private.unprovenTx, call.circuitId);
  return { proven: proven.serialize() };
}
export {
  buildAccountDeploy,
  buildVaultBornHeld,
  creationCarriedAgain,
  finishedCreation
} from './vault-creation-built.js';
