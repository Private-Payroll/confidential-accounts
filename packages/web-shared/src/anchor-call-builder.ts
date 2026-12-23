/** The record anchor's two calls, an anchor and a recovery of it, built and proved on the signer's own device. */
import { bytesOf, toHex } from 'vaults-core/core/crypto.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { AnchorNotBuilt, anchorPure, rootOfHex } from 'vaults-core/midnight/account-anchors-read.js';
import { SPENDS_NO_COIN } from 'vaults-core/midnight/contract-calls.js';
import { HEX64 } from 'vaults-core/midnight/directory-change-shape.js';
import type { BatchHolders } from 'vaults-core/midnight/record-manifest.js';

import { signersRecord } from './account-record.js';
import { COMPANY_ADDRESS_NOT_VALID } from './company-address-refused.js';
import { digitsOf, governancePayloadOf } from './governance-payload.js';
import { type GovernedCallDeps, wipe } from './governed-call-builder.js';
import { RecordChangedByTheCall, theWitnessSaid } from './governed-call-refusals.js';
import type { AccountCallChain } from './governed-call-wire.js';
import { signerHalfOf, type SignerMaterial } from './private-state.js';
import { throwawayKeys } from './vault-builder.js';

/**
 * Where the anchor call lands in its transaction, read off it: a beaten call in the guaranteed section costs nothing,
 * while in the fallible one its fee is paid with the anchor not written.
 */
export function anchorPlacementOf(
  unproven: unknown,
  circuit: 'anchor' | 'recoverAnchor' = 'anchor'
): 'guaranteed' | 'fallible' | 'unread' {
  const intents =
    typeof unproven === 'object' && unproven !== null && 'intents' in unproven ? unproven.intents : undefined;
  if (!(intents instanceof Map)) return 'unread';
  const parts: Iterable<unknown> = intents.values();
  const calls: { readonly guaranteed: unknown; readonly fallible: unknown }[] = [];
  for (const intent of parts) {
    const actions = typeof intent === 'object' && intent !== null && 'actions' in intent ? intent.actions : undefined;
    if (!Array.isArray(actions)) return 'unread';
    const each: readonly unknown[] = actions;
    for (const a of each) {
      if (typeof a !== 'object' || a === null) return 'unread';
      const name = 'entryPoint' in a ? a.entryPoint : undefined;
      const named = name instanceof Uint8Array ? new TextDecoder().decode(name) : String(name);
      if (named !== circuit) return 'unread';
      calls.push({
        guaranteed: 'guaranteedTranscript' in a ? a.guaranteedTranscript : undefined,
        fallible: 'fallibleTranscript' in a ? a.fallibleTranscript : undefined
      });
    }
  }
  if (calls.length !== 1) return 'unread';
  const c = calls[0]!;
  if (c.fallible !== undefined && c.fallible !== null) return 'fallible';
  return c.guaranteed !== undefined && c.guaranteed !== null ? 'guaranteed' : 'unread';
}

/* An anchor only where a beaten call costs nothing; a recovery's checks exceed the guaranteed budget, so a beaten one
 * pays its fee and is read off the chain (`RoundOnChain.failedCalls`), said, and carried out again. */
const ANCHOR_CALL_MAY_LAND_IN: Readonly<Record<'anchor' | 'recoverAnchor', readonly ('guaranteed' | 'fallible')[]>> = {
  anchor: ['guaranteed'],
  recoverAnchor: ['guaranteed', 'fallible']
};

/** Where an anchor call this device built lands in its transaction, as read off it. */
export type AnchorPlacement = 'guaranteed' | 'fallible';

/**
 * One anchor call, built and proved here: the batch folded into the head this device read, refused before it is proved
 * unless it lands in the guaranteed section and the state given still holds that head.
 */
export async function buildAnchorCall(
  deps: GovernedCallDeps,
  input: {
    readonly account: string;
    readonly material: SignerMaterial;
    readonly chain: AccountCallChain;
    readonly previous: string;
    readonly batch: string;
    /** Who held the account as this device judged the batch, as its header names them; the call is refused unless they still do. */
    readonly held: Pick<BatchHolders, 'approvals' | 'signerRoot'>;
  }
): Promise<{ proven: Uint8Array }> {
  return { proven: (await buildAnAnchorCall(deps, input, 'anchor', [], {})).proven };
}

/**
 * One recovery of the record anchor under the approved `proposal`, refused in its own words unless its values and salt
 * make that proposal; handed back with the section of its transaction it lands in.
 */
