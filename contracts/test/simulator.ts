/**
 * Runs the account contract's compiled circuits in process against a real ledger state: every assert runs, no proof is made.
 * Each call gets a fresh circuit context, and the ledger, private and Zswap states carry from one call to the next.
 */
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
  type CallProofData,
  type ChargedState,
  type CircuitContext,
  type CircuitResults,
  ContractOperation,
  ContractState,
  createCircuitContext,
  createConstructorContext,
  type CrossContractInputs,
  type Effects,
  type EncodedZswapLocalState,
  sampleContractAddress
} from '@midnight-ntwrk/compact-runtime';
import * as LedgerV9 from '@midnightntwrk/ledger-v9';
import { assetIdBytes } from 'vaults-core/core/assets.js';
import { fromHex, toHex } from 'vaults-core/core/crypto.js';
import type { SignerRole } from 'vaults-core/core/roles.js';
import { scopeOfRole, seatRightsRecordOf } from 'vaults-core/core/seat-rights.js';
import { anchorHeadOf } from 'vaults-core/midnight/account-reads.js';
import { contractCallsOf } from 'vaults-core/midnight/contract-call-built.js';
import { accountModuleFor, crossContractInputsFor } from 'vaults-core/midnight/contract-modules.js';
import { CREATION_STEPS, creationStepOf, DEPLOYED_CIRCUITS, PLUGIN_CIRCUITS } from 'vaults-core/midnight/deferral.js';
import { heldStateFromTheStart } from 'vaults-core/midnight/held-from-the-start.js';
import {
  bytesOfCells,
  cellsOf,
  maybeCellsOf,
  SEALED_KEY_BYTES,
  SEALING_KEY_BYTES,
  sealingKeyPairOf
} from 'vaults-core/midnight/on-chain-seal.js';
import {
  buildPayoutTree,
  type PayoutLeafInput,
  type PayoutTree,
  rootOfLeaves,
  type SumStep
} from 'vaults-core/midnight/payout-tree.js';
import { transactionSettingsFor } from 'vaults-core/midnight/providers.js';
import { retryArgsOf, type RetryOfALeg } from 'vaults-core/midnight/spending-policy-record.js';
import { accountVerifierKeysIn } from 'vaults-core/midnight/verifier-keys.js';
import { OTHER_TEST_TOKEN, TEST_TOKEN } from 'vaults-core/testing/assets.js';
import { signerHalfOf, signerMaterialOf } from 'vaults-web-shared/private-state.js';

import {
  Contract,
  type ImpureCircuits,
  type Ledger,
  ledger,
  pureCircuits,
  type RunState,
  type RunTerms,
  VaultChange
} from '../managed/contract/index.js';
import {
  type AccountPrivateState,
  ALL_VAULTS,
  type InvitedAddress,
  NO_VAULT,
  type SignerPath,
  witnesses
} from '../src/witnesses.js';

/** Thirty-two zero bytes: no commitment produces them, so they name no proposal; also `propose`'s unread root off a run. */
export const ZERO_32 = new Uint8Array(32);

/** The label every simulated company is created with unless a test names another. */
export const COMPANY_LABEL = Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + 3) & 0xff);

/** The first pay key every simulated company is founded with, and its commitment. */
/** Shaped as every pay key is: its last byte zero, so it is one field element and a later key can carry it. */
export const PAY_RECORD_KEY = Uint8Array.from({ length: 32 }, (_, i) => (i === 31 ? 0 : (i * 13 + 1) & 0xff));
/** What signers approve to retire `vault`: a vault change of kind retire, naming nothing. */
export const retirePayloadOf = (vault: Uint8Array): Uint8Array =>
  pureCircuits.vaultChangePayload(VaultChange.retire, vault, new Uint8Array(32));

export const FIRST_PAY_KEY_COMMITMENT = pureCircuits.payKeyCommitmentOf(PAY_RECORD_KEY);

/** The sealing key an invitee publishes as it takes its seat, unless a test hands it another. */
export const AN_INVITEES_SEALING_KEY = sealingKeyPairOf(new Uint8Array(32).fill(0x5e)).publicKey;

const bytes = (seed: number): Uint8Array => {
  // Deterministic, so a failing test fails the same way twice.
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = (seed * 31 + i * 7) % 256;
  return out;
};

/** A device's leaf with no account to ask: the founding leaf is made on the device before the constructor takes it. */
export const leafOfDevice = (state: AccountPrivateState): Uint8Array =>
  pureCircuits.signerLeaf(pureCircuits.signerPublicKey(state.secretKey), state.blinding, state.scope);

const testBytes = (label: string, of: Uint8Array): Uint8Array =>
  Uint8Array.from(createHash('sha256').update(label).update(of).digest());

/** The wallet address a test device is invited at, worked out from its seat key so each device has its own, always. */
export const invitedAddressFor = (state: AccountPrivateState): InvitedAddress => ({
  coinSecretKey: testBytes('a test wallet coin secret key', state.secretKey),
  addressSalt: testBytes('a test invitation address salt', state.secretKey)
});

/** The commitment a seating proposal names for an invited address, as an inviter makes it from the address. */
export const invitedAddressCommitmentOf = (invite: InvitedAddress): Uint8Array =>
  pureCircuits.inviteAddressOf(pureCircuits.coinPublicKeyOf(invite.coinSecretKey), invite.addressSalt);

/**
 * What the signers approve to seat `who` at their invited address, with `who`'s own rights, and the threshold
 * the seat sets once it is taken: 0, the default, keeps the threshold in force.
 */
export const invitePayloadFor = (
  who: AccountPrivateState,
  invite: InvitedAddress = invitedAddressFor(who),
  newThreshold = 0n
): Uint8Array => pureCircuits.signerInvitePayload(invitedAddressCommitmentOf(invite), who.scope, newThreshold);

/** The retirement digest a removal in these tests carries, where the test does not name its own. */
export const A_RETIREMENT = new Uint8Array(32).fill(0x2e);

/** What the signers approve to remove the signer whose leaf is `leaf` and keep the threshold in force. */
export const removalPayloadFor = (leaf: Uint8Array, retirement: Uint8Array = A_RETIREMENT): Uint8Array =>
  pureCircuits.removeAndSetThresholdPayload(leaf, 0n, retirement);

/** A token's 32 bytes from its 64 lower-case hex characters; anything else is refused, as `assetIdBytes` refuses it. */
export const tokenBytes = (token: string): Uint8Array => assetIdBytes(token);

/** The default token for tests that are not about tokens: the fixture token with both forms. Two decimals. */
export const TEST_TOKEN_BYTES = tokenBytes(TEST_TOKEN);
/** A second fixture token, for a test that needs two. */
export const OTHER_TEST_TOKEN_BYTES = tokenBytes(OTHER_TEST_TOKEN);

