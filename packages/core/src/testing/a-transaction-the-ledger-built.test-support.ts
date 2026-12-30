/** Real transactions, built by the ledger and read back from their bytes, for the fee payer's checks. */
import { readFileSync } from 'node:fs';

import * as L from '@midnightntwrk/ledger-v9';

/** A transaction as a device's builder hands it over before proving. */
export type Unproven = L.Transaction<L.SignatureEnabled, L.PreProof, L.PreBinding>;

/** A transaction as a device hands it to be paid for: proven, not yet bound. */
export type Proven = L.Transaction<L.SignatureEnabled, L.Proof, L.PreBinding>;

/** The bytes a hex fixture beside this file encodes, refused unless every character of it decoded. */
const readHexFixture = (name: string): Uint8Array => {
  const text = readFileSync(new URL(name, import.meta.url), 'utf8').trim();
  const bytes = Uint8Array.from(Buffer.from(text, 'hex'));
  if (bytes.length * 2 !== text.length) {
    throw new Error(`fixture ${name} is not valid hex in full: ${text.length} chars decoded to ${bytes.length} bytes`);
  }
  return bytes;
};

/** One call to the private registry's `put`, proved with its real keys and recorded once. */
export const aProvenPut = (): Proven =>
  L.Transaction.deserialize(
    'signature',
    'proof',
    'pre-binding',
    readHexFixture('a-proven-call-to-the-registrys-put.hex')
  );

const NOTHING: L.AlignedValue = { value: [], alignment: [] };
const TTL = new Date('2100-01-01T00:00:00Z');
const SHIELDED = L.shieldedToken().raw;

const PUBLIC = L.sampleRawTokenType();

/** The effects a call's transcripts carry: `guaranteed` null for a call with no guaranteed transcript. */
export interface CallEffects {
  readonly guaranteed?: Partial<L.Effects> | null;
  readonly fallible?: Partial<L.Effects>;
  /** The intent's calls this call's guaranteed transcript claims. */
  readonly claims?: readonly AClaim[];
  /** The place of the call whose communication commitment this call shares. */
  readonly commitmentOf?: number;
}

/** A claim on the intent's call at `of`, by its contract, circuit and commitment; a part named here replaces that call's own. */
export interface AClaim {
  readonly of: number;
  readonly address?: string;
  readonly circuit?: string;
  readonly commitmentOf?: number;
}

/** `value` of the public `token` as a contract's transcript counts it. */
export const publicMoney = (value: bigint, token: L.RawTokenType = PUBLIC): Map<L.TokenType, bigint> =>
  new Map([[{ tag: 'unshielded', raw: token }, value]]);

const GAS = { readTime: 0n, computeTime: 0n, bytesWritten: 0n, bytesDeleted: 0n };

const transcript = (address: string, effects: Partial<L.Effects>): L.Transcript<L.AlignedValue> => {
  const none = new L.QueryContext(new L.ChargedState(L.StateValue.newNull()), address).effects;
  return { gas: GAS, effects: { ...none, ...effects }, program: [] };
};

/** A call to `circuit` at `address` whose transcripts carry `effects`, committed to with `randomness`. */
const aCall = (
  address: string,
  circuit: string | Uint8Array,
  effects: CallEffects,
  randomness: L.CommunicationCommitmentRand
): L.ContractCallPrototype => {
  const guaranteed = effects.guaranteed === null ? undefined : transcript(address, effects.guaranteed ?? {});
  const fallible = effects.fallible === undefined ? undefined : transcript(address, effects.fallible);
  const op = new L.ContractOperation();
  return new L.ContractCallPrototype(
    address,
    circuit,
    op,
    guaranteed,
    fallible,
    [],
    NOTHING,
    NOTHING,
    randomness,
    typeof circuit === 'string' ? circuit : new TextDecoder().decode(circuit)
  );
};

/** A call's effects when it sends `value` of the public token out of its contract. */
export const sending = (value: bigint): CallEffects => ({ guaranteed: { unshieldedOutputs: publicMoney(value) } });

/** A coin of `value` paid to a person, or to the contract `to`, in an offer of its own. */
export const aCoinPaid = (
  value: bigint,
  to?: string,
  segment = 0,
  token: L.RawTokenType = SHIELDED
): L.ZswapOffer<L.PreProof> => {
  const coin = L.createShieldedCoinInfo(token, value);
  const output =
    to === undefined
      ? L.ZswapOutput.new(coin, segment, L.sampleCoinPublicKey(), L.sampleEncryptionPublicKey())
      : L.ZswapOutput.newContractOwned(coin, segment, to);
  return L.ZswapOffer.fromOutput(output, token, value);
};

