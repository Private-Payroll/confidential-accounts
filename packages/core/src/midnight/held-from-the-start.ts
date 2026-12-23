/** Assembles a contract's state at deploy, held by the keys given from its first transaction, for a device and the service. */
import type * as CompactRuntime from '@midnight-ntwrk/compact-runtime';
import type * as Ledger from '@midnightntwrk/ledger-v9';
import type { ZKConfigProvider } from '@midnightntwrk/midnight-js-types';

import { requireBuildableAuthority } from './authority-replacement.js';
import type { ContractCalls } from './contract-calls.js';
import type { TaggedKey } from './partial-contract.js';
import { isSignatureKind } from './signature-kind.js';

/** The ledger and the contract runtime are handed in, so importing this file starts no WebAssembly. */
export interface HeldStateDeps {
  readonly ledger: typeof Ledger;
  readonly runtimeState: typeof CompactRuntime.ContractState;
  /** The deploy builder (`contractCallsOf`): Midnight.js's deploy, with the ledger's and the runtime's readings of it. */
  readonly contracts: Pick<ContractCalls, 'buildDeploy'>;
  /** The network the deploy is built for, by name. */
  readonly network: string;
  readonly random?: (n: number) => Uint8Array;
}

export interface Holders {
  readonly committee: readonly TaggedKey[];
  readonly threshold: number;
}

const noKeys: readonly [] = [];

/** No one: no keys at threshold one. The protected member makes `NO_OWNER` below the only value of this type. */
class HeldByNoOne {
  declare protected readonly madeHere: true;
  readonly committee: readonly [] = Object.freeze(noKeys);
  readonly threshold = 1 as const;
}
export type NoOwner = HeldByNoOne;

/**
 * The holders of a contract no one may ever maintain: the authority the chain itself starts a contract with, which no
 * update can satisfy. A threshold of nothing would let anyone change the contract's rules.
 */
export const NO_OWNER: NoOwner = new HeldByNoOne();
Object.freeze(NO_OWNER);

/* `requireBuildableAuthority` has refused every key a wallet does not derive; this reads the kind as the ledger's own type. */
const ledgerKey = ({ tag, value }: TaggedKey): Ledger.SignatureVerifyingKey => {
  if (!isSignatureKind(tag))
    throw new Error('this key is not of a kind the chain checks signatures with. Nothing was built.');
  return { tag, value };
};

/** The keys and threshold to build: no keys only from `NO_OWNER` itself, and every other holders by the product's rule. */
const buildableHolders = (given: Holders | NoOwner): { committee: TaggedKey[]; threshold: number } => {
  const deliberate = given === NO_OWNER;
  if (deliberate && (NO_OWNER.committee.length !== 0 || NO_OWNER.threshold !== 1)) {
    throw new Error(
      'a contract no one maintains is held by no keys at threshold exactly one, and this is not that. Nothing was built.'
    );
  }
  return requireBuildableAuthority(given.committee, given.threshold, { emptyCommitteeIsDeliberate: deliberate });
};

/**
 * The contract's state as its deploy carries it: the constructor's own data, exactly the circuits named, and the holders
 * given, at counter 0. The service assembles the same state to compare a deploy with, byte for byte.
 *
 * @throws for holders `requireBuildableAuthority` refuses, a constructor that made coins, or a circuit with no key here
 */
export async function heldStateFromTheStart(
  deps: HeldStateDeps,
  input: {
    readonly compiled: unknown;
    /** Hands out this build's verifying key for each circuit. */
    readonly zkConfig: ZKConfigProvider<string>;
    readonly args: readonly unknown[];
    readonly circuits: readonly string[];
    readonly holders: Holders | NoOwner;
  }
): Promise<Ledger.ContractState> {
  const L = deps.ledger;
  const holders = buildableHolders(input.holders);
  /* Coin keys the constructor's runtime asks for, made from randomness this function drops. A constructor that
   * made a coin is refused below, so nothing is ever sent to them. */
  const seed = (deps.random ?? ((n) => crypto.getRandomValues(new Uint8Array(n))))(32);
  const keys = L.ZswapSecretKeys.fromSeed(seed);
  seed.fill(0);
  const built = await deps.contracts.buildDeploy(
    input.zkConfig,
    keys.coinPublicKey,
    { compiledContract: input.compiled, args: [...input.args] },
    keys.encryptionPublicKey,
    deps.network
  );
  try {
    keys.clear?.();
  } catch {
    /* nothing to clear */
  }
  const unproven = built.private.transaction;
  if ((built.private.newCoins?.length ?? 0) > 0 || unproven.guaranteedOffer || unproven.fallibleOffer) {
    throw new Error("the contract's constructor made coins, and a deploy built here carries none. Nothing was built.");
  }
  const full = built.public.initialContractState;
  const state = new deps.runtimeState();
  state.data = full.data;
  for (const name of input.circuits) {
    const op = full.operation(name);
    if (!op || !op.verifierKey) {
      throw new Error(
        `circuit "${name}" has no verifying key in this build, so the contract cannot be deployed. Nothing was built.`
      );
    }
    state.setOperation(name, op);
  }
  const onLedger = L.ContractState.deserialize(state.serialize());
  onLedger.maintenanceAuthority = new L.ContractMaintenanceAuthority(
    holders.committee.map(ledgerKey),
    holders.threshold,
    0n
  );
  return onLedger;
}
