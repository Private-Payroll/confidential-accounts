/** A company's account and vault deployed held by their committees from the first transaction, and the creation's
 * second step, built and proved on the signer's own device. */
import type { ContractAction, PreBinding, Proof, SignatureEnabled, Transaction } from '@midnightntwrk/ledger-v9';
import { companyLabelBytes, readCompanyLabel } from 'midnight-identity/profile/company-label';
import { buildCreationInsert } from 'midnight-identity/profile/contract-keys';

import { CREATION_STEPS, overTheCeiling } from '../../../src/midnight/deferral.js';
import { heldStateFromTheStart } from '../../../src/midnight/held-from-the-start.js';
import { INTENT_LIFETIME_MS } from '../../../src/midnight/intent-lifetime.js';
import type { Committee } from '../../../src/midnight/vault-committee.js';
import { VAULT_CIRCUITS } from '../../../src/midnight/vault-contract.js';
import { fromHex, HEX64, ledgerSigningKey, type SigningKeyLike, type VaultBuilderDeps } from './vault-builder.js';

/** What a deploy held from its first transaction answers with: its address, its bytes, and what it writes. */
interface HeldDeploy {
  readonly address: string;
  readonly proven: Uint8Array;
  /** What the ledger's own cost function says it writes, at the ledger's starting parameters. */
  readonly bytesWritten: number;
}

/** A contract deployed already held by the keys given, from the state `heldStateFromTheStart` assembles (the one the
 * service reads it back with), proved with no circuit. */
async function deployHeldFromTheStart(
  deps: Pick<VaultBuilderDeps, 'ledger' | 'runtimeState' | 'contracts' | 'random' | 'prove' | 'network' | 'now'>,
  input: Parameters<typeof heldStateFromTheStart>[1]
): Promise<HeldDeploy> {
  const L = deps.ledger;
  const deploy = new L.ContractDeploy(await heldStateFromTheStart(deps, input));
  const ttl = new Date((deps.now ?? Date.now)() + INTENT_LIFETIME_MS);
  const tx = L.Transaction.fromParts(deps.network, undefined, undefined, L.Intent.new(ttl).addDeploy(deploy));
  const bytesWritten = Number(tx.cost(L.LedgerParameters.initialParameters()).bytesWritten);
  const proven = await deps.prove(tx);
  return { address: String(deploy.address).toLowerCase(), proven: proven.serialize(), bytesWritten };
}

/** A company's vault, pinned to its account and held by the company's committee from its first transaction, so no
 * key outside the committee ever holds it. @throws for a committee `heldStateFromTheStart` refuses. */
export async function buildVaultBornHeld(
  deps: VaultBuilderDeps,
  input: { readonly account: string; readonly holders: Committee }
): Promise<HeldDeploy> {
  const account = input.account.toLowerCase();
  if (!HEX64.test(account)) throw new Error("a vault is pinned to its company's account address, and this is not one.");
  const built = await deployHeldFromTheStart(deps, {
    compiled: deps.compiled,
    zkConfig: deps.zkConfig,
    args: [{ bytes: fromHex(account) }],
    circuits: VAULT_CIRCUITS,
    holders: {
      committee: input.holders.committee.map((k) => ({ tag: k.tag, value: k.value.toLowerCase() })),
      threshold: input.holders.threshold
    }
  });
  const tooBig = overTheCeiling(built.bytesWritten, "the vault's deploy");
  if (tooBig !== null) throw new Error(tooBig);
  return built;
}

/** A company's account, held from its first transaction by its founding signer's own committee key at a threshold of
 * one, carrying the first step's circuits; `finishedCreation` inserts the rest. */
export async function buildAccountDeploy(
  deps: Parameters<typeof deployHeldFromTheStart>[0] & {
    readonly accountCompiled: unknown;
    readonly accountKeys: unknown;
  },
  input: { readonly foundingLeaf: string; readonly label: string; readonly foundingKey: SigningKeyLike }
): Promise<HeldDeploy> {
  const leaf = input.foundingLeaf.toLowerCase();
  if (!HEX64.test(leaf)) throw new Error("the founding signer's seat is not one, so no account was built.");
  const label = readCompanyLabel(input.label);
  if (label === null) throw new Error("that is not a company's label, so no account was built.");
  const built = await deployHeldFromTheStart(deps, {
    compiled: deps.accountCompiled,
    zkConfig: deps.accountKeys,
    args: [fromHex(leaf), companyLabelBytes(label)],
    circuits: CREATION_STEPS.first,
    holders: { committee: [{ tag: input.foundingKey.tag, value: input.foundingKey.value.toLowerCase() }], threshold: 1 }
  });
  const tooBig = overTheCeiling(built.bytesWritten, "the account's deploy");
  if (tooBig !== null) throw new Error(tooBig);
  return built;
}

