/** The real ledger the signers' devices run on in these tests, and the reads and keys they share. */
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import * as runtime from '@midnight-ntwrk/compact-runtime';
import * as L from '@midnightntwrk/ledger-v9';
import { identityFromWords } from 'midnight-identity';
import { companyLabelOf, readAccountAddress } from 'midnight-identity/profile/company-label';
import { parseAsk } from 'midnight-identity/profile/request';
import { unlockKeyFor } from 'midnight-identity/profile/unlock';
import { type Hex, newWrappingKeypair } from 'vaults-core/core/crypto.js';
import { UNLOCK_PURPOSE, UNLOCK_WINDOW_MS, unlockAsk } from 'vaults-core/core/wallet-unlock.js';
import { type WireRecord } from 'vaults-core/midnight/sealed-record-wire.js';
import { accountVerifierKeysIn } from 'vaults-core/midnight/verifier-keys.js';
import { theCompiledAccount } from 'vaults-core/testing/account-providers-a-test-hands.js';
import { nothingElse } from 'vaults-wallet/actions/a-company-reach.test-support';
import { pinnedIn } from 'vaults-wallet/actions/seats-the-words-make.test-support';
import { paymentsInAccountState } from 'vaults-wallet/chain/company-label-on-chain';
import {
  inFlightInMemory as inFlightRecordsInMemory,
  type KeptOnThisDevice,
  sealedOnThisDevice
} from 'vaults-web-shared/in-flight-on-this-device.js';
import { type DepositInFlight, type DepositsInFlight } from 'vaults-web-shared/private-deposit-in-flight.js';
import { type PaymentInFlight, type PaymentsInFlight } from 'vaults-web-shared/vault-payment-in-flight.js';

import * as accountModule from '../managed/contract/index.js';
import * as vaultModule from '../managed-vault/contract/index.js';
import { keysOnDisk, provingKeysHere } from './keys-on-disk.js';
import { COMPANY_LABEL } from './simulator.js';

export const COMPILED = await theCompiledAccount();

/** Deposits or payments on their way, kept for the length of one test, sealed as the page keeps them. */
const keptOnThisDevice = <T>(kind: 'deposit' | 'payment'): KeptOnThisDevice<T> =>
  sealedOnThisDevice<T>(
    inFlightRecordsInMemory(),
    { signerId: 'ada', wrappingSecret: newWrappingKeypair().secret },
    kind
  );
export const inFlightInMemory = (): DepositsInFlight => keptOnThisDevice<DepositInFlight>('deposit');
export const paymentsInFlight = (): PaymentsInFlight => keptOnThisDevice<PaymentInFlight>('payment');

export const NET = 'undeployed';
export const RECORDS: readonly WireRecord[] = ['pool', 'deposit-journal', 'payment-journal', 'nonce-secret'];
export const ACCOUNT_ID = 'acc_paying';
export const TOKEN = 'a7'.repeat(32) as Hex;
export const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');

export const asRuntime = (state: { serialize(): Uint8Array }) => runtime.ContractState.deserialize(state.serialize());
export const vaultLedgerOf = (state: { serialize(): Uint8Array }) => vaultModule.ledger(asRuntime(state).data);
export const accountLedgerOf = (state: { serialize(): Uint8Array }) => accountModule.ledger(asRuntime(state).data);
export const accountCircuits = accountModule.pureCircuits;

/** The label the account below carries, as its founding signer's wallet drew it. */
export const LABEL = companyLabelOf(COMPANY_LABEL);
/* The saved keys hold only the company's pin: the steps here are handed their reach of the company. */
/** The doors of a wallet step these cases never reach: reaching one fails the case by name. */
export const STEP_DOORS_NOT_REACHED = {
  show: nothingElse('showing the person a step'),
  confirm: nothingElse('asking the person to confirm'),
  releaseReadKeys: nothingElse('handing a page read keys'),
  sentByTheWallet: nothingElse('sending straight to the chain'),
  seenOnTheChain: nothingElse('waiting to be seen on the chain')
};

export const pinnedOnly = (account: string) => ({
  open: () => ({
    read: () => pinnedIn({ accounts: {} }, LABEL, account),
    metadata: nothingElse('reading the metadata of the keys'),
    seal: nothingElse('sealing the keys'),
    letGo: nothingElse('letting the keys go')
  }),
  keep: async () => {
    /* the pin is kept by the test, not here */
  }
});

export const releasedCompanyKey = (words: string, account: string): Uint8Array => {
  const ask = parseAsk(
    unlockAsk({
      name: 'Confidential Accounts',
      rdns: 'social.lemonade.confidential-accounts',
      purpose: UNLOCK_PURPOSE,
      nonce: 'derivation-has-no-conversation',
      expiresAt: UNLOCK_WINDOW_MS,
      company: LABEL,
      account: readAccountAddress(account)
    }),
    'https://payroll.example',
    0
  );
  if (ask.kind !== 'unlock') throw new Error('not an unlock');
  return unlockKeyFor(identityFromWords(words), ask);
};