/** What each payee of a test run is paid, unless the test names amounts. */
export const TEST_AMOUNT = 100n;

/** A run's sum tree over `payments` through the product's own builder, at `TEST_AMOUNT` each in the fixture token unless named. */
export const payoutTreeOf = (
  payments: PayoutLeafInput[],
  amounts: bigint[] = payments.map(() => TEST_AMOUNT),
  asset: Uint8Array = TEST_TOKEN_BYTES
): PayoutTree => buildPayoutTree(payments, amounts, toHex(asset));

/** The root over `leaves` at `amounts` in `asset`, with `payoutTreeOf`'s defaults. */
export const rootOfTestLeaves = (
  leaves: string[],
  amounts: bigint[] = leaves.map(() => TEST_AMOUNT),
  asset: Uint8Array = TEST_TOKEN_BYTES
): string => rootOfLeaves(leaves, amounts, toHex(asset));

/** What a payment of payee `i` hands the account beside its leaf: the amount, the token and the path. */
export const sumArgsOf = (tree: PayoutTree, i: number) => ({
  amount: tree.amounts[i]!,
  asset: Uint8Array.from(Buffer.from(tree.asset, 'hex')),
  path: tree.pathFor(i)
});

/**
 * The run a vault hands its account when it pays payee `i` of `tree`, or makes a change under it. No amount: the vault
 * passes the amount it actually sends.
 */
export const vaultRunOf = (a: {
  proposal: Uint8Array;
  vault: Uint8Array;
  tree: PayoutTree;
  i: number;
  opensAt: bigint;
  closesAt: bigint;
  salt: Uint8Array;
  nonce: Uint8Array | string;
  required?: bigint;
}) => ({
  terms: {
    proposal: a.proposal,
    runVault: a.vault,
    root: Uint8Array.from(Buffer.from(a.tree.root, 'hex')),
    payees: a.tree.payees,
    opensAt: a.opensAt,
    closesAt: a.closesAt,
    required: a.required ?? 0n,
    salt: a.salt
  },
  nonce: typeof a.nonce === 'string' ? Uint8Array.from(Buffer.from(a.nonce, 'hex')) : a.nonce,
  asset: Uint8Array.from(Buffer.from(a.tree.asset, 'hex')),
  path: a.tree.pathFor(a.i)
});

/** The account's refusal of a payment that is not a leaf of the approved run; asserted whole, so no other refusal passes for it. */
export const NOT_IN_THE_APPROVED_RUN =
  'that payee is not in the approved run, at that amount and in that currency, from that vault';

/**
 * One signer's device. With `viewSeed` 0 it holds the company's epoch-0 pay key and the asset blinding derived from it;
 * another `viewSeed` plays a caller who holds neither.
 */
export const privateStateFor = (
  seed: number,
  viewSeed = 0,
  asset: Uint8Array = TEST_TOKEN_BYTES
): AccountPrivateState => ({
  secretKey: bytes(seed),
  blinding: bytes(seed + 400),
  scope: ALL_VAULTS,
  assetBlinding: viewSeed === 0 ? pureCircuits.assetBlindingOf(PAY_RECORD_KEY) : bytes(viewSeed + 800),
  payKeys: viewSeed === 0 ? { '0': PAY_RECORD_KEY } : {},
  assetId: asset,
  proposalSalt: bytes(seed + 300),
  changeAmount: 0n,
  changeBatchDigest: bytes(seed + 500),
  pinnedPath: null,
  pinAnyLeaf: false
});

/** A device seated at `role` on `vaults`, its private state composed from its saved seat as every wallet act composes it. */
export const seatedAs = (seed: number, role: SignerRole, vaults?: Uint8Array[]): AccountPrivateState => {
  const base = privateStateFor(seed);
  const named = vaults?.map((v) => toHex(v));
  const record = seatRightsRecordOf(role, named);
  const material = signerMaterialOf({
    signingSecret: toHex(base.secretKey),
    blinding: toHex(base.blinding),
    scope: scopeOfRole(role, named),
    ...(record === null ? {} : { rights: record })
  });
  return { ...base, ...signerHalfOf(material) };
};

/** A change as a proposer's device holds it; the executing device needs the same `salt`, or it names another proposal. */
export interface Change {
  /** Which asset moves. Part of what the signers approve. */
  asset: Uint8Array;
  amount: bigint;
  batch: Uint8Array;
  salt: Uint8Array;
}

export const change = (amount: bigint, seed = 9, asset: Uint8Array = TEST_TOKEN_BYTES): Change => ({
  asset,
  amount,
  batch: bytes(seed + 600),
  salt: bytes(seed + 700)
});

/** This build's account verifier keys, read once from contracts/managed/keys. */
const ACCOUNT_VERIFIER_KEYS = accountVerifierKeysIn(fileURLToPath(new URL('../..', import.meta.url)));

/** The record anchor's head an account state holds, as a device passes it when it raises. */
export const raiseHeadOf = (state: { serialize(): Uint8Array }): Uint8Array =>
  fromHex(
    anchorHeadOf(ledger(ContractState.deserialize(state.serialize()).data).signerRoles, pureCircuits.anchorKey())
  );

/** The company account's deploy, held as the product holds one by a founding committee key at threshold one, with every
 * creation step's circuit and no plug-in, as the chain holds an account before its super admins insert them. */
export async function accountDeployOf(founder: AccountPrivateState): Promise<LedgerV9.ContractDeploy> {
  const [midnightContracts, midnightTypes, { CompiledContract }, { NodeZkConfigProvider }] = await Promise.all([
    import('@midnightntwrk/midnight-js-contracts'),
    import('@midnightntwrk/midnight-js-types'),
    import('@midnightntwrk/compact-js'),
    import('@midnightntwrk/midnight-js-node-zk-config-provider')
  ]);
  const state = await heldStateFromTheStart(
    {
      ledger: LedgerV9,
      runtimeState: ContractState,
      network: 'undeployed',
      contracts: contractCallsOf({
        contracts: midnightContracts,
        types: midnightTypes,
        ledger: LedgerV9,
        ContractState,
        settingsFor: transactionSettingsFor,
        accountModuleFor
      })
    },
    {
      compiled: CompiledContract.make('ConfidentialAccount', Contract).pipe(CompiledContract.withWitnesses(witnesses)),
      zkConfig: new NodeZkConfigProvider(fileURLToPath(new URL('../managed', import.meta.url))),
      args: [leafOfDevice(founder), COMPANY_LABEL, FIRST_PAY_KEY_COMMITMENT],
      circuits: DEPLOYED_CIRCUITS,
      holders: { committee: [LedgerV9.signatureVerifyingKey(LedgerV9.sampleSigningKey())], threshold: 1 }
    }
  );
  return new LedgerV9.ContractDeploy(state);
}
/** A compiled account circuit's arguments after its context. */
type CallArguments<K extends keyof ImpureCircuits<AccountPrivateState>> =
  Parameters<ImpureCircuits<AccountPrivateState>[K]> extends [unknown, ...infer A] ? A : never;

