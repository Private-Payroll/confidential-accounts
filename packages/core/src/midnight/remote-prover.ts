/** Proof providers that hand a remote prover only what carries no secret, or only a vault's payments. */
import type { ProofProvider, PublicDataProvider, UnprovenTx } from '@midnightntwrk/midnight-js-types';

import { RefusedBecause } from '../core/refused-because.js';
import { nameOf } from './account-deploy.js';
import { contractStateAt } from './contract-state-at.js';
import { ACCOUNT_CIRCUIT_TABLE } from './deferral.js';
import { VAULT_CIRCUIT_TABLE } from './vault-contract.js';

/** The entry points deployed at a contract's address, or null when nothing is deployed there. */
export type EntryPointsAt = (address: string) => Promise<readonly string[] | null>;

/** The entry points the chain holds at an address, as `publicData` serves its state. */
export const entryPointsAtFrom =
  (publicData: Pick<PublicDataProvider, 'queryContractState'>): EntryPointsAt =>
  async (address) =>
    (await contractStateAt(publicData, address))?.operations().map(nameOf) ?? null;

const TABLES: readonly Readonly<Record<string, { readonly carriesASecret: boolean }>>[] = [
  ACCOUNT_CIRCUIT_TABLE,
  VAULT_CIRCUIT_TABLE
];

/* A contract is the account or a vault when each of its entry points is one of that contract's circuits. */
const tableOf = (entryPoints: readonly string[] | null) => {
  const fits = TABLES.filter(
    (table) => entryPoints !== null && entryPoints.length > 0 && entryPoints.every((e) => Object.hasOwn(table, e))
  );
  return fits.length === 1 ? fits[0] : undefined;
};

/** A transaction refused before any prover saw it: a part of it may be proved only on the device that holds its secrets. */
export class SecretProvedOnlyOnTheDevice extends RefusedBecause {
  constructor(readonly parts: readonly string[]) {
    super(
      `${parts.join(', ')} may be proved only on the device of the person who asked, and was not sent to the prover.`,
      'Nothing was proved or sent.'
    );
    this.name = 'SecretProvedOnlyOnTheDevice';
  }
}

interface ContractCalled {
  readonly address: string;
  readonly circuit: string;
}

/** What a transaction not yet proved holds, by what each part would show whoever proves it. */
interface PartsToProve {
  readonly intents: number;
  readonly calls: readonly ContractCalled[];
  /** Whether a contract is deployed or updated. */
  readonly contractChanged: boolean;
  readonly dust: boolean;
  /** Whether a public coin is spent; paying one out spends none. */
  readonly publicCoinSpent: boolean;
  /** The contract that owns each private coin spent, undefined for a person's own. */
  readonly coinsSpentBy: readonly (string | undefined)[];
  /** The same for each private coin made and spent within the transaction. */
  readonly transientsOf: readonly (string | undefined)[];
}

const partsOf = async (unprovenTx: UnprovenTx): Promise<PartsToProve> => {
  const { Transaction } = await import('@midnightntwrk/ledger-v9');
  const tx = unprovenTx.deserialize({ v9: Transaction });
  const intents = [...(tx.intents?.values() ?? [])];
  const actions = intents.flatMap((intent) => intent.actions);
  const offers = [tx.guaranteedOffer, ...(tx.fallibleOffer?.values() ?? [])].filter((offer) => offer !== undefined);
  return {
    intents: intents.length,
    calls: actions.flatMap((action) =>
      'entryPoint' in action ? [{ address: action.address, circuit: nameOf(action.entryPoint) }] : []
    ),
    contractChanged: actions.some((action) => !('entryPoint' in action)),
    dust: intents.some(
      ({ dustActions }) => dustActions !== undefined && dustActions.spends.length + dustActions.registrations.length > 0
    ),
    publicCoinSpent: intents.some((intent) =>
      [intent.guaranteedUnshieldedOffer, intent.fallibleUnshieldedOffer].some((o) => (o?.inputs.length ?? 0) > 0)
    ),
    coinsSpentBy: offers.flatMap((offer) => offer.inputs.map((coin) => coin.contractAddress)),
    transientsOf: offers.flatMap((offer) => offer.transients.map((coin) => coin.contractAddress))
  };
};

const FEE_PART = "the network fee's own part";
const PERSONS_COIN = "a person's own coin";

