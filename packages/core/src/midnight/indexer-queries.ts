/** The questions asked of Midnight's indexer about a vault. Each answer is read whole and refused when it is
 * unreadable or incomplete, since a short one would say a note was never created when the chain holds it. */
import { type Hex, HEX64 } from '../core/crypto.js';
import { shownAddress } from '../core/networks.js';
import { messageOf } from '../core/what-was-thrown.js';
import { type ActionsWording, everyActionOf, latestActionOf } from './contract-actions.js';
import {
  bare,
  everyThingSaid,
  named,
  type NoteEvents,
  NoteIndexRefused,
  NoteIndexUnaskable,
  NoteIndexUnreadable,
  type ServedEvent,
  theQuestionCannotBeAsked,
  type VaultTransactions
} from './note-index.js';

/** What the indexer answers a query with, nothing in it checked. */
interface Answered<Data> {
  readonly errors?: unknown;
  readonly data?: Data | null;
}

/** One transaction as the indexer lists it, each field checked where it is read. */
interface ListedTransaction {
  readonly hash?: unknown;
  readonly transactionResult?: { readonly status?: unknown; readonly segments?: unknown } | null;
  readonly contractActions?: unknown;
}

/** How the vault's transaction list words each refusal. */
const VAULT_WORDING: ActionsWording = {
  latestUnasked: (indexerUrl, cause) =>
    `the indexer at ${indexerUrl} could not be asked for this vault's latest transaction ` +
    `(${messageOf(cause)}). Check this machine can reach the ` +
    'indexer, then read again.',
  latestUnaskable: (said) =>
    `the indexer will not take the question for this vault's latest transaction: ${said}. ` +
    'Asking again changes nothing; this client and that indexer are out of step.',
  latestRefused: (said) => `the indexer refused the question for this vault's latest transaction: ${said}.`,
  noneHeld:
    'the indexer holds no transaction for this vault. A vault the node has just finalised can ' +
    'be missing from the indexer for a moment; read again shortly.',
  latestUnhashed:
    'the indexer named this vault\x27s latest transaction without a hash of sixty-four hex ' +
    'characters, so there is nothing to know the list is complete by. Read again.',
  stoppedShort: (why, seen) =>
    `the indexer's list of this vault's transactions stopped before the latest one (${why}), ` +
    `after ${seen} transaction(s). A list known to be short is not used. Read again.`,
  cannotOpen: (indexerWsUrl, cause) =>
    `the indexer's subscription at ${indexerWsUrl} could not be opened ` + `(${messageOf(cause)}). Read again.`,
  listUnaskable: (said) =>
    `the indexer will not take the question for this vault's transactions: ${said}. ` +
    'Asking again changes nothing; this client and that indexer are out of step.',
  listRefused: (said) => `the indexer refused the question for this vault's transactions: ${said}.`
};

/** The zswap events of one transaction, by hash or identifier, each deserialised whole. One that does not deserialise
 * stops the read: a skipped event is the one that would have answered. */