/** A vault-only call's run, payee and caller, as a test names them. */
export interface VaultCallArgs {
  proposal: Uint8Array;
  vault: Uint8Array;
  payingVault?: Uint8Array;
  /** The contract making the call: the paying vault unless named; null for a person's own call. */
  caller?: Uint8Array | null;
  root: Uint8Array;
  payees: bigint;
  from: bigint;
  until: bigint;
  required?: bigint;
  salt: Uint8Array;
  details: Uint8Array;
  nonce: Uint8Array;
  asset: Uint8Array;
  path: SumStep[];
}

/** A run's terms as the account takes them. */
export const termsOf = (a: {
  proposal: Uint8Array;
  vault: Uint8Array;
  root: Uint8Array;
  payees: bigint;
  from: bigint;
  until: bigint;
  required?: bigint;
  salt: Uint8Array;
}): RunTerms => ({
  proposal: a.proposal,
  runVault: a.vault,
  root: a.root,
  payees: a.payees,
  opensAt: a.from,
  closesAt: a.until,
  required: a.required ?? 0n,
  salt: a.salt
});

const callerOf = (a: VaultCallArgs): Uint8Array | undefined =>
  a.caller === null ? undefined : (a.caller ?? a.payingVault ?? a.vault);

export class AccountSimulator {
  readonly contract: Contract<AccountPrivateState>;
  readonly address: string;

  private contractState: ChargedState;
  /** The ContractState the constructor produced, kept for cross-contract calls. */
  private readonly initialContractState: ContractState;
  private privateState: AccountPrivateState;
  private zswap: EncodedZswapLocalState | undefined;
  /** How many steps of the company's creation have landed, the deploy counted as the first; every one unless a test says. */
  private stepsLanded: number = CREATION_STEPS.length;
  /** Whether the company's super admins have inserted the plug-ins; none until a test turns them on. */
  private pluginsOn = false;

  private constructor(
    contract: Contract<AccountPrivateState>,
    address: string,
    contractState: ContractState,
    privateState: AccountPrivateState,
    zswap: EncodedZswapLocalState
  ) {
    this.contract = contract;
    this.address = address;
    this.initialContractState = contractState;
    this.contractState = contractState.data;
    this.privateState = privateState;
    this.zswap = zswap;
  }

  /**
   * A new account, one seat at one approval, acting as `founder`. `foundingLeaf` is what is seated: pass another
   * device's leaf and the deploying device is not a signer. `address` is where it runs, a fresh one unless named.
   */
  static async create(
    founder: AccountPrivateState,
    foundingLeaf: Uint8Array = leafOfDevice(founder),
    companyLabel: Uint8Array = COMPANY_LABEL,
    firstPayKeyCommitment: Uint8Array = FIRST_PAY_KEY_COMMITMENT,
    address: string = sampleContractAddress()
  ): Promise<AccountSimulator> {
    const contract = new Contract<AccountPrivateState>(witnesses);
    const { currentPrivateState, currentContractState, currentZswapLocalState } = await contract.initialState(
      createConstructorContext(founder, '0'.repeat(64)),
      foundingLeaf,
      companyLabel,
      firstPayKeyCommitment
    );
    return new AccountSimulator(contract, address, currentContractState, currentPrivateState, currentZswapLocalState);
  }

  /**
   * An account with `devices` seated through approved invitations and the threshold raised last, as a founder must:
   * the contract refuses a threshold above the seat count. Acts as `devices[0]`, who founds it, at `address` if named.
   */
  static async liveAccount(
    devices: AccountPrivateState[],
    threshold = BigInt(devices.length),
    address?: string
  ): Promise<AccountSimulator> {
    if (devices.length < 1) throw new Error('an account needs a founding signer');
    if (threshold < 1n || threshold > BigInt(devices.length)) {
      throw new Error(
        `a threshold of ${threshold} is not reachable with ${devices.length} signer(s): ` +
          'the contract refuses a threshold above the seat count'
      );
    }
    const sim = await AccountSimulator.create(devices[0]!, undefined, undefined, undefined, address);
    for (let i = 1; i < devices.length; i++) {
      await sim.seatSigner(devices[i]!, devices.slice(0, i), 300 + i);
    }
    if (threshold > 1n) await sim.raiseThreshold(threshold, devices, 380);
    sim.as(devices[0]!);
    return sim;
  }

  /**
   * Seats `who` by an invitation the first of `approvers` raises and the rest approve; `who` carries the raise's salt,
   * as an invitee does, since `seatInvited` recomputes the proposal's id from it. Left acting as the raiser.
   */
  async seatSigner(
    who: AccountPrivateState,
    approvers: AccountPrivateState[],
    seed = 301,
    intoVacatedSlot = false
  ): Promise<Uint8Array> {
    const c = change(0n, seed);
    const invite = invitedAddressFor(who);
    const payload = invitePayloadFor(who, invite);
    const by = approvers[0]!;
    await this.as(this.applying(by, c)).propose(payload);
    const id = this.proposalId(payload, c.salt);
    for (const a of approvers.slice(1)) await this.as(a).approve(id);
    await this.seatInvited(id, { ...who, invite, proposalSalt: c.salt }, intoVacatedSlot);
    this.as(this.applying(by, c));
    return id;
  }

  /**
   * Seats, by invitation, the device holding the keys the product wrote down, and refuses unless the chain seated
   * `leaf`, the leaf the product wrote for them.
   */
  async seatWrittenLeaf(
    secrets: { signingSecret: string; blinding: string; scope: string },
    leaf: Uint8Array,
    approvers: AccountPrivateState[],
    seed = 301
  ): Promise<Uint8Array> {
    const bytesOf = (h: string) => Uint8Array.from(Buffer.from(h.replace(/^0x/u, ''), 'hex'));
    const device: AccountPrivateState = {
      ...privateStateFor(seed + 1000),
      secretKey: bytesOf(secrets.signingSecret),
      blinding: bytesOf(secrets.blinding),
      scope: bytesOf(secrets.scope)
    };
    const id = await this.seatSigner(device, approvers, seed);
    if (!this.ledger.signerLeaves.member(leaf)) {
      throw new Error('the leaf the product wrote down is not the leaf the chain seats for the same keys');
    }
    return id;
  }

