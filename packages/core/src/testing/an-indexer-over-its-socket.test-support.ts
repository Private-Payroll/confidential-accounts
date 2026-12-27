/** An indexer that names its newest block over HTTP and ends each subscription at once, or never, keeping what was asked. */
import { vi } from 'vitest';

interface Said {
  readonly id?: string;
  readonly type?: string;
  readonly payload?: { readonly variables?: Record<string, unknown> };
}

/** Puts the stand-in where `fetch` and `WebSocket` are, until `vi.unstubAllGlobals`; answers what each subscription asked. */
export function anIndexerOverItsSocket(
  block: Readonly<Record<string, unknown>> | null,
  dust: 'answers' | 'stays silent' = 'answers'
): readonly Record<string, unknown>[] {
  const asked: Record<string, unknown>[] = [];
  const answerTo = (said: Said): unknown => {
    if (said.type === 'connection_init') return { type: 'connection_ack' };
    if (said.type !== 'subscribe') return null;
    asked.push(said.payload?.variables ?? {});
    return dust === 'answers' ? { id: said.id, type: 'complete' } : null;
  };
  vi.stubGlobal('fetch', async () => Response.json({ data: { block } }));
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
      constructor(_url: string, protocols: string | string[] = []) {
        super();
        this.protocol = [protocols].flat()[0] ?? '';
        queueMicrotask(() => {
          this.readyState = 1;
          this.onopen?.(new Event('open'));
        });
      }
      send(raw: string): void {
        const said: Said = JSON.parse(raw);
        const answer = answerTo(said);
        if (answer === null) return;
        queueMicrotask(() => this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(answer) })));
      }
      close(): void {
        this.readyState = 3;
        this.onclose?.(Object.assign(new Event('close'), { code: 1000, reason: '', wasClean: true }));
      }
    }
  );
  return asked;
}