export function indexerNoteEvents(indexerUrl: string, post: typeof fetch = fetch): NoteEvents {
  return {
    async eventsOf(tx) {
      const where = named(tx);
      const offset = 'hash' in tx ? { hash: bare(tx.hash) } : { identifier: bare(tx.identifier) };
      let body: Answered<{ readonly transactions?: unknown }> | null;
      try {
        const res = await post(indexerUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            query:
              'query ($offset: TransactionOffset!) { transactions(offset: $offset) ' +
              '{ hash zswapLedgerEvents { raw } } }',
            variables: { offset }
          }),
          signal: AbortSignal.timeout(30_000)
        });
        if (!res.ok) {
          throw new Error(`the indexer answered HTTP ${res.status}`);
        }
        body = await res.json();
      } catch (cause) {
        throw new NoteIndexUnreadable(
          `the indexer at ${shownAddress(indexerUrl)} could not be asked about ${where} ` +
            `(${messageOf(cause)}). That is not an answer about the ` +
            'note. Check this machine can reach the indexer, then read again.',
          { cause }
        );
      }

      if (Array.isArray(body?.errors) && body.errors.length > 0) {
        const said = everyThingSaid(body.errors);
        if (theQuestionCannotBeAsked(body.errors)) {
          throw new NoteIndexUnaskable(
            `the indexer will not take this question about ${where}: ${said}. That is not the ` +
              'chain being slow and it is not the chain saying no about the note - it is this ' +
              'client asking for something the indexer does not have, so asking again changes ' +
              'nothing. Nothing is recorded.'
          );
        }
        throw new NoteIndexUnreadable(`the indexer refused the question about ${where}: ${said}. Nothing is recorded.`);
      }
      const txs = body?.data?.transactions;
      if (!Array.isArray(txs)) {
        throw new NoteIndexUnreadable(
          `the indexer's answer about ${where} is not a list of transactions. Nothing is recorded.`
        );
      }
      if (txs.length === 0) {
        throw new NoteIndexUnreadable(
          `the indexer does not hold ${where}. If it was only just finalised, the indexer may ` +
            'not have caught up: read again shortly. If it never landed, there is no note.'
        );
      }
      if (txs.length > 1) {
        throw new NoteIndexRefused(
          `the indexer holds ${txs.length} transactions for ${where}, so this answer is not about ` +
            'one transaction and nothing is recorded from it. If the transaction was named by its ' +
            'identifier, name it by its hash instead.'
        );
      }

      return servedEventsOf(where, txs[0]?.zswapLedgerEvents);
    }
  };
}

/** The events one transaction's answer serves, each deserialised whole by the ledger; one it cannot read stops the
 * read, because a skipped event could be the one that answers. */
async function servedEventsOf(where: string, served: unknown): Promise<ServedEvent[]> {
  const { Event } = await import('@midnightntwrk/midnight-js-protocol/v9');
  if (!Array.isArray(served)) {
    throw new NoteIndexUnreadable(`the indexer's answer about ${where} carries no event list. Nothing is recorded.`);
  }
  return served.map((e: { readonly raw?: unknown } | null, i: number): ServedEvent => {
    const hex = bare(String(e?.raw ?? ''));
    if (!/^(?:[0-9a-f]{2})+$/.test(hex)) {
      throw new NoteIndexUnreadable(`event ${i + 1} of ${where} is not hex. Nothing is recorded.`);
    }
    let event: ReturnType<typeof Event.deserialize>;
    try {
      event = Event.deserialize(Uint8Array.from(Buffer.from(hex, 'hex')));
    } catch (cause) {
      throw new NoteIndexUnreadable(
        `event ${i + 1} of ${where} did not deserialise as a ledger event ` +
          `(${messageOf(cause)}). A skipped event could be the one ` +
          'that answers, so nothing is recorded.',
        { cause }
      );
    }
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- each kind of event has its own fields, and a reader asks the tag first
    const details = event.content as ServedEvent['details'];
    return { transactionHash: String(event.source.transactionHash), details };
  });
}

/** One transaction found by an identifier this device worked out itself from its parts. Binding it and adding the fee
 * leave those as they were, so a page finds the very one its wallet signed without being told its hash. */
export interface TransactionByIdentifier {
  /** The hash of the transaction as the chain finalised it, fee and all. */
  readonly hash: string;
  /** `SUCCESS`, `PARTIAL_SUCCESS` or `FAILURE` as the indexer reports it; null when it reports none. */
  readonly status: string | null;
  /** Each part's own result, which the indexer reports for a partial success only; null when it reports none. */
  readonly segments: readonly { readonly id: number; readonly success: boolean }[] | null;
  /** Every contract the transaction called or deployed, and the circuit it called (null for a deploy). */
  readonly calls: readonly { readonly address: string; readonly entryPoint: string | null }[];
}

/** Every transaction the indexer lists under one identifier, with its results and contract calls. Refuses, rather than
 * answering "none", when the indexer will not answer: that is not a transaction that never landed. */