  /** Moves the threshold through an approved round, with `approvers` voting. */
  async raiseThreshold(newThreshold: bigint, approvers: AccountPrivateState[], seed = 381): Promise<Uint8Array> {
    const c = change(0n, seed);
    const payload = pureCircuits.setThresholdPayload(newThreshold);
    const by = approvers[0]!;
    await this.as(this.applying(by, c)).propose(payload);
    const id = this.proposalId(payload, c.salt);
    for (const a of approvers.slice(1)) await this.as(a).approve(id);
    await this.as(this.applying(by, c)).setThreshold(newThreshold, id);
    return id;
  }

  /**
   * The simulated block time, in seconds as the runtime counts it (milliseconds would pass every window assert). A
   * fixed instant, not the wall clock, so no test near a window's edge depends on when it runs.
   */
  blockTime = 1_800_000_000;

  /**
   * The effects of the last call that succeeded. No balancing check runs here, so a test that means to show a refusal
   * reads these.
   */
  get lastEffects(): Effects {
    if (this.effects === undefined) throw new Error('no call has succeeded on this account yet');
    return this.effects;
  }
  private effects: Effects | undefined;

  /** The last call that succeeded, as the runtime recorded it for proving; `transactionOfCalls` builds on it. */
  get lastCall(): CallProofData {
    if (this.recorded === undefined) throw new Error('no call has succeeded on this account yet');
    return this.recorded;
  }
  private recorded: CallProofData | undefined;

  /** Moves the simulated clock. Returns `this`, so it reads inline in a test. */
  at(secondsSinceEpoch: number | bigint): this {
    this.blockTime = Number(secondsSinceEpoch);
    return this;
  }

  /**
   * A context for one call. The circuit id is part of it, so it is per call. `caller` is the contract making it, set
   * as the runtime sets it for a callee; without one it is a person's own call.
   */
  private contextFor(circuitId: string, caller?: Uint8Array): CircuitContext<AccountPrivateState> {
    const context = createCircuitContext<AccountPrivateState>({
      circuitId: circuitId,
      contractAddress: this.address,
      coinPublicKeyOrZswapState: this.zswap ?? '0'.repeat(64),
      contractState: this.contractState,
      privateState: this.privateState,
      time: this.blockTime
    });
    if (caller) {
      const query = context.callContext.currentQueryContext;
      query.block = { ...query.block, caller: { tag: 'contract', address: toHex(caller) } };
    }
    return context;
  }

  /** Becomes another signer's device: the whole private state, so no two signers share anything a device keeps. */
  as(state: AccountPrivateState) {
    this.privateState = state;
    return this;
  }

  get ledger(): Ledger {
    return ledger(this.contractState);
  }

  /** This account's current state as a `ContractState`, which a cross-contract call asks for the callee's operations. */
  get contractStateForCall(): ContractState {
    const cs = this.initialContractState;
    cs.data = this.contractState;
    return cs;
  }

  /**
   * What a vault circuit's context needs to call into this account: its compiled module and its current state,
   * through the one module provider the service uses for that call (`crossContractInputsFor`).
   */
  crossContract(): CrossContractInputs {
    return crossContractInputsFor(this.address, async () => this.keyedForCall(await ACCOUNT_VERIFIER_KEYS()));
  }

  /**
   * The state a vault's call binds against: this build's verifier key on each circuit a landed creation step installed,
   * as on the chain. Keys are read from disk, so a build without them fails here, naming the file.
   */
  private keyedForCall(keys: ReadonlyMap<string, Uint8Array>): ContractState {
    const cs = this.contractStateForCall;
    for (const [circuit, key] of keys) {
      const op = new ContractOperation();
      if (this.installed(circuit)) op.verifierKey = key;
      cs.setOperation(circuit, op);
    }
    return cs;
  }

  /** The account with only its first `steps` creation steps landed: a call to a circuit a later step installs is refused,
   * directly or from a vault, as the chain refuses an operation with no verifier key. */
  landedThrough(steps: number): this {
    this.stepsLanded = steps;
    return this;
  }

  /** The account once its super admins have inserted the plug-ins. */
  withPlugins(): this {
    this.pluginsOn = true;
    return this;
  }

  /** Whether a creation step that has landed, or the plug-ins once on, installed this circuit. */
  private installed(circuit: string): boolean {
    if ((PLUGIN_CIRCUITS as readonly string[]).includes(circuit)) return this.pluginsOn;
    const step = creationStepOf(circuit);
    return step !== null && step <= this.stepsLanded;
  }

  /**
   * Takes on what a vault's call wrote to this account inside the vault's context. A named step, not automatic: without
   * it a second payment is judged against an account that never saw the first.
   */
  adoptFromCall(context: Pick<CircuitContext, 'queryContexts'>): void {
    const qc = context.queryContexts[this.address];
    if (!qc) throw new Error('that call did not touch this account');
    this.contractState = qc.state;
  }

  get currentPrivateState(): AccountPrivateState {
    return this.privateState;
  }

  /** The public identity of whoever is currently acting. Not what goes in the tree. */
  publicKeyOf(state: AccountPrivateState): Uint8Array {
    return pureCircuits.signerPublicKey(state.secretKey);
  }

  /** What actually goes in the tree: the blinded commitment. */
  leafOf(state: AccountPrivateState): Uint8Array {
    return leafOfDevice(state);
  }

  /** Which slot a signer occupies, read from the tree rather than assumed. */
  slotOf(state: AccountPrivateState): bigint {
    const path = this.ledger.signers.findPathForLeaf(this.leafOf(state));
    if (!path) throw new Error('not a signer');
    return pureCircuits.slotOf(path);
  }

  /** Which asset a change commitment names, for this account. */
  assetKeyOf(state: AccountPrivateState, asset: Uint8Array = state.assetId): Uint8Array {
    return pureCircuits.assetKeyOf(asset, state.assetBlinding);
  }

  /** The id the chain gives a proposal over this payload under this salt, from the contract's own `proposalIdOf`. */
  proposalId(payloadHash: Uint8Array, salt: Uint8Array, vault: Uint8Array = NO_VAULT): Uint8Array {
    return pureCircuits.proposalIdOf(payloadHash, vault, salt);
  }

  /** How many approvals a given proposal has on chain. */
  approvalsFor(id: Uint8Array): bigint {
    return this.ledger.approvalCounts.member(id) ? this.ledger.approvalCounts.lookup(id).read() : -1n;
  }

  /** Whether this proposal is open. */
  isOpen(id: Uint8Array): boolean {
    return this.ledger.proposals.member(id);
  }

  /** Captures a membership path now, to replay after the tree has moved on. */
  pathFor(state: AccountPrivateState): SignerPath {
    const found = this.ledger.signers.findPathForLeaf(this.leafOf(state));
    if (!found) throw new Error('not a signer');
    return found;
  }

