/** An indexer that names its newest block over HTTP and ends each subscription at once, or never, keeping what was asked. */
import { vi } from 'vitest';

/** One question put to the indexer: the query's text and its variables. */
export interface Asked {
  readonly query: string;
  readonly variables: Readonly<Record<string, unknown>>;
}
type Data = Readonly<Record<string, unknown>>;

interface Said {
  readonly id?: string;
  readonly type?: string;
  readonly payload?: Partial<Asked>;
}

const askedIn = (payload: Partial<Asked> | undefined): Asked => ({
  query: payload?.query ?? '',
  variables: payload?.variables ?? {}
});

/** Answers one subscription: tells it data through `next`, and says what is called as it ends, or that it ends at once. */
export type Subscribed = (asked: Asked, next: (data: Data) => void) => (() => void) | 'complete';

/** Puts a socket that opens at once, and answers each subscription so, where `WebSocket` is, until `vi.unstubAllGlobals`. */
export function stubTheWebSocket(subscribed: Subscribed): void {
  vi.stubGlobal(
    'WebSocket',
    class extends EventTarget {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;
      readyState = 0;
      binaryType = 'arraybuffer';
      readonly protocol: string;
      onopen: ((e: Event) => void) | null = null;
      onmessage: ((e: MessageEvent) => void) | null = null;
      onclose: ((e: Event) => void) | null = null;
      onerror: ((e: Event) => void) | null = null;
      readonly #ends = new Map<string, () => void>();
      constructor(_url: string, protocols: string | string[] = []) {
        super();
        this.protocol = [protocols].flat()[0] ?? '';
        queueMicrotask(() => {
          this.readyState = 1;
          this.onopen?.(new Event('open'));
        });
      }
      #say(word: Data): void {
        queueMicrotask(() => this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(word) })));
      }
      send(raw: string): void {
        const { type, id = '', payload }: Said = JSON.parse(raw);
        if (type === 'connection_init') this.#say({ type: 'connection_ack' });
        if (type === 'ping') this.#say({ type: 'pong' });
        if (type === 'complete') this.#ends.get(id)?.();
        if (type !== 'subscribe') return;
        const ends = subscribed(askedIn(payload), (data) => this.#say({ id, type: 'next', payload: { data } }));
        if (ends === 'complete') this.#say({ id, type: 'complete' });
        else this.#ends.set(id, ends);
      }
      close(): void {
        this.readyState = 3;
        for (const end of this.#ends.values()) end();
        this.onclose?.(Object.assign(new Event('close'), { code: 1000, reason: '', wasClean: true }));
      }
    }
  );
}

/**
 * Puts the stand-in where `fetch` and `WebSocket` are, until `vi.unstubAllGlobals`.
 *
 * @param block The newest block, or what answers each query.
 * @param dust Whether a subscription is ended or left silent, or what each one is told before it ends.
 * @returns The variables of every subscription, as they come.
 */
export function anIndexerOverItsSocket(
  block: Data | null | ((asked: Asked) => Data),
  dust: 'answers' | 'stays silent' | ((asked: Asked) => readonly Data[]) = 'answers'
): readonly Record<string, unknown>[] {
  const asked: Record<string, unknown>[] = [];
  vi.stubGlobal('fetch', async (_: unknown, init?: { readonly body?: string | Uint8Array }) => {
    const body = init?.body ?? '{}';
    const said: Partial<Asked> = JSON.parse(typeof body === 'string' ? body : new TextDecoder().decode(body));
    return Response.json({ data: typeof block === 'function' ? block(askedIn(said)) : { block } });
  });
  stubTheWebSocket(({ query, variables }, next) => {
    asked.push(variables);
    if (dust === 'stays silent') return () => undefined;
    if (typeof dust === 'function') for (const data of dust({ query, variables })) next(data);
    return 'complete';
  });
  return asked;
}