/** `remote`, asked only for a transaction in which `refusedIn` names no part. */
const askedOnlyWhen = (
  remote: ProofProvider,
  refusedIn: (parts: PartsToProve) => readonly string[] | Promise<readonly string[]>
): ProofProvider => ({
  supportedEras: remote.supportedEras,
  async proveTx(unprovenTx, proveTxConfig) {
    const refused = await refusedIn(await partsOf(unprovenTx));
    if (refused.length > 0) throw new SecretProvedOnlyOnTheDevice([...new Set(refused)].sort());
    return remote.proveTx(unprovenTx, proveTxConfig);
  }
});

/**
 * `remote`, asked only for calls whose contract, read at its address, is the account or a vault whose row for the
 * circuit keeps nothing, with no fee and no person's coin beside them; a contract that cannot be read is refused.
 * @throws SecretProvedOnlyOnTheDevice from `proveTx`, naming each part that may carry a secret.
 */
export const remoteProverOfNoSecret = (remote: ProofProvider, entryPointsAt: EntryPointsAt): ProofProvider =>
  askedOnlyWhen(remote, async ({ calls, dust, coinsSpentBy, transientsOf }) => {
    const read = new Map<string, Promise<readonly string[] | null>>();
    const readOnce = (address: string) => {
      const at =
        read.get(address) ??
        entryPointsAt(address).catch(() => {
          /* unread: refused below as one that may carry a secret */
          return null;
        });
      read.set(address, at);
      return at;
    };
    const carried: string[] = [];
    for (const { address, circuit } of calls) {
      if (tableOf(await readOnce(address))?.[circuit]?.carriesASecret !== false) carried.push(circuit);
    }
    if (dust) carried.push(FEE_PART);
    if ([...coinsSpentBy, ...transientsOf].includes(undefined)) carried.push(PERSONS_COIN);
    return carried;
  });

/** Each circuit of the vault that pays, with the account's steps it calls: every contract call a payment holds. */
export const PAYMENTS: ReadonlyMap<string, readonly string[]> = new Map(
  Object.entries(VAULT_CIRCUIT_TABLE).flatMap(([circuit, row]) => (row.pays ? [[circuit, row.calls] as const] : []))
);

/** The calls that are not one payment from `vault` and exactly the steps of `account` it calls. */
const callsBesideOnePayment = (
  calls: readonly ContractCalled[],
  { vault, account }: { readonly vault: string; readonly account: string }
): readonly string[] => {
  const payment = calls.find((call) => call.address === vault && PAYMENTS.has(call.circuit));
  const steps = payment === undefined ? undefined : PAYMENTS.get(payment.circuit);
  if (payment === undefined || steps === undefined)
    return calls.length === 0 ? ['a transaction that pays nobody'] : calls.map((call) => call.circuit);
  const beside = calls.filter((call) => call !== payment);
  const others = beside.filter((call) => call.address !== account || !steps.includes(call.circuit));
  if (others.length > 0) return others.map((call) => call.circuit);
  const inFull = beside.length === steps.length && steps.every((step) => beside.some((call) => call.circuit === step));
  return inFull ? [] : [payment.circuit];
};

/**
 * `remote`, asked only for one payment out of `vault`: its one paying call, the steps of `account` that call makes, and
 * spent coins the vault itself owns. The coins it makes are not judged: they show whom it pays and hold no key.
 * @throws SecretProvedOnlyOnTheDevice from `proveTx`, naming each part that is not the payment's.
 */
export const remoteProverOfPayments = (
  remote: ProofProvider,
  company: { readonly vault: string; readonly account: string }
): ProofProvider => {
  /* The ledger spells an address in small letters. */
  const at = { vault: company.vault.toLowerCase(), account: company.account.toLowerCase() };
  return askedOnlyWhen(remote, (parts) => [
    ...callsBesideOnePayment(parts.calls, at),
    ...(parts.contractChanged ? ['a deploy or an update of a contract'] : []),
    ...(parts.intents === 1 ? [] : ['more than one set of calls']),
    ...(parts.dust ? [FEE_PART] : []),
    ...(parts.publicCoinSpent ? ['a public coin of a person'] : []),
    ...parts.coinsSpentBy.flatMap((owner) =>
      owner === at.vault ? [] : [owner === undefined ? PERSONS_COIN : "another contract's coin"]
    ),
    ...(parts.transientsOf.length === 0 ? [] : ['a coin made and spent at once'])
  ]);
};