  /**
   * A device that answers every path request with `path`, honestly or not: the caller the contract's path asserts exist
   * for, whom an honest witness can never play.
   */
  dishonest(state: AccountPrivateState, path: SignerPath): AccountPrivateState {
    return { ...state, pinnedPath: path, pinAnyLeaf: true };
  }

  /** Runs one circuit and carries its effects forward only once it returns, as a failed call on chain applies nothing. */
  private async run<T>(
    circuitId: string,
    fn: (ctx: CircuitContext<AccountPrivateState>) => Promise<CircuitResults<AccountPrivateState, T>>,
    caller?: Uint8Array
  ): Promise<T> {
    if (!this.installed(circuitId)) {
      throw new Error(`${circuitId} is not installed on this account: the creation step that adds it has not landed`);
    }
    const out = await fn(this.contextFor(circuitId, caller));
    const call = out.context.callContext;
    this.effects = call.currentQueryContext.effects;
    this.recorded = out.context.callProofDataTrace.at(-1);
    this.contractState = call.currentQueryContext.state;
    if (call.currentPrivateState !== undefined) this.privateState = call.currentPrivateState;
    if (call.currentZswapLocalState !== undefined) this.zswap = call.currentZswapLocalState;
    return out.result;
  }

  /**
   * The invitee, carrying its invitation and the raise's salt, takes a fresh slot or, with `intoVacatedSlot`, one a
   * removal freed; `newThreshold` 0 keeps the threshold in force. Left acting as the invitee.
   */
  seatInvited(
    proposal: Uint8Array,
    invitee: AccountPrivateState,
    intoVacatedSlot = false,
    newThreshold = 0n,
    sealingKey: Uint8Array = AN_INVITEES_SEALING_KEY
  ) {
    this.as(invitee);
    return this.run('seatInvited', (c) =>
      this.contract.impureCircuits.seatInvited(
        c,
        proposal,
        intoVacatedSlot,
        newThreshold,
        cellsOf(sealingKey, SEALING_KEY_BYTES)
      )
    );
  }

  /** What a vacated slot holds, from the contract's own definition. */
  get vacant(): Uint8Array {
    return pureCircuits.vacantSlot();
  }

  /** Which slots currently hold the vacancy marker, lowest first. */
  vacatedSlots(): bigint[] {
    const out: bigint[] = [];
    const path = this.ledger.signers.findPathForLeaf(this.vacant);
    if (path) out.push(pureCircuits.slotOf(path));
    return out;
  }

  /** Removes a signer and keeps the threshold in force, under a proposal over `removalPayloadFor(removedLeaf)`. */
  removeSigner(removedLeaf: Uint8Array, proposal: Uint8Array, retirement: Uint8Array = A_RETIREMENT) {
    return this.removeSignerAndSetThreshold(removedLeaf, 0n, proposal, retirement);
  }

  /** Removes one signer and sets the threshold (0 keeps the one in force), under one approved proposal. */
  removeSignerAndSetThreshold(
    removedLeaf: Uint8Array,
    newThreshold: bigint,
    proposal: Uint8Array,
    retirement: Uint8Array = A_RETIREMENT
  ) {
    return this.run('removeSignerAndSetThreshold', (c) =>
      this.contract.impureCircuits.removeSignerAndSetThreshold(c, removedLeaf, newThreshold, retirement, proposal)
    );
  }

  /** The retirement digest the chain recorded for a leaf's removal, or undefined while none is recorded. */
  retirementOf(leaf: Uint8Array): Uint8Array | undefined {
    const at = pureCircuits.retiredSeatKeyOf(leaf);
    return this.ledger.signerRoles.member(at) ? this.ledger.signerRoles.lookup(at) : undefined;
  }

  /** A proposal's hold as the chain holds it, or undefined when it has none. */
  holdOf(proposal: Uint8Array): { needed: bigint; withdrawKey: Uint8Array; removals: bigint } | undefined {
    return this.proposalRecord(proposal);
  }

  /** Asks the account, as anybody may, how many seats it has removed; it changes nothing. */
  removalCount(): Promise<bigint> {
    return this.run('removalCount', (c) => this.contract.impureCircuits.removalCount(c));
  }

  /** How many signers this account has removed, as the chain holds it. */
  removals(): bigint {
    return this.ledger.removals;
  }

  /** The company label the account was created with, as the chain holds it. */
  companyLabel(): Uint8Array {
    return this.ledger.signerRoles.lookup(pureCircuits.companyLabelKey());
  }

  /** Publishes the caller's sealing key, or seals the newest pay key to `recipient`, or both, in one call. */
  sealToSeat(seal: { sealingKey?: Uint8Array; recipient?: Uint8Array; wrap?: Uint8Array }) {
    return this.run('sealToSeat', (c) =>
      this.contract.impureCircuits.sealToSeat(
        c,
        maybeCellsOf(seal.sealingKey ?? null, SEALING_KEY_BYTES),
        seal.recipient ?? ZERO_32,
        maybeCellsOf(seal.wrap ?? null, SEALED_KEY_BYTES)
      )
    );
  }

  /** Starts the next pay-key epoch under the approved `proposal`; the caller's device holds the new key. */
  rotateCompanyKeys(commitment: Uint8Array, proposal: Uint8Array) {
    return this.run('rotateCompanyKeys', (c) =>
      this.contract.impureCircuits.rotateCompanyKeys(c, commitment, proposal)
    );
  }

  /** A seat's published sealing key, as the chain holds it, or undefined. */
  sealingKeyOf(leaf: Uint8Array): Uint8Array | undefined {
    const keys = this.ledger.sealingKeys;
    return keys.member(leaf) ? bytesOfCells(keys.lookup(leaf), SEALING_KEY_BYTES) : undefined;
  }

  /** Every wrap sealed to a seat, keyed by its writer, as the chain holds them. */
  wrapsTo(leaf: Uint8Array): Map<string, Uint8Array> {
    if (!this.ledger.seatWraps.member(leaf)) return new Map();
    return new Map(
      [...this.ledger.seatWraps.lookup(leaf)].map(([w, wrap]) => [toHex(w), bytesOfCells(wrap, SEALED_KEY_BYTES)])
    );
  }

  /** One pay-key epoch as the chain holds it, or undefined. */
  payKeyEpoch(epoch: bigint): { commitment: Uint8Array; earlier: Uint8Array } | undefined {
    return this.ledger.payKeyEpochs.member(epoch) ? this.ledger.payKeyEpochs.lookup(epoch) : undefined;
  }