/** The second step of a company's creation, signed by its founding signer's wallet: built by the one builder the
 * wallet signed over, from the same keys, so the signature verifies over exactly this. */
export async function finishedCreation(
  deps: Pick<VaultBuilderDeps, 'ledger' | 'prove' | 'network' | 'now'>,
  input: {
    readonly account: string;
    readonly keys: ReadonlyMap<string, Uint8Array>;
    readonly signature: SigningKeyLike;
  }
): Promise<{ proven: Uint8Array; bytesWritten: number }> {
  const L = deps.ledger;
  const { update } = buildCreationInsert(L, {
    address: input.account.toLowerCase(),
    counter: 0n,
    onChain: CREATION_STEPS.first,
    keys: input.keys,
    steps: CREATION_STEPS
  });
  const signed = update.addSignature(0n, ledgerSigningKey(input.signature));
  const ttl = new Date((deps.now ?? Date.now)() + INTENT_LIFETIME_MS);
  const tx = L.Transaction.fromParts(
    deps.network,
    undefined,
    undefined,
    L.Intent.new(ttl).addMaintenanceUpdate(signed)
  );
  const bytesWritten = Number(tx.cost(L.LedgerParameters.initialParameters()).bytesWritten);
  const tooBig = overTheCeiling(bytesWritten, "the second step of the account's creation");
  if (tooBig !== null) throw new Error(tooBig);
  const proven = await deps.prove(tx);
  return { proven: proven.serialize(), bytesWritten };
}

/** A company's creation carried again, the same deploy and the same signed second step each in a fresh transaction,
 * so nothing is made or signed again. @throws unless each is one deploy, or one update of the account it creates. */
export async function creationCarriedAgain(
  deps: Pick<VaultBuilderDeps, 'ledger' | 'prove' | 'network' | 'now'>,
  input: { readonly deploy: Uint8Array; readonly insert: Uint8Array }
): Promise<{ account: string; deploy: Uint8Array; insert: Uint8Array }> {
  const L = deps.ledger;
  const onlyAction = (bytes: Uint8Array, what: string): ContractAction<Proof> => {
    let tx: Transaction<SignatureEnabled, Proof, PreBinding>;
    try {
      tx = L.Transaction.deserialize('signature', 'proof', 'pre-binding', bytes);
    } catch {
      throw new Error(`${what} is not a transaction this device can read, so nothing was carried again.`);
    }
    const intents = tx.intents instanceof Map ? [...tx.intents.values()] : [];
    const actions = intents.length === 1 ? intents[0]?.actions : null;
    const action = Array.isArray(actions) && actions.length === 1 ? actions[0] : undefined;
    if (action === undefined || tx.guaranteedOffer || tx.fallibleOffer) {
      throw new Error(`${what} does more than one thing, so nothing was carried again.`);
    }
    return action;
  };
  const deploy = onlyAction(input.deploy, 'the deploy');
  if (!('initialState' in deploy) || 'entryPoint' in deploy) {
    throw new Error('the deploy does something other than deploy a contract, so nothing was carried again.');
  }
  const update = onlyAction(input.insert, 'the second step');
  if (!('dataToSign' in update) || !('signatures' in update)) {
    throw new Error('the second step is not an update of a contract, so nothing was carried again.');
  }
  const account = String(deploy.address).toLowerCase();
  if (String(update.address).toLowerCase() !== account) {
    throw new Error('the second step is for another account than the deploy creates, so nothing was carried again.');
  }
  const ttl = new Date((deps.now ?? Date.now)() + INTENT_LIFETIME_MS);
  const deployTx = L.Transaction.fromParts(deps.network, undefined, undefined, L.Intent.new(ttl).addDeploy(deploy));
  const insertTx = L.Transaction.fromParts(
    deps.network,
    undefined,
    undefined,
    L.Intent.new(ttl).addMaintenanceUpdate(update)
  );
  return {
    account,
    deploy: (await deps.prove(deployTx)).serialize(),
    insert: (await deps.prove(insertTx)).serialize()
  };
}