/** Any transaction the chain takes: proven or not, bound or not. */
export type ChainTransaction = L.Transaction<L.Signaturish, L.Proofish, L.Bindingish>;

/** A transaction a helper hands over untyped, read as the ledger's own. */
export const aTransaction = (tx: unknown): ChainTransaction => {
  if (!(tx instanceof L.Transaction)) throw new Error('not a ledger transaction');
  return tx;
};

/** The name this chain files an unproven transaction under: a hash of its first identifier, the same way in and out. */
export const nameOf = (tx: ChainTransaction): string => {
  try {
    return String(tx.transactionHash());
  } catch {
    return createHash('sha256').update(String(tx.identifiers()[0])).digest('hex');
  }
};

/** The ledger's own state machine, one transaction per block, signatures checked, every block's events kept. */
export class Chain {
  state: L.LedgerState = L.LedgerState.blank(NET);
  everCreated = new Map<string, Set<string>>();
  /* The state each deploy left at its address, as an indexer answers for the deploy of a contract. */
  deploys = new Map<string, L.ContractState>();
  /* The whole chain as the block of each deploy left it, as an indexer answers for any contract at that block. */
  whenDeployed = new Map<string, L.LedgerState>();
  events = new Map<string, L.Event[]>();
  applied: { name: string; ok: boolean; error: string; tx: ChainTransaction }[] = [];
  apply(tx: ChainTransaction): { ok: boolean; error: string } {
    const s = new L.WellFormedStrictness();
    s.enforceBalancing = false;
    s.verifyNativeProofs = false;
    s.verifyContractProofs = false;
    s.enforceLimits = false;
    s.verifySignatures = true;
    const now = new Date();
    const t = BigInt(Math.floor(now.getTime() / 1000));
    const [next, result] = this.state.apply(
      tx.wellFormed(this.state, s, now),
      new L.TransactionContext(this.state, {
        secondsSinceEpoch: t,
        secondsSinceEpochErr: 30,
        parentBlockHash: '00'.repeat(32),
        lastBlockTime: t - 6n
      })
    );
    const ok = result.type === 'success';
    const name = nameOf(tx);
    if (ok) {
      for (const intent of tx.intents?.values() ?? []) {
        for (const action of intent.actions ?? []) {
          if ('initialState' in action && action.address !== undefined) {
            this.deploys.set(String(action.address).toLowerCase(), action.initialState);
            this.whenDeployed.set(String(action.address).toLowerCase(), next);
          }
        }
      }
      /* Each transaction is its own block, so the commitment tree's root is one a later spend may prove against. */
      this.state = next.postBlockUpdate(now);
      this.events.set(name, [...result.events]);
      for (const offer of [tx.guaranteedOffer, ...(tx.fallibleOffer ? [...tx.fallibleOffer.values()] : [])]) {
        for (const out of offer?.outputs ?? []) {
          if (out.contractAddress === undefined) continue;
          const k = String(out.contractAddress).toLowerCase();
          this.everCreated.set(k, (this.everCreated.get(k) ?? new Set()).add(String(out.commitment).toLowerCase()));
        }
      }
    }
    this.applied.push({ name, ok, error: String(result.error ?? ''), tx });
    return { ok, error: String(result.error ?? '') };
  }
  contract(address: string): L.ContractState | null {
    try {
      return this.state.index(address) ?? null;
    } catch {
      return null;
    }
  }
  /** The contract at `address`, which a step here has already put on the chain. */
  held(address: string): L.ContractState {
    const c = this.contract(address);
    if (c === null) throw new Error(`the chain holds no contract at ${address}`);
    return c;
  }
}

/** What the person's own wallet reads of the account's payments: the wallet's own reader, over the account. */
export const paymentsReadOn = (chain: Chain, company: string) => {
  const fields = accountLedgerOf(chain.held(company));
  return (entries: readonly string[]) => paymentsInAccountState(fields, entries);
};

/** An event's details as the indexer serves them, each part only where the event carries it. */
export const detailsOf = (c: L.EventDetails) => ({
  tag: String(c.tag),
  ...('commitment' in c && c.commitment !== undefined ? { commitment: String(c.commitment) } : {}),
  ...('contract' in c && c.contract !== undefined ? { contract: String(c.contract) } : {}),
  ...('mtIndex' in c && c.mtIndex !== undefined ? { mtIndex: c.mtIndex } : {})
});

export const accountKeys = accountVerifierKeysIn(fileURLToPath(new URL('../..', import.meta.url)));

/* Only a full compile makes the verifier keys, so the general checks skip this file by name and the key-building job runs it. */
/* Every circuit of the account and of the vault has its verifier key on disk, and each is the key this build compiled. */
const KEYS = keysOnDisk();
const KEYS_ON_DISK = provingKeysHere();
if (!KEYS_ON_DISK) {
  console.log(
    `  NOT CHECKED HERE: a private payment was not made out of a company vault through the routes the page calls, because ${KEYS.why}`
  );
}
