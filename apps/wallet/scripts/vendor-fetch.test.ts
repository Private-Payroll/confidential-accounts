import { describe, expect, it } from 'vitest';

import { watched } from './vendor-fetch.mjs';

/* A download that says what has arrived, and is given up only when nothing arrives. */

const URL_OF = 'https://host.invalid/zswap/10/spend.prover';
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** An answer that sends one byte every `every` ms, `count` times, and then ends or says no more. */
const sending =
  (count: number, every: number, ends = true) =>
  async () =>
    new Response(
      new ReadableStream({
        async start(out) {
          for (let i = 0; i < count; i += 1) {
            await pause(every);
            out.enqueue(new Uint8Array([i]));
          }
          if (ends) out.close();
        }
      })
    );
const through = (from: typeof fetch) => {
  const lines: string[] = [];
  return { lines, fetch: watched(from, { log: (l) => void lines.push(l), silentMs: 200, everyMs: 50 }) };
};

describe('a watched download', () => {
  it('is named before it starts, told as it arrives, and not cut off for being long', async () => {
    const { lines, fetch } = through(sending(8, 60));
    const answer = await fetch(URL_OF);
    expect(new Uint8Array(await answer.arrayBuffer())).toHaveLength(8);
    expect(lines[0]).toContain('fetching zswap/10/spend.prover');
    // RED WHEN: a slow download is silent while it runs
    expect(lines.slice(1).join('\n')).toContain('so far');
  });

  it('is given up when no byte arrives for the limit, half way or before any answer', async () => {
    // RED WHEN: a stalled line is waited out without end
    await expect(through(sending(1, 10, false)).fetch(URL_OF)).rejects.toThrow(/no byte for/u);
    const never = () => new Promise<Response>(() => undefined);
    await expect(through(never).fetch(URL_OF)).rejects.toThrow(/no byte for/u);
  });

  it('hands on a refusal of the host as it came', async () => {
    const { fetch } = through(async () => new Response('no', { status: 404 }));
    expect((await fetch(URL_OF)).status).toBe(404);
  });
});
