/** Every action the chain has taken on one contract, from its start, and the newest one, asked of Midnight's indexer. A
 * list that stopped short is refused, never handed back: it could leave out exactly the step a reader needed. */
import { HEX64 } from '../core/crypto.js';
import { shownAddress } from '../core/networks.js';
import {
  bare,
  everyThingSaid,
  type IndexerSocket,
  NoteIndexUnaskable,
  NoteIndexUnreadable,
  theQuestionCannotBeAsked
} from './note-index.js';

/** One action as the indexer serves it, every field unchecked until a reader checks it. */
export type ServedAction =
  | {
      readonly __typename?: unknown;
      readonly state?: unknown;
      /** The block the state is dated at: the action's own, or a later ledger hard fork's that translated it. */
      readonly stateAt?: { readonly height?: unknown };
      readonly entryPoint?: unknown;
      readonly transaction?: {
        readonly hash?: unknown;
        readonly raw?: unknown;
        readonly block?: { readonly height?: unknown; readonly timestamp?: unknown };
        readonly transactionResult?: { readonly status?: unknown; readonly segments?: unknown };
      };
    }
  | null
  | undefined;

/** An HTTP answer to the question for the newest action. */
type LatestAnswer =
  { errors?: unknown; data?: { contractAction?: { transaction?: { hash?: unknown } } | null } } | undefined;

/** One message on the indexer's subscription. */
type Frame = {
  type?: unknown;
  payload?: { errors?: unknown; data?: { contractActions?: ServedAction } } | unknown[];
} | null;

/** How each refusal reads for one kind of reader: the vault's list or a contract's history. */
export interface ActionsWording {
  /** The newest action could not be asked for at all. */
  readonly latestUnasked: (indexerUrl: string, cause: unknown) => string;
  /** The indexer will never take the question for the newest action. */
  readonly latestUnaskable: (said: string) => string;
  /** The indexer refused the question for the newest action this once. */
  readonly latestRefused: (said: string) => string;
  /** The indexer holds no action for the contract. */
  readonly noneHeld: string;
  /** The newest action came back without a readable transaction hash. */
  readonly latestUnhashed: string;
  /** The list stopped before the newest action, after `seen` entries. */
  readonly stoppedShort: (why: string, seen: number) => string;
  /** The subscription could not be opened. */
  readonly cannotOpen: (indexerWsUrl: string, cause: unknown) => string;
  /** The indexer will never take the question for the list. */
  readonly listUnaskable: (said: string) => string;
  /** The indexer refused the question for the list this once. */
  readonly listRefused: (said: string) => string;
}

/** The part of the wording a read of the list alone says. */
export type ListWording = Pick<ActionsWording, 'stoppedShort' | 'cannotOpen' | 'listUnaskable' | 'listRefused'>;

/** The hash of the newest transaction that acted on `address`: what tells a complete list from a short one.
 * @throws when the indexer cannot be reached, refuses, holds no action for it, or names one with no readable hash */
export async function latestActionOf(
  post: typeof fetch,
  indexerUrl: string,
  address: string,
  say: ActionsWording
): Promise<string> {
  let body: LatestAnswer;
  try {
    const res = await post(indexerUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        query: 'query ($a: HexEncoded!) { contractAction(address: $a) { transaction { hash } } }',
        variables: { a: bare(address) }
      }),
      signal: AbortSignal.timeout(30_000)
    });
    if (!res.ok) throw new Error(`the indexer answered HTTP ${res.status}`);
    body = await res.json();
  } catch (cause) {
    throw new NoteIndexUnreadable(say.latestUnasked(shownAddress(indexerUrl), cause), { cause });
  }
  const errors = body?.errors;
  if (Array.isArray(errors) && errors.length > 0) {
    const said = everyThingSaid(errors);
    throw theQuestionCannotBeAsked(errors)
      ? new NoteIndexUnaskable(say.latestUnaskable(said))
      : new NoteIndexUnreadable(say.latestRefused(said));
  }
  const action = body?.data?.contractAction;
  if (action == null) throw new NoteIndexUnreadable(say.noneHeld);
  const hash = bare(String(action.transaction?.hash ?? ''));
  if (!HEX64.test(hash)) throw new NoteIndexUnreadable(say.latestUnhashed);
  return hash;
}