  /** The account's own address as the circuits read it (`kernel.self().bytes`). */
  selfBytes(): Uint8Array {
    return Uint8Array.from(
      this.address
        .replace(/^0x/, '')
        .match(/../g)!
        .map((b) => parseInt(b, 16))
    );
  }

  /** How many entries the account's shared map holds. */
  signerRolesSize(): bigint {
    return this.ledger.signerRoles.size();
  }

  /** Who holds the account now, as an anchoring device names it: the approvals it requires and its signer tree's root. */
  heldNow(): { approvals: bigint; signerRoot: { field: bigint } } {
    return { approvals: this.ledger.threshold, signerRoot: this.ledger.signers.root() };
  }

  /**
   * Moves the company's record anchor on by one batch, naming the head this device read and who
   * held the account as it judged the batch (by default, who holds it now).
   */
  anchor(previous: Uint8Array, batch: Uint8Array, held = this.heldNow()) {
    return this.run('anchor', (c) =>
      this.contract.impureCircuits.anchor(c, previous, batch, held.approvals, held.signerRoot)
    );
  }

  /** The company's record anchor as the chain holds it, or undefined before the first. */
  anchorHead(): Uint8Array | undefined {
    return this.roleEntry(pureCircuits.anchorKey());
  }

  /** The tag of the seat that moved the record anchor last, as the chain holds it, or undefined before the first anchor. */
  anchorSeat(): Uint8Array | undefined {
    return this.roleEntry(pureCircuits.anchorSeatKey());
  }

  /** The head the latest recovery carried out wrote, as the chain holds it, or 32 zero bytes before any. */
  lastRecovery(): Uint8Array {
    return this.roleEntry(pureCircuits.lastRecoveryKey()) ?? ZERO_32;
  }

  /** The tag `state`'s seat anchors under in this account, as a member works it out from the seat's leaf opening. */
  anchorTagOf(state: AccountPrivateState): Uint8Array {
    return pureCircuits.anchorTagOf(this.selfBytes(), pureCircuits.signerPublicKey(state.secretKey), state.blinding);
  }

  /**
   * Carries out an approved recovery of the record anchor, from `previous` by one batch resuming from `resumesFrom`;
   * the acting device carries the salt the recovery was raised with.
   */
  recoverAnchor(
    previous: Uint8Array,
    batch: Uint8Array,
    resumesFrom: Uint8Array,
    latest: bigint,
    proposal: Uint8Array,
    held = this.heldNow(),
    lastRecovery = this.lastRecovery()
  ) {
    return this.run('recoverAnchor', (c) =>
      this.contract.impureCircuits.recoverAnchor(
        c,
        previous,
        batch,
        held.approvals,
        held.signerRoot,
        resumesFrom,
        latest,
        lastRecovery,
        proposal
      )
    );
  }

  /**
   * Raises a recovery of the record anchor resuming from `resumesFrom` with `batch`, due by `latest`, and has `approvers`
   * approve it; returns what carrying it out needs.
   */
  async approvedRecovery(
    resumesFrom: Uint8Array,
    batch: Uint8Array,
    approvers: AccountPrivateState[],
    seed = 461,
    latest = BigInt(this.blockTime + 3600),
    lastRecovery = this.lastRecovery()
  ): Promise<{ id: Uint8Array; c: Change; latest: bigint; lastRecovery: Uint8Array }> {
    const c = change(0n, seed);
    const payload = pureCircuits.recoverAnchorPayload(resumesFrom, latest, lastRecovery, batch);
    await this.as(this.applying(approvers[0]!, c)).propose(payload);
    const id = this.proposalId(payload, c.salt);
    for (const a of approvers.slice(1)) await this.as(a).approve(id);
    return { id, c, latest, lastRecovery };
  }

  /** Changes M in M of N, through an approved round. */
  setThreshold(newThreshold: bigint, proposal: Uint8Array) {
    return this.run('setThreshold', (c) => this.contract.impureCircuits.setThreshold(c, newThreshold, proposal));
  }

  /**
   * `deadline` is the block time, in seconds, from which the raise is refused; omitted, it is a day after the
   * simulator's clock when the raise is made, the window a device gives a raise it writes down.
   */
  propose(payloadHash: Uint8Array, vault: Uint8Array = NO_VAULT, deadline: bigint = this.aDayFromNow()) {
    /* Not a run: `isRun` false, the run parts zero. */
    return this.run('propose', (c) =>
      this.contract.impureCircuits.propose(
        c,
        payloadHash,
        ZERO_32,
        0n,
        0n,
        0n,
        0n,
        false,
        vault,
        deadline,
        this.raiseHead()
      )
    );
  }

  /**
   * Raises a change to the company through its own circuit: no vault, no run window, the raiser's approval counted.
   * `deadline` is as `propose`'s.
   */
  proposeCompanyChange(payloadHash: Uint8Array, deadline: bigint = this.aDayFromNow()) {
    return this.run('proposeCompanyChange', (c) =>
      this.contract.impureCircuits.proposeCompanyChange(c, payloadHash, deadline, this.raiseHead())
    );
  }

  /** The record anchor's head a raiser reads and passes with its raise, or zero bytes before the first anchor. */
  raiseHead(): Uint8Array {
    return this.anchorHead() ?? ZERO_32;
  }

  /** A day after the simulated clock, in seconds: the default deadline of a raise. */
  aDayFromNow(): bigint {
    return BigInt(this.blockTime + 86_400);
  }

  /**
   * What a vault calls to pay one payee of an approved run, as the paying vault unless `caller` says otherwise: every
   * part an argument, since the vault holds none of this account's private state.
   */
  recordPaymentFromVault(args: VaultCallArgs & { amount: bigint }) {
    return this.run(
      'recordPaymentFromVault',
      (c) =>
        this.contract.impureCircuits.recordPaymentFromVault(
          c,
          termsOf(args),
          args.payingVault ?? args.vault,
          args.details,
          args.nonce,
          args.amount,
          args.asset,
          args.path
        ),
      callerOf(args)
    );
  }

  /** The account's step for a batch, called on its own as the paying vault with the arguments its `batchPayout` hands it. */
  recordBatchFromVault(...args: CallArguments<'recordBatchFromVault'>) {
    return this.run(
      'recordBatchFromVault',
      (c) => this.contract.impureCircuits.recordBatchFromVault(c, ...args),
      args[1]
    );
  }

  /** What a vault calls to have one change that moves no money approved, its arguments as a payment's but the amount. */
  approveVaultChange(args: VaultCallArgs) {
    return this.run(
      'approveVaultChange',
      (c) =>
        this.contract.impureCircuits.approveVaultChange(
          c,
          termsOf(args),
          args.payingVault ?? args.vault,
          args.details,
          args.nonce,
          args.asset,
          args.path
        ),
      callerOf(args)
    );
  }

