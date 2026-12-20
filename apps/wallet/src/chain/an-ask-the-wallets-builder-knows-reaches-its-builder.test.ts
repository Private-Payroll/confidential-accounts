import { describe, expect, it } from 'vitest';

import { type AccountBuildingDeps, startAccountBuilder } from './account-builder.js';

/** What the builder answers each message with, in turn, over deps that refuse to load with a named error. */
const answersTo = async (messages: unknown[]): Promise<unknown[]> => {
  const answers: unknown[] = [];
  let listener: ((e: { data: unknown }) => void) | null = null;
  class NotLoaded extends Error {
    override name = 'NotLoaded';
  }
  startAccountBuilder(
    {
      addEventListener: (_t, l) => {
        listener = l;
      },
      postMessage: (m) => {
        if (typeof m === 'object' && m !== null && 'id' in m) answers.push(m);
      }
    },
    (): Promise<AccountBuildingDeps> => Promise.reject(new NotLoaded('the builder could not load'))
  );
  for (const data of messages) listener!({ data });
  await new Promise((r) => setTimeout(r, 0));
  return answers;
};

describe("THE WALLET'S ACCOUNT BUILDER READS EACH MESSAGE BY ITS KIND", () => {
  it('an ask of a kind it builds reaches its builder, one of any other kind is refused unbuilt, and a failure keeps its name', async () => {
    const answers = await answersTo([
      { id: 1, ask: 'founding-seal-standing' },
      { id: 2, ask: 'deploy' },
      { id: 3, ask: 'toString' },
      { ask: 'anchor' }
    ]);
    /* RED WHEN: an ask the builder knows is refused as unbuilt, or a failure loses its own name. */
    expect(answers[0]).toMatchObject({ id: 1, ok: false, name: 'NotLoaded' });
    /* RED WHEN: an unknown kind, or a name every object inherits, reaches a builder. */
    expect(answers.slice(1)).toEqual([
      { id: 2, ok: false, error: "the wallet's account builder was asked for something it does not build." },
      { id: 3, ok: false, error: "the wallet's account builder was asked for something it does not build." }
    ]);
  });
});