/** What a reader can do with each action the subscription serves. */
export interface ActionStep<T> {
  /** What has been kept so far, in the order served. */
  readonly seen: T[];
  /** Refuse the whole list: it stopped, or served something unreadable, before the newest action. */
  short(why: string): void;
  /** Hand back `list` as complete. */
  finish(list: T[]): void;
  /** Hand back what has been kept once `ms` pass with no further call; a later call starts the wait again. */
  settleAfter(ms: number): void;
}

/** Every action on `address` from the start of the chain, `keep` deciding what is kept and when the list is complete.
 * @throws when the socket fails or ends, an answer cannot be read, the question is refused, or `timeoutMs` passes first */
export function everyActionOf<T>(
  open: (url: string, protocol: string) => IndexerSocket,
  indexerWsUrl: string,
  address: string,
  fields: string,
  timeoutMs: number,
  say: ListWording,
  keep: (action: ServedAction, step: ActionStep<T>) => void
): Promise<T[]> {
  return new Promise<T[]>((resolve, reject) => {
    const seen: T[] = [];
    let done = false;
    const clocks: { whole?: ReturnType<typeof setTimeout>; settle?: ReturnType<typeof setTimeout> } = {};
    let socket: IndexerSocket;
    const finish = (outcome: { list: T[] } | { error: Error }) => {
      if (done) return;
      done = true;
      clearTimeout(clocks.whole);
      clearTimeout(clocks.settle);
      try {
        socket.close();
      } catch {
        /* the answer is already decided */
      }
      if ('list' in outcome) resolve(outcome.list);
      else reject(outcome.error);
    };
    const short = (why: string) => finish({ error: new NoteIndexUnreadable(say.stoppedShort(why, seen.length)) });
    const step: ActionStep<T> = {
      seen,
      short,
      finish: (list) => finish({ list }),
      settleAfter: (ms) => {
        clearTimeout(clocks.settle);
        clocks.settle = setTimeout(() => finish({ list: [...seen] }), ms);
      }
    };
    clocks.whole = setTimeout(() => short(`no answer within ${Math.round(timeoutMs / 1000)}s`), timeoutMs);
    try {
      socket = open(indexerWsUrl, 'graphql-transport-ws');
    } catch (cause) {
      clearTimeout(clocks.whole);
      done = true;
      reject(new NoteIndexUnreadable(say.cannotOpen(shownAddress(indexerWsUrl), cause), { cause }));
      return;
    }
    socket.onopen = () => socket.send(JSON.stringify({ type: 'connection_init', payload: {} }));
    socket.onerror = () => short('the connection failed');
    socket.onclose = () => short('the indexer closed the connection');
    socket.onmessage = (ev) => {
      let m: Frame;
      try {
        m = JSON.parse(String(ev.data));
      } catch {
        short('an answer that is not JSON');
        return;
      }
      if (m?.type === 'connection_ack') {
        socket.send(
          JSON.stringify({
            id: '1',
            type: 'subscribe',
            payload: {
              query: `subscription ($a: HexEncoded!, $o: BlockOffset) { contractActions(address: $a, offset: $o) ${fields} }`,
              variables: { a: bare(address), o: { height: 0 } }
            }
          })
        );
        return;
      }
      const payload = m?.payload;
      const served = Array.isArray(payload) ? undefined : payload;
      if (m?.type === 'error' || (m?.type === 'next' && Array.isArray(served?.errors) && served.errors.length > 0)) {
        const listed = served?.errors;
        const errors: unknown[] = Array.isArray(payload) ? payload : Array.isArray(listed) ? listed : [];
        const said = everyThingSaid(errors);
        finish({
          error: theQuestionCannotBeAsked(errors)
            ? new NoteIndexUnaskable(say.listUnaskable(said))
            : new NoteIndexUnreadable(say.listRefused(said))
        });
        return;
      }
      if (m?.type === 'next') {
        keep(served?.data?.contractActions, step);
        return;
      }
      if (m?.type === 'complete') short('the subscription ended');
    };
  });
}
