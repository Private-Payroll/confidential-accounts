/** A merge built through the worker hands the vault's circuit each note at the place the chain's own events filed it. */
import { LedgerTransaction } from '@midnight-ntwrk/midnight-js-types';
import * as L from '@midnightntwrk/ledger-v9';
import { describe, expect, it } from 'vitest';

import { type EventOnTheWire, vaultNoteCommitment } from '../../../src/midnight/note-index.js';
import { unusedNotePlace } from '../../../src/midnight/vault-step-notes.js';
import { answeredTo, workerDepsWith } from '../../../src/testing/a-worker-built-with-only-what-a-test-hands-it.js';
import { fromHex, type NoteOnTheWire } from './vault-builder.js';
import { answerVaultAsk } from './vault-worker-entry.js';

const VAULT = 'ab'.repeat(32);
const TOKEN = '9b'.repeat(32);
const FIRST = { nonce: '11'.repeat(32), token: TOKEN, value: '120', createdIn: '0e'.repeat(32) };
const SECOND = { nonce: '12'.repeat(32), token: TOKEN, value: '100', createdIn: '0f'.repeat(32) };
const THIRD = { nonce: '13'.repeat(32), token: TOKEN, value: '30', createdIn: '1f'.repeat(32) };
const base64 = (s: string) => Buffer.from(s).toString('base64');
const bytes = (s: string) => new TextEncoder().encode(s);

const filedAt = async (
  note: typeof FIRST,
  place: number
): Promise<{ note: NoteOnTheWire; events: EventOnTheWire[] }> => {
  const coin = { nonce: note.nonce, token: note.token, value: BigInt(note.value) };
  const commitment = await vaultNoteCommitment(coin, VAULT);
  const details = { tag: 'zswapOutput', contract: VAULT, mtIndex: String(place), commitment };
  return { note, events: [{ transactionHash: note.createdIn, details }] };
};

const placeOf = (note: typeof FIRST, mtIndex: bigint) => ({
  nonce: fromHex(note.nonce),
  color: fromHex(note.token),
  value: BigInt(note.value),
  mt_index: mtIndex
});

const placesHanded = (args: readonly unknown[] | undefined): unknown[] => {
  const places = args?.[1];
  if (!Array.isArray(places)) throw new Error("the merge's call was not handed its notes");
  return places;
};

const standIns = () => {
  const asked: { circuitId: string; read: unknown; args: readonly unknown[] | undefined }[] = [];
  const unprovenTx = LedgerTransaction.seal('v9', 'Unproven', L.Transaction.fromParts('undeployed'));
  const worker = workerDepsWith({
    compiledWith: (witnesses) => witnesses,
    contracts: {
      buildDeploy: async () => {
        throw new Error('no deploy here');
      },
      buildCall: async (_zk, call) => {
        asked.push({ circuitId: call.circuitId, read: call.read, args: call.args });
        const kept = { nonce: 'cc'.repeat(32), type: TOKEN, value: 250n };
        const outputs = [{ recipient: { is_left: false, left: '', right: VAULT }, coinInfo: kept }];
        return { private: { unprovenTx, transaction: null, nextZswapLocalState: { outputs } } };
      }
    },
    prove: async () => ({ serialize: () => new Uint8Array([1]) }),
    random: (n) => new Uint8Array(n).fill(7)
  });
  return { worker, asked };
};

describe("a merge of the vault's notes, through the worker", () => {
  it('HANDS THE CIRCUIT EACH NOTE AT THE PLACE THE CHAIN FILED IT, THE FURTHER NOTES AS WELL AS THE FIRST, ON THE TREE THE CHAIN HOLDS', async () => {
    const { worker, asked } = standIns();
    const answer = await answerVaultAsk(async () => worker, {
      id: 1,
      network: 'undeployed',
      ask: 'merge',
      vault: VAULT,
      notes: [await filedAt(FIRST, 41), await filedAt(SECOND, 7), await filedAt(THIRD, 300)],
      chain: {
        blockHash: 'B1',
        vaultState: base64('vault'),
        zswapState: base64('zswap'),
        parameters: base64('parameters'),
        accountState: base64('A')
      },
      secret: '5a'.repeat(32)
    });
    expect(answeredTo(answer, 'merge')).toMatchObject({ spent: [FIRST.nonce, SECOND.nonce, THIRD.nonce] });
    expect(asked.map((a) => a.circuitId)).toEqual(['mergeNotes']);
    /* RED WHEN: the merge is built on another tree than the chain's, so each note's path is not the one the chain holds. */
    expect(asked[0]?.read).toEqual({
      contract: bytes('vault'),
      zswap: bytes('zswap'),
      parameters: bytes('parameters')
    });
    const places = placesHanded(asked[0]?.args);
    /* RED WHEN: a further note reaches the circuit at a place the chain did not file it, and the vault cannot spend it. */
    expect(places.slice(1)).toEqual([placeOf(SECOND, 7n), placeOf(THIRD, 300n), unusedNotePlace()]);
    /* RED WHEN: the first note reaches the circuit at a place the chain did not file it. */
    expect(places[0]).toEqual(placeOf(FIRST, 41n));
  });
});