export function indexerTransactionsByIdentifier(
  indexerUrl: string,
  post: typeof fetch = fetch
): { byIdentifier(identifier: string): Promise<TransactionByIdentifier[]> } {
  return {
    async byIdentifier(identifier) {
      const where = named({ identifier: identifier as Hex });
      let body: Answered<{ readonly transactions?: unknown }> | null;
      try {
        const res = await post(indexerUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            query:
              'query ($offset: TransactionOffset!) { transactions(offset: $offset) { hash ' +
              '... on RegularTransaction { transactionResult { status segments { id success } } } ' +
              'contractActions { address ... on ContractCall { entryPoint } } } }',
            variables: { offset: { identifier: bare(identifier) } }
          }),
          signal: AbortSignal.timeout(30_000)
        });
        if (!res.ok) {
          throw new Error(`the indexer answered HTTP ${res.status}`);
        }
        body = await res.json();
      } catch (cause) {
        throw new NoteIndexUnreadable(
          `the indexer at ${shownAddress(indexerUrl)} could not be asked about ${where} ` +
            `(${messageOf(cause)}). That is not an answer about whether it landed.`,
          { cause }
        );
      }
      if (Array.isArray(body?.errors) && body.errors.length > 0) {
        const said = everyThingSaid(body.errors);
        if (theQuestionCannotBeAsked(body.errors)) {
          throw new NoteIndexUnaskable(`the indexer will not take this question about ${where}: ${said}.`);
        }
        throw new NoteIndexUnreadable(`the indexer refused the question about ${where}: ${said}.`);
      }
      const txs = body?.data?.transactions;
      if (!Array.isArray(txs)) {
        throw new NoteIndexUnreadable(`the indexer's answer about ${where} is not a list of transactions.`);
      }
      return txs.map((tx: ListedTransaction | null): TransactionByIdentifier => ({
        hash: bare(String(tx?.hash ?? '')),
        status: typeof tx?.transactionResult?.status === 'string' ? tx.transactionResult.status : null,
        segments: Array.isArray(tx?.transactionResult?.segments)
          ? tx.transactionResult.segments
              .filter(
                (g: { id?: unknown; success?: unknown } | null): g is { id: number; success: boolean } =>
                  Number.isInteger(g?.id) && typeof g?.success === 'boolean'
              )
              .map((g) => ({ id: g.id, success: g.success }))
          : null,
        calls: Array.isArray(tx?.contractActions)
          ? tx.contractActions.map((a: { address?: unknown; entryPoint?: unknown } | null) => ({
              address: bare(String(a?.address ?? '')),
              entryPoint: typeof a?.entryPoint === 'string' ? a.entryPoint : null
            }))
          : []
      }));
    }
  };
}

/** The part of a WebSocket this file uses. The global one, in Node and in a browser. */
export interface IndexerSocket {
  send(data: string): void;
  close(): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onclose: ((ev: unknown) => void) | null;
}

/** Opens the indexer's subscription with the WebSocket a browser and Node both carry. */
export const theGlobalSocket = (url: string, protocol: string): IndexerSocket =>
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the global socket, of which only this part is used
  new WebSocket(url, protocol) as IndexerSocket;

/** Every transaction that acted on a vault, whole only once the newest, asked for over HTTP, has come past on the
 * subscription. A list short of it is an error: it would deny a note the chain holds. */
export function indexerVaultTransactions(
  indexerUrl: string,
  indexerWsUrl: string,
  deps: {
    post?: typeof fetch;
    open?: (url: string, protocol: string) => IndexerSocket;
    timeoutMs?: number;
  } = {}
): VaultTransactions {
  const post = deps.post ?? fetch;
  const open = deps.open ?? theGlobalSocket;
  const timeoutMs = deps.timeoutMs ?? 60_000;
  return {
    async of(vault) {
      const last = await latestActionOf(post, indexerUrl, vault, VAULT_WORDING);
      const list = await everyActionOf<Hex>(
        open,
        indexerWsUrl,
        vault,
        '{ transaction { hash } }',
        timeoutMs,
        VAULT_WORDING,
        (action, step) => {
          const hash = bare(String(action?.transaction?.hash ?? ''));
          if (!HEX64.test(hash)) {
            step.short('a transaction without a hash of sixty-four hex characters');
            return;
          }
          if (!step.seen.includes(hash as Hex)) step.seen.push(hash as Hex);
          if (hash === last) step.finish([...step.seen].reverse());
        }
      );
      return list;
    }
  };
}

/** How many vaults' histories one request asks: the indexer's default query complexity (200) over the seven fields
 * each vault's part of the request names. */
export const HISTORIES_AT_ONCE = 28;

/** The most actions asked for one contract in a query; the indexer may list fewer, newest first. */
export const ACTIONS_LISTED = 500;

