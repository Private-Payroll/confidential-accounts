/** Everything the chain has done to one contract, oldest first, with the state each step left. A history that did not
 * reach the contract's latest transaction is an error: a short one could leave out the change that matters. */
import { fromHex, HEX64 } from '../core/crypto.js';
import { messageOf } from '../core/what-was-thrown.js';
import { type ActionsWording, everyActionOf, latestActionOf } from './contract-actions.js';
import { theGlobalSocket } from './indexer-queries.js';
import { bare, type IndexerSocket } from './note-index.js';
import { type PartResult, partResultsIn } from './part-results.js';

const HEX = /^([0-9a-f]{2})*$/u;

/** One step of a contract's history, as the indexer serves it. */
export interface ContractHistoryEntry {
  readonly kind: 'deploy' | 'call' | 'update';
  readonly transaction: string;
  /** The contract's state after the whole block the step is in, as bytes; every step in that block has the same. */
  readonly state: Uint8Array;
  /** The block the step's transaction is in: its height, and the time its author set for it, in milliseconds. */
  readonly block: { readonly height: number; readonly at: number };
  /** For a call, the name of the circuit it called, as the indexer names the call's entry point; absent for a deploy or an update. */
  readonly entryPoint?: string;
  /** Whether the step's transaction succeeded in full: false too for one whose result the indexer does not give. */
  readonly succeeded: boolean;
  /** For a transaction applied only in part, the result of each of its parts as far as the indexer serves them. */
  readonly parts?: readonly PartResult[];
  /**
   * For a call, the bytes of its whole transaction, as the indexer serves them. Every step of one transaction carries
   * the same bytes.
   */
  readonly raw?: Uint8Array;
}

export interface ContractHistory {
  of(address: string): Promise<ContractHistoryEntry[]>;
  /**
   * The hash of the contract's latest transaction, as the indexer names it. A caller reads the history again only when
   * this changes.
   */
  latest(address: string): Promise<string>;
}

const KINDS: Readonly<Record<string, ContractHistoryEntry['kind']>> = {
  ContractDeploy: 'deploy',
  ContractCall: 'call',
  ContractUpdate: 'update'
};

/** What the history asks the indexer for on each action. */
const HISTORY_FIELDS =
  '{ __typename state stateAt { height } transaction { hash raw block { height timestamp } ' +
  '... on RegularTransaction { transactionResult { status segments { id success } } } } ... on ContractCall { entryPoint } }';

/** How a contract's history words each refusal. */
const HISTORY_WORDING: ActionsWording = {
  latestUnasked: (indexerUrl, cause) =>
    `the indexer at ${indexerUrl} could not be asked for this contract's latest transaction ` +
    `(${messageOf(cause)}). Read again.`,
  latestUnaskable: (said) => `the indexer will not take the question for this contract's latest transaction: ${said}.`,
  latestRefused: (said) => `the indexer refused the question for this contract's latest transaction: ${said}.`,
  noneHeld: 'the indexer holds no transaction for this contract. Read again shortly.',
  latestUnhashed:
    "the indexer named this contract's latest transaction without a hash of sixty-four " +
    'hex characters, so there is nothing to know its history is complete by. Read again.',
  stoppedShort: (why, seen) =>
    `the indexer's history of this contract stopped before its latest transaction (${why}), after ` +
    `${seen} step(s). A history known to be short is not used. Read again.`,
  cannotOpen: (indexerWsUrl, cause) =>
    `the indexer's subscription at ${indexerWsUrl} could not be opened (${messageOf(cause)}).`,
  listUnaskable: (said) => `the indexer will not take the question for this contract's history: ${said}.`,
  listRefused: (said) => `the indexer refused the question for this contract's history: ${said}.`
};

/** The history of a contract, read over the indexer this deployment names. */
export function indexerContractHistory(
  indexerUrl: string,
  indexerWsUrl: string,
  deps: {
    post?: typeof fetch;
    open?: (url: string, protocol: string) => IndexerSocket;
    timeoutMs?: number;
    /** How long after the latest transaction's actions stop arriving the history is closed. */
    settleMs?: number;
  } = {}
): ContractHistory {
  const post = deps.post ?? fetch;
  const open = deps.open ?? theGlobalSocket;
  const timeoutMs = deps.timeoutMs ?? 60_000;
  const settleMs = deps.settleMs ?? 500;

  return {
    latest: (address) => latestActionOf(post, indexerUrl, address, HISTORY_WORDING),
    async of(address) {
      const last = await latestActionOf(post, indexerUrl, address, HISTORY_WORDING);
      let reachedLast = false;
      return everyActionOf<ContractHistoryEntry>(
        open,
        indexerWsUrl,
        address,
        HISTORY_FIELDS,
        timeoutMs,
        HISTORY_WORDING,
        (action, step) => {
          const hash = bare(String(action?.transaction?.hash ?? ''));
          const kind = KINDS[String(action?.__typename ?? '')];
          const state = bare(String(action?.state ?? ''));
          if (!HEX64.test(hash)) {
            step.short('a step without a transaction hash of sixty-four hex characters');
            return;
          }
          if (kind === undefined) {
            step.short(`a step of a kind this does not know (${String(action?.__typename)})`);
            return;
          }
          if (state === '' || !HEX.test(state)) {
            step.short('a step whose state is not hex');
            return;
          }
          const height = action?.transaction?.block?.height;
          const at = action?.transaction?.block?.timestamp;
          if (
            typeof height !== 'number' ||
            !Number.isSafeInteger(height) ||
            height < 0 ||
            typeof at !== 'number' ||
            !Number.isSafeInteger(at) ||
            at < 0
          ) {
            step.short('a step whose block has no height or time');
            return;
          }
          /* At a ledger hard fork the indexer serves the latest action again, translated and dated at the fork block.
           * No new step is added, as the chain took none; that transaction's steps take the new state. */
          const dated = action?.stateAt?.height;
          if (typeof dated !== 'number' || !Number.isSafeInteger(dated) || dated < 0) {
            step.short('a step whose state is not dated at a block');
            return;
          }
          const reEmitted = dated > height;
          const named = action?.entryPoint;
          const entryPoint = typeof named === 'string' ? named : '';
          if (kind === 'call' && entryPoint === '') {
            step.short('a call whose entry point is not named');
            return;
          }
          const served = action?.transaction?.raw;
          const raw = typeof served === 'string' ? bare(served) : '';
          if (kind === 'call' && (raw === '' || !HEX.test(raw))) {
            step.short("a call whose transaction's bytes are not hex");
            return;
          }
          const result = action?.transaction?.transactionResult;
          const succeeded = result?.status === 'SUCCESS';
          const parts = result?.status === 'PARTIAL_SUCCESS' ? (partResultsIn(result.segments) ?? []) : undefined;
          if (reEmitted) {
            const translated = fromHex(state);
            step.seen.forEach((s, i) => {
              if (s.transaction === hash) step.seen[i] = { ...s, state: translated };
            });
          } else
            step.seen.push({
              kind,
              transaction: hash,
              state: fromHex(state),
              block: { height, at },
              ...(kind === 'call' ? { entryPoint, raw: fromHex(raw) } : {}),
              succeeded,
              ...(parts === undefined ? {} : { parts })
            });
          /* One transaction can act on a contract more than once, and the latest may be such a one, so the list is
           * closed a moment after the latest transaction's actions stop arriving rather than at the first of them. */
          if (hash === last || reachedLast) {
            reachedLast = true;
            step.settleAfter(settleMs);
          }
        }
      );
    }
  };
}