  /**
   * Sets `vault`'s spending policy for the token the acting device names, under
   * an approved round over `setPolicyPayload(vault, assetKey, commitment)`.
   */
  setPolicy(vault: Uint8Array, commitment: Uint8Array, proposal: Uint8Array) {
    return this.run('setPolicy', (c) => this.contract.impureCircuits.setPolicy(c, vault, commitment, proposal));
  }

  /**
   * Charges an approved run to its vault's period. The acting device must hold
   * the policy's opening and what the period has been charged so far.
   */
  clearRun(args: {
    proposal: Uint8Array;
    vault: Uint8Array;
    root: Uint8Array;
    payees: bigint;
    from: bigint;
    until: bigint;
    required?: bigint;
    salt: Uint8Array;
    top: bigint;
    total: bigint;
    period: bigint;
    /** The fresh half of the run's salt. */
    fresh: Uint8Array;
    /** The leg it retries, for a retry; none for any other run. */
    retry?: RetryOfALeg;
  }) {
    return this.run('clearRun', (c) =>
      this.contract.impureCircuits.clearRun(
        c,
        termsOf(args),
        args.top,
        args.total,
        args.period,
        ...retryArgsOf(args.fresh, args.retry)
      )
    );
  }

  /** What the account's shared map holds under `key`, or undefined. */
  roleEntry(key: Uint8Array): Uint8Array | undefined {
    return this.ledger.signerRoles.member(key) ? this.ledger.signerRoles.lookup(key) : undefined;
  }

  /** The change commitment an open proposal holds, or undefined. */
  openChange(proposal: Uint8Array): Uint8Array | undefined {
    return this.ledger.proposals.member(proposal) ? this.ledger.proposals.lookup(proposal).change : undefined;
  }

  /** Adopts `vault` through an approved round, with `approvers` voting; does nothing for a vault already adopted. */
  async adoptVault(vault: Uint8Array, approvers: AccountPrivateState[], seed = 391): Promise<void> {
    if (this.ledger.vaults.member(vault)) return;
    const c = change(0n, seed);
    const payload = pureCircuits.adoptVaultPayload(vault);
    const by = approvers[0]!;
    const acting = this.privateState;
    await this.as(this.applying(by, c)).propose(payload);
    const id = this.proposalId(payload, c.salt);
    for (const a of approvers.slice(1)) await this.as(a).approve(id);
    await this.as(this.applying(by, c)).adopt(vault, id);
    this.as(acting);
  }

  /**
   * A run of one leaf per amount on `vault`, raised by `raiser` and approved by `approver`; returns its identity and the
   * account's side of a payment, or a change, at leaf `i`, as its vault would make it.
   */
  async approvedRun(a: {
    vault: Uint8Array;
    seed: number;
    raiser: AccountPrivateState;
    approver: AccountPrivateState;
    opensAt: bigint;
    closesAt: bigint;
    amounts?: bigint[];
  }) {
    const amounts = a.amounts ?? [TEST_AMOUNT, TEST_AMOUNT];
    const c = change(0n, a.seed);
    const fill = (n: number) => toHex(new Uint8Array(32).fill(n));
    const leaves = amounts.map((_, i) => ({ details: fill(a.seed + i), nonce: fill(a.seed + 50 + i) }));
    const tree = payoutTreeOf(leaves, amounts);
    const root = fromHex(tree.root);
    const window = { from: a.opensAt, until: a.closesAt };
    await this.as(this.applying(a.raiser, c)).proposeRun({ root, payees: tree.payees, ...window, vault: a.vault });
    const id = this.proposalId(pureCircuits.runPayload(root, tree.payees, a.opensAt, a.closesAt, 0n), c.salt, a.vault);
    await this.as(this.applying(a.approver, c)).approve(id);
    const args = (i: number) => ({
      proposal: id,
      vault: a.vault,
      root,
      payees: tree.payees,
      ...window,
      salt: c.salt,
      details: fromHex(leaves[i]!.details),
      nonce: fromHex(leaves[i]!.nonce),
      ...sumArgsOf(tree, i)
    });
    return {
      id,
      pay: (i: number) => this.as(this.applying(a.raiser, c)).recordPaymentFromVault(args(i)),
      changeAt: (i: number) => this.as(this.applying(a.raiser, c)).approveVaultChange(args(i))
    };
  }

  /** Raises a payroll run with its window; with no `vault` it names none, a case a test walks. */
  proposeRun(args: {
    root: Uint8Array;
    payees: bigint;
    from: bigint;
    until: bigint;
    vault?: Uint8Array;
    required?: bigint;
    /** The block time from which the raise is refused; omitted, a day after the simulated clock. */
    deadline?: bigint;
  }) {
    /* A run: `isRun` true, the opaque hash zero. */
    return this.run('propose', (c) =>
      this.contract.impureCircuits.propose(
        c,
        ZERO_32,
        args.root,
        args.payees,
        args.from,
        args.until,
        args.required ?? 0n,
        true,
        args.vault ?? NO_VAULT,
        args.deadline ?? this.aDayFromNow(),
        this.raiseHead()
      )
    );
  }

  /** Carries the signers' approved grant to a helper; a plug-in, so the account must have its plug-ins on. */
  grantHelper(...args: CallArguments<'grantHelper'>) {
    return this.run('grantHelper', (c) => this.contract.impureCircuits.grantHelper(c, ...args));
  }

  /** Raises and approves a run under a grant, as its helper; a plug-in. */
  raiseRunByGrant(...args: CallArguments<'raiseRunByGrant'>) {
    return this.run('raiseRunByGrant', (c) => this.contract.impureCircuits.raiseRunByGrant(c, ...args));
  }

  /** Ends a helper's grant, as any one signer; a plug-in. */
  revokeGrant(helper: Uint8Array) {
    return this.run('revokeGrant', (c) => this.contract.impureCircuits.revokeGrant(c, helper));
  }

  /** What the account keeps under a grant's key, or undefined. */
  grantEntry(key: Uint8Array): Uint8Array | undefined {
    return this.ledger.helperGrants.member(key) ? this.ledger.helperGrants.lookup(key) : undefined;
  }

  /** The record of an open proposal, or undefined. */
  proposalRecord(proposal: Uint8Array) {
    return this.ledger.proposals.member(proposal) ? this.ledger.proposals.lookup(proposal) : undefined;
  }

  /** Closes a proposal nothing can carry any longer; anyone may. */
  closeDeadProposal(proposal: Uint8Array) {
    return this.run('closeDeadProposal', (c) => this.contract.impureCircuits.closeDeadProposal(c, proposal));
  }