export async function buildRecoverAnchorCall(
  deps: GovernedCallDeps,
  input: {
    readonly account: string;
    readonly material: SignerMaterial;
    readonly chain: AccountCallChain;
    readonly previous: string;
    readonly batch: string;
    readonly held: Pick<BatchHolders, 'approvals' | 'signerRoot'>;
    readonly resumesFrom: string;
    readonly latest: string;
    readonly lastRecovery: string;
    readonly proposal: string;
    readonly proposalSalt: string;
  }
): Promise<{ proven: Uint8Array; placement: AnchorPlacement }> {
  const resumesFrom = bytesOf('head it resumes from', String(input.resumesFrom).toLowerCase());
  const latest = digitsOf("recovery's last time", input.latest);
  const lastRecovery = bytesOf("latest recovery's head", String(input.lastRecovery).toLowerCase());
  const proposal = bytesOf('proposal', String(input.proposal).toLowerCase());
  const salt = bytesOf("proposal's salt", String(input.proposalSalt).toLowerCase());
  let made: Uint8Array;
  try {
    made = deps.accountPure.proposalIdOf(
      governancePayloadOf(deps, {
        kind: 'recover-anchor',
        resumesFrom: String(input.resumesFrom).toLowerCase(),
        latest: String(input.latest),
        lastRecovery: String(input.lastRecovery).toLowerCase(),
        batch: String(input.batch).toLowerCase()
      }),
      deps.accountPure.noVault(),
      salt
    );
  } catch (e) {
    throw new AnchorNotBuilt(messageOf(e).replace(/\.$/u, ''), { cause: e, recovery: true });
  }
  if (toHex(made) !== toHex(proposal)) {
    throw new AnchorNotBuilt(
      'the recovery this device was asked to carry out is not the proposal the signers approved: the head it ' +
        'resumes from, its last time, the latest recovery, its batch and its salt make another identity. Reload the page and carry it out again ' +
        "from the proposal's own file",
      { recovery: true }
    );
  }
  return buildAnAnchorCall(deps, input, 'recoverAnchor', [resumesFrom, latest, lastRecovery, proposal], {
    proposalSalt: salt
  });
}

/** An anchor call or a recovery, as the two builders above take them: the anchor's arguments first, then `more`. */
async function buildAnAnchorCall(
  deps: GovernedCallDeps,
  input: {
    readonly account: string;
    readonly material: SignerMaterial;
    readonly chain: AccountCallChain;
    readonly previous: string;
    readonly batch: string;
    readonly held: Pick<BatchHolders, 'approvals' | 'signerRoot'>;
  },
  circuit: 'anchor' | 'recoverAnchor',
  more: readonly (Uint8Array | bigint)[],
  answers: { readonly proposalSalt?: Uint8Array }
): Promise<{ proven: Uint8Array; placement: AnchorPlacement }> {
  const recovery = circuit === 'recoverAnchor';
  const account = String(input.account).toLowerCase();
  if (!HEX64.test(account)) throw new AnchorNotBuilt(COMPANY_ADDRESS_NOT_VALID, { recovery });
  anchorPure(deps);
  const previous = bytesOf('head', String(input.previous).toLowerCase());
  const batch = bytesOf('batch', String(input.batch).toLowerCase());
  if (!Number.isSafeInteger(input.held?.approvals) || input.held.approvals < 1) {
    throw new AnchorNotBuilt('the batch does not name the approvals the account required as it was judged', {
      recovery
    });
  }
  const approvals = BigInt(input.held.approvals);
  const signerRoot = rootOfHex(input.held.signerRoot);
  const record = signersRecord(
    signerHalfOf(input.material),
    answers,
    (field) =>
      new AnchorNotBuilt(
        `the ${circuit === 'anchor' ? 'anchor' : 'recovery'} call read "${field}" from this device, and it has never needed it. The company's contract is not the one this page was built for; reload the page`,
        { recovery }
      )
  );
  Object.freeze(record);
  try {
    const { coinPublicKey, encryptionPublicKey } = throwawayKeys(deps);
    let built: Awaited<ReturnType<GovernedCallDeps['contracts']['buildCall']>>;
    try {
      built = await deps.contracts.buildCall(
        deps.accountZkConfig,
        {
          compiledContract: deps.accountCompiled,
          circuitId: circuit,
          contractAddress: account,
          coinPublicKey,
          /* An anchor moves no coin. */
          network: deps.network,
          read: { contract: input.chain.accountState, zswap: SPENDS_NO_COIN, parameters: input.chain.parameters },
          initialPrivateState: record,
          args: [previous, batch, approvals, signerRoot, ...more]
        },
        encryptionPublicKey
      );
    } catch (e) {
      if (e instanceof AnchorNotBuilt) throw e;
      const said = theWitnessSaid(circuit, e);
      throw new AnchorNotBuilt(messageOf(said), { cause: e, recovery });
    }
    if (built.private.nextPrivateState !== record) throw new RecordChangedByTheCall(circuit);
    const placement = anchorPlacementOf(built.private.transaction, circuit);
    if (placement === 'unread') {
      throw new AnchorNotBuilt(
        'the transaction built is not one anchor call this device can read. Reload the page to use the current build',
        { recovery }
      );
    }
    if (!ANCHOR_CALL_MAY_LAND_IN[circuit].includes(placement)) {
      throw new AnchorNotBuilt(
        'the call would land where, if another device anchored first, its fee would be paid and nothing written. Reload the ' +
          'page and anchor again',
        { recovery }
      );
    }
    const proven = await deps.prove(built.private.unprovenTx, circuit);
    return { proven: proven.serialize(), placement };
  } finally {
    wipe(record);
  }
}