/** Every transaction that acted on each of many vaults, with its zswap events, asked in one request. */
export interface VaultHistories {
  /** For each vault, the zswap events of every transaction that acted on it, or null where one request cannot vouch
   * the list is whole. Throws `NoteIndexUnaskable` or `NoteIndexUnreadable`. */
  eventsOfEvery(vaults: readonly Hex[]): Promise<readonly (readonly ServedEvent[] | null)[]>;
}

/** The indexer's answer to every vault's actions, newest first, each carrying its transaction's events, by alias. */
export function indexerVaultHistories(indexerUrl: string, post: typeof fetch = fetch): VaultHistories {
  return {
    async eventsOfEvery(vaults) {
      if (vaults.length === 0) return [];
      const data = await historiesAnswered(indexerUrl, post, vaults);
      const read: (readonly ServedEvent[] | null)[] = [];
      for (let i = 0; i < vaults.length; i++) read.push(await historyServed(data, i));
      return read;
    }
  };
}

async function historiesAnswered(
  indexerUrl: string,
  post: typeof fetch,
  vaults: readonly Hex[]
): Promise<Record<string, unknown>> {
  const where = `the transactions of ${vaults.length} vault(s)`;
  const query =
    `query (${vaults.map((_, i) => `$a${i}: HexEncoded!`).join(', ')}) { ` +
    vaults
      .map(
        (_, i) =>
          `c${i}: contract(address: $a${i}) { actions(limit: ${ACTIONS_LISTED}) ` +
          '{ __typename transaction { hash zswapLedgerEvents { raw } } } }'
      )
      .join(' ') +
    ' }';
  const variables = Object.fromEntries(vaults.map((v, i) => [`a${i}`, bare(v)]));
  let body: Answered<object> | null;
  try {
    const res = await post(indexerUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(60_000)
    });
    if (!res.ok) throw new Error(`the indexer answered HTTP ${res.status}`);
    body = await res.json();
  } catch (cause) {
    throw new NoteIndexUnreadable(
      `the indexer at ${shownAddress(indexerUrl)} could not be asked for ${where} ` +
        `(${messageOf(cause)}). Check this machine can reach the indexer, then read again.`,
      { cause }
    );
  }
  const errors = body?.errors;
  if (Array.isArray(errors) && errors.length > 0) {
    const said = everyThingSaid(errors);
    if (theQuestionCannotBeAsked(errors))
      throw new NoteIndexUnaskable(`the indexer will not take the question for ${where}: ${said}.`);
    throw new NoteIndexUnreadable(`the indexer refused the question for ${where}: ${said}. Nothing is recorded.`);
  }
  const data = body?.data;
  if (typeof data !== 'object' || data === null)
    throw new NoteIndexUnreadable(`the indexer's answer for ${where} holds nothing. Nothing is recorded.`);
  return Object.fromEntries(Object.entries(data));
}

async function historyServed(data: Record<string, unknown>, i: number): Promise<ServedEvent[] | null> {
  if (!Object.hasOwn(data, `c${i}`)) {
    throw new NoteIndexUnreadable(
      "the indexer's answer left a vault out of a request that asked for it. Nothing is recorded."
    );
  }
  const contract = data[`c${i}`];
  if (contract === null) return null;
  const actions = typeof contract === 'object' && 'actions' in contract ? contract.actions : undefined;
  if (!Array.isArray(actions))
    throw new NoteIndexUnreadable('the indexer answered a vault with no list of actions. Nothing is recorded.');
  if (actions.length === 0 || actions[actions.length - 1]?.__typename !== 'ContractDeploy') return null;
  const seen = new Set<string>();
  const events: ServedEvent[] = [];
  for (const action of actions) {
    const hash = bare(String(action?.transaction?.hash ?? ''));
    if (!HEX64.test(hash)) {
      throw new NoteIndexUnreadable(
        "the indexer listed a vault's transaction without a hash of sixty-four hex characters. Nothing is recorded."
      );
    }
    if (seen.has(hash)) continue;
    seen.add(hash);
    events.push(...(await servedEventsOf(named({ hash: hash as Hex }), action.transaction.zswapLedgerEvents)));
  }
  return events;
}