/** One shielded coin paid to a person, in an offer of its own. */
export const aCoinToAPerson = (): L.ZswapOffer<L.PreProof> => aCoinPaid(1n);

/** A coin of `value` the contract `owner` holds on a chain of its own, spent in an offer of its own. */
export const aCoinSpent = (value: bigint, owner: string, segment = 0): L.ZswapOffer<L.PreProof> => {
  const coin = L.createShieldedCoinInfo(SHIELDED, value);
  const held = L.ZswapOffer.fromOutput(L.ZswapOutput.newContractOwned(coin, 0, owner), SHIELDED, value);
  const [state, indices] = new L.ZswapChainState().tryApply(held);
  const at = { ...coin, mt_index: [...indices.values()][0] ?? 0n };
  const input = L.ZswapInput.newContractOwned(at, segment, owner, state.postBlockUpdate(TTL, 3600n));
  return L.ZswapOffer.fromInput(input, SHIELDED, value);
};

/** A test person's keys, from a fixed seed, as the wallet's own tests make them; never a real seed. */
const PERSON = L.ZswapSecretKeys.fromSeed(new Uint8Array(32).fill(7));

/** A coin of `value` a person holds, spent from their own wallet's state in an offer of its own. */
export const aPersonsCoinSpent = (value: bigint, segment = 0): L.ZswapOffer<L.PreProof> => {
  const coin = L.createShieldedCoinInfo(SHIELDED, value);
  const held = L.ZswapOutput.new(coin, 0, PERSON.coinPublicKey, PERSON.encryptionPublicKey);
  const wallet = new L.ZswapLocalState().apply(PERSON, L.ZswapOffer.fromOutput(held, SHIELDED, value));
  const [coinHeld] = wallet.coins;
  if (coinHeld === undefined) throw new Error("the person's wallet holds no coin to spend");
  const [, input] = wallet.spend(PERSON, coinHeld, segment);
  return L.ZswapOffer.fromInput(input, SHIELDED, value);
};

/** A coin a person makes and spends in the same offer, with their own wallet's key. */
export const aPersonsCoinMadeAndSpent = (): L.ZswapOffer<L.PreProof> => {
  const coin = L.createShieldedCoinInfo(SHIELDED, 1n);
  const output = L.ZswapOutput.new(coin, 0, PERSON.coinPublicKey, PERSON.encryptionPublicKey);
  const [, transient] = new L.ZswapLocalState().spendFromOutput(PERSON, { ...coin, mt_index: 0n }, 0, output);
  return L.ZswapOffer.fromTransient(transient);
};

/** A coin the contract `owner` makes and spends in the same offer. */
export const aCoinMadeAndSpent = (owner: string): L.ZswapOffer<L.PreProof> => {
  const coin = L.createShieldedCoinInfo(SHIELDED, 1n);
  const output = L.ZswapOutput.newContractOwned(coin, 0, owner);
  return L.ZswapOffer.fromTransient(L.ZswapTransient.newFromContractOwnedOutput({ ...coin, mt_index: 0n }, 0, output));
};

/** One public coin paid to a sample address, as an unshielded offer of its own. */
export const aPublicCoinToAPerson = (): L.UnshieldedOffer<L.SignatureEnabled> =>
  L.UnshieldedOffer.new([], [{ value: 1n, owner: L.sampleUserAddress(), type: PUBLIC }], []);

/** A public coin of `value` that `owner`'s key spends, as a spend in an unshielded offer. */
export const aPublicSpend = (
  value: bigint,
  owner: L.SignatureVerifyingKey = L.signatureVerifyingKey(L.sampleSigningKey()),
  token: L.RawTokenType = PUBLIC
): L.UtxoSpend => ({ value, owner, type: token, intentHash: L.sampleIntentHash(), outputNo: 0 });

/** One public coin of a sample key's spent, as an unshielded offer of its own. */
export const aPublicCoinSpent = (): L.UnshieldedOffer<L.SignatureEnabled> =>
  L.UnshieldedOffer.new([aPublicSpend(1n)], [], []);

/** What a built transaction carries beside its calls. */
export interface Beside {
  readonly guaranteedOffer?: L.ZswapOffer<L.PreProof>;
  readonly fallibleOffer?: L.ZswapOffer<L.PreProof>;
  readonly guaranteedUnshieldedOffer?: L.UnshieldedOffer<L.SignatureEnabled>;
  readonly fallibleUnshieldedOffer?: L.UnshieldedOffer<L.SignatureEnabled>;
  readonly dustRegistered?: boolean;
  readonly nothingMoved?: boolean;
  readonly deploy?: boolean;
  readonly deploys?: readonly L.ContractState[];
  readonly update?: L.MaintenanceUpdate;
  readonly secondIntent?: boolean | readonly Call[];
}

