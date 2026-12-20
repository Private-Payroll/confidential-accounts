/** A proposal nothing can carry closed on the company's account, which anyone may do and which reads no private state. */
import type { Proposal } from '../../../contracts/managed/contract/index.js';
import { CLOCK_AHEAD_SECONDS } from '../../../src/core/proposal-filing.js';
import { surelyPastItsTime, timeEndsOf, voidedByARemoval } from '../../../src/midnight/proposal-past-its-time.js';
import { SPENDS_NO_COIN } from './contract-call-built.js';
import { bytesOf } from './governance-payload.js';
import type { GovernedCallDeps } from './governed-call-builder.js';
import type { AccountCallChain } from './governed-call-wire.js';
import { throwawayKeys } from './vault-builder.js';

/** A close refused before it is built: the chain does not hold the proposal open past its time, or voided. */
export class NotClosable extends Error {
  readonly nothingWasSent = true;
  constructor(why: string) {
    super(`this proposal cannot be closed: ${why}. Nothing was built or sent.`);
    this.name = 'NotClosable';
  }
}

/** The proposal the chain holds open under `id`, as the account stores it, and the account's removals so far. */
const openRecordOf = (
  deps: Pick<GovernedCallDeps, 'accountLedger' | 'runtimeState'>,
  chain: AccountCallChain,
  id: Uint8Array
): { readonly record: Proposal; readonly removals: bigint } => {
  if (deps.accountLedger === undefined) throw new NotClosable("this device cannot read the company's account");
  const ledger = deps.accountLedger(deps.runtimeState.deserialize(chain.accountState).data);
  if (!ledger.proposals.member(id)) throw new NotClosable('the chain holds no such proposal open');
  return { record: ledger.proposals.lookup(id), removals: ledger.removals };
};

/**
 * Builds and proves `closeDeadProposal` for a proposal the chain holds open and voided by a removal, or past its time by
 * this device's clock less a clock running ahead; the account checks both again against the block.
 * @throws NotClosable when the chain does not hold it open past its time or voided.
 */
export async function buildExpiredClose(
  deps: GovernedCallDeps,
  input: { readonly account: string; readonly proposal: string; readonly chain: AccountCallChain }
): Promise<{ proven: Uint8Array }> {
  const id = bytesOf("proposal's identity", input.proposal);
  const { record, removals } = openRecordOf(deps, input.chain, id);
  if (
    !voidedByARemoval(record, removals) &&
    !surelyPastItsTime(record, BigInt(Math.floor((deps.now ?? Date.now)() / 1000)))
  ) {
    const ends = new Date(Number(timeEndsOf(record)) * 1000).toISOString();
    throw new NotClosable(
      `its time ends at ${ends}, and a close waits ${CLOCK_AHEAD_SECONDS / 60} minutes past it for the chain to agree`
    );
  }
  const { coinPublicKey, encryptionPublicKey } = throwawayKeys(deps);
  const built = await deps.contracts.buildCall(
    deps.accountZkConfig,
    {
      compiledContract: deps.accountCompiled,
      circuitId: 'closeDeadProposal',
      contractAddress: input.account,
      coinPublicKey,
      network: deps.network,
      read: { contract: input.chain.accountState, zswap: SPENDS_NO_COIN, parameters: input.chain.parameters },
      args: [id]
    },
    encryptionPublicKey
  );
  const proven = await deps.prove(built.private.unprovenTx, 'closeDeadProposal');
  return { proven: proven.serialize() };
}