  /** A run's approved window, or undefined if that id is not a run. */
  runWindow(proposal: Uint8Array): { from: bigint; until: bigint } | undefined {
    if (!this.ledger.proposalState.member(proposal)) return undefined;
    const { window } = this.ledger.proposals.lookup(proposal);
    return { from: window.opensAt, until: window.closesAt };
  }

  setVaultThreshold(vault: Uint8Array, newThreshold: bigint, proposal: Uint8Array) {
    return this.run('setVaultThreshold', (c) =>
      this.contract.impureCircuits.setVaultThreshold(c, vault, newThreshold, proposal)
    );
  }

  /** Declares a vault to be this company's, through an approved round. */
  adopt(vault: Uint8Array, proposal: Uint8Array) {
    return this.run('adopt', (c) => this.contract.impureCircuits.adopt(c, vault, proposal));
  }

  /** The account's half of a vault change (`kind`, naming `subject`) under an approved proposal and its salt, called as that vault. */
  vaultGovernance(
    proposal: Uint8Array,
    vault: Uint8Array,
    kind: VaultChange,
    subject: Uint8Array,
    salt: Uint8Array,
    caller: Uint8Array | null = vault
  ) {
    return this.run(
      'vaultGovernance',
      (c) => this.contract.impureCircuits.vaultGovernance(c, proposal, vault, kind, subject, salt),
      caller ?? undefined
    );
  }

  /** The account's half of retiring a vault, under an approved retire proposal and its salt, called as that vault. */
  retireVault(proposal: Uint8Array, vault: Uint8Array, salt: Uint8Array, caller: Uint8Array | null = vault) {
    return this.vaultGovernance(proposal, vault, VaultChange.retire, new Uint8Array(32), salt, caller);
  }

  /** Whether this account has adopted `vault`, as the chain holds it. */
  adopted(vault: Uint8Array): boolean {
    return this.ledger.vaults.member(vault);
  }
  approve(proposal: Uint8Array) {
    return this.run('approve', (c) => this.contract.impureCircuits.approve(c, proposal));
  }
  cancel(proposal: Uint8Array) {
    return this.run('cancel', (c) => this.contract.impureCircuits.cancel(c, proposal));
  }

  /** Holds an open run, as the acting device: it is neither charged nor paid until released. */
  holdRun(proposal: Uint8Array) {
    return this.run('holdRun', (c) => this.contract.impureCircuits.holdRun(c, proposal));
  }

  /** Pulls the brake as the acting device, on the hold right it has on `vault`, until `until`. */
  pullBrake(vault: Uint8Array, until: bigint) {
    return this.run('pullBrake', (c) => this.contract.impureCircuits.pullBrake(c, vault, until));
  }

  /** Lifts the brake as the acting device, which must be the seat that pulled it. */
  liftBrake() {
    return this.run('liftBrake', (c) => this.contract.impureCircuits.liftBrake(c));
  }

  /** Lifts the brake (`until` 0) or extends it, under an approved proposal over `setBrakePayload`. */
  setBrake(until: bigint, proposal: Uint8Array) {
    return this.run('setBrake', (c) => this.contract.impureCircuits.setBrake(c, until, proposal));
  }

  /** Releases a held run: at once for the signer who held it, otherwise one agreement more. */
  releaseHold(proposal: Uint8Array) {
    return this.run('releaseHold', (c) => this.contract.impureCircuits.releaseHold(c, proposal));
  }

  /** Replaces `oldLeaf` with `newLeaf` in its slot under an approved proposal over `reseatPayload`. */
  reseatSigner(oldLeaf: Uint8Array, newLeaf: Uint8Array, proposal: Uint8Array, retirement: Uint8Array = A_RETIREMENT) {
    return this.run('reseatSigner', (c) =>
      this.contract.impureCircuits.reseatSigner(c, oldLeaf, newLeaf, retirement, proposal)
    );
  }

  /** Sets the approvals a policy change needs, under an approved proposal over `setPolicyBarPayload`. */
  setPolicyBar(newBar: bigint, proposal: Uint8Array) {
    return this.run('setPolicyBar', (c) => this.contract.impureCircuits.setPolicyBar(c, newBar, proposal));
  }

  /** A run's hold as the chain holds it: who placed it, how far its release has got, and whether it is charged. */
  runHoldOf(proposal: Uint8Array): RunState | undefined {
    return this.ledger.proposalState.member(proposal) ? this.ledger.proposalState.lookup(proposal) : undefined;
  }

  /** `who`'s device as the invitee: carrying `c`'s salt and the address it was invited at. */
  invited(who: AccountPrivateState, c: Change, invite: InvitedAddress = invitedAddressFor(who)): AccountPrivateState {
    return { ...this.applying(who, c), invite };
  }

  /** `device` about to raise or recognise the change `c`: its asset, amount, batch and salt. */
  applying(device: AccountPrivateState, c: Change): AccountPrivateState {
    return {
      ...device,
      assetId: c.asset,
      changeAmount: c.amount,
      changeBatchDigest: c.batch,
      proposalSalt: c.salt
    };
  }
}

/**
 * The ledger's own unproven, bound transaction holding `calls` in one intent, in order, each recorded call split into
 * its guaranteed and fallible parts by the ledger, at `address` (the call's own contract unless named).
 */
export const transactionOfCalls = (
  calls: readonly {
    readonly call: CallProofData;
    readonly entryPoint: string;
    readonly address?: string;
    /** Puts what the call does into the part after the guaranteed one, which alone can fail. */
    readonly fallible?: boolean;
  }[]
): Uint8Array => {
  const L = LedgerV9;
  const params = L.LedgerParameters.initialParameters();
  let intent = L.Intent.new(new Date(1_900_000_000_000));
  for (const { call, entryPoint, address, fallible } of calls) {
    const qc = call.initialQueryContext;
    const context = new L.QueryContext(new L.ChargedState(L.StateValue.decode(qc.state.state.encode())), qc.address);
    context.block = qc.block;
    context.effects = qc.effects;
    const [parts] = L.partitionTranscripts([new L.PreTranscript(context, call.publicTranscript, undefined)], params);
    if (parts === undefined) throw new Error(`the ledger split no transcript for the call to ${entryPoint}`);
    intent = intent.addCall(
      new L.ContractCallPrototype(
        address ?? call.contractAddress,
        entryPoint,
        new L.ContractOperation(),
        fallible === true ? undefined : parts[0],
        fallible === true ? (parts[1] ?? parts[0]) : parts[1],
        call.privateTranscriptOutputs,
        call.input,
        call.output,
        L.communicationCommitmentRandomness(),
        entryPoint
      )
    );
  }
  return L.Transaction.fromParts('undeployed', undefined, undefined, intent).bind().serialize();
};