/** A call as `[address, circuit]`, or `[address, circuit, effects]` for one whose transcripts carry effects. */
export type Call = readonly [string, string | Uint8Array] | readonly [string, string | Uint8Array, CallEffects];

/** Each call's effects with its claims on the other calls written into its guaranteed transcript, as the ledger keys them. */
const withClaims = (calls: readonly Call[], commitmentOf: (i: number) => string): CallEffects[] =>
  calls.map(([, , effects = {}]) => {
    if (effects.claims === undefined || effects.guaranteed === null) return effects;
    const claimed = effects.claims.map((c, seq): L.Effects['claimedContractCalls'][number] => {
      const [address, circuit] = calls[c.of] ?? [];
      if (address === undefined || circuit === undefined) throw new Error(`no call at ${c.of} to claim`);
      const commitment = Uint8Array.from(Buffer.from(commitmentOf(c.commitmentOf ?? c.of), 'hex'));
      return [BigInt(seq), c.address ?? address, L.entryPointHash(c.circuit ?? circuit), commitment];
    });
    return { ...effects, guaranteed: { ...effects.guaranteed, claimedContractCalls: claimed } };
  });

const anIntent = (calls: readonly Call[], beside: Beside): L.UnprovenIntent => {
  const drawn = calls.map(() => L.communicationCommitmentRandomness());
  const randomnessOf = (i: number): string => drawn[calls[i]?.[2]?.commitmentOf ?? i] ?? '';
  const effects = withClaims(calls, (i) => L.communicationCommitment(NOTHING, NOTHING, randomnessOf(i)));
  let intent = L.Intent.new(TTL);
  calls.forEach(([address, circuit], i) => {
    intent = intent.addCall(aCall(address, circuit, effects[i] ?? {}, randomnessOf(i)));
  });
  if (beside.guaranteedUnshieldedOffer !== undefined)
    intent.guaranteedUnshieldedOffer = beside.guaranteedUnshieldedOffer;
  if (beside.fallibleUnshieldedOffer !== undefined) intent.fallibleUnshieldedOffer = beside.fallibleUnshieldedOffer;
  if (beside.nothingMoved === true) {
    intent.guaranteedUnshieldedOffer = L.UnshieldedOffer.new([], [], []);
    intent.fallibleUnshieldedOffer = L.UnshieldedOffer.new([], [], []);
    intent.dustActions = new L.DustActions<L.SignatureEnabled, L.PreProof>('signature', 'pre-proof', TTL, [], []);
  }
  if (beside.dustRegistered === true) {
    const key = L.signatureVerifyingKey(L.sampleSigningKey());
    const registration = new L.DustRegistration<L.SignatureEnabled>('signature', key, undefined, 0n);
    intent.dustActions = new L.DustActions<L.SignatureEnabled, L.PreProof>(
      'signature',
      'pre-proof',
      TTL,
      [],
      [registration]
    );
  }
  for (const state of beside.deploys ?? []) intent = intent.addDeploy(new L.ContractDeploy(state));
  if (beside.update !== undefined) intent = intent.addMaintenanceUpdate(beside.update);
  return beside.deploy === true ? intent.addDeploy(new L.ContractDeploy(new L.ContractState())) : intent;
};

/**
 * One intent making each call, carrying what `beside` names; the ledger's own transaction, read back from its bytes
 * as the service reads one.
 */
export const callsIn = (calls: readonly Call[], beside: Beside = {}): Unproven => {
  const intent = anIntent(calls, beside);
  let built = L.Transaction.fromParts('undeployed', beside.guaranteedOffer, beside.fallibleOffer, intent);
  const second = beside.secondIntent === true ? calls : beside.secondIntent;
  if (second !== undefined && second !== false) built = built.addIntent({ tag: 'random' }, anIntent(second, {}));
  return L.Transaction.deserialize('signature', 'pre-proof', 'pre-binding', built.serialize());
};

/** A transaction carrying no intent at all. */
export const noIntent = (): Unproven =>
  L.Transaction.deserialize('signature', 'pre-proof', 'pre-binding', L.Transaction.fromParts('undeployed').serialize());

/** One intent carrying `update`, read back from its bytes as the service reads one. */
export const updateIn = (update: L.MaintenanceUpdate): Unproven =>
  L.Transaction.deserialize(
    'signature',
    'pre-proof',
    'pre-binding',
    L.Transaction.fromParts(
      'undeployed',
      undefined,
      undefined,
      L.Intent.new(TTL).addMaintenanceUpdate(update)
    ).serialize()
  );
