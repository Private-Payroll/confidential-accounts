import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { describe, expect, it } from 'vitest';

import { identityFromSecret, newSecret, secretFromWords, wordsFromSecret } from '../keys/derivation.js';
import type { Placement } from './pieces.js';
import { combinePieces, splitSecret } from './pieces.js';
import type { RecoverySession } from './session.js';
import {
  advance,
  cancelRecovery,
  completeRecovery,
  offerPiece,
  progress,
  startRecovery,
  withdrawPiece
} from './session.js';

const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

const THREE: readonly Placement[] = [
  { label: 'Your Google account', holder: 'google:person@example.com' },
  { label: 'Printed', holder: 'paper' },
  { label: 'My other laptop', holder: 'device:laptop-2' }
];

const START = 1_700_000_000_000;
const secret = secretFromWords(TEST_MNEMONIC);
const pieces = async () => (await splitSecret(secret, THREE, 2)).pieces;

const offer = (p: { placement: Placement; bytes: Uint8Array }) => ({ holder: p.placement.holder, bytes: p.bytes });

describe('a recovery that finishes', () => {
  it('walks gathering → ready → completed, and gives back the account', async () => {
    const [google, paper] = await pieces();
    let session: RecoverySession = startRecovery({ id: 'r1', threshold: 2, now: START });
    expect(progress(session)).toEqual({ have: 0, need: 2, state: 'gathering' });

    session = offerPiece(session, offer(google!), START + 1_000);
    expect(session.state).toBe('gathering');

    session = offerPiece(session, offer(paper!), START + 2_000);
    expect(session.state).toBe('ready');

    const { secret: back, session: done } = await completeRecovery(session, START + 3_000);
    expect(hex(back) === hex(secret)).toBe(true);
    expect(done.state).toBe('completed');

    /* A host stores a completed session, so it keeps none of the pieces that could rebuild the account. */
    expect(done.gathered.length).toBe(0);
    expect(done.usedCount).toBe(2);

    /* The thing that actually matters. */
    expect(wordsFromSecret(back).join(' ') === TEST_MNEMONIC).toBe(true);
    expect(hex(identityFromSecret(back).money.zswap) === hex(identityFromSecret(secret).money.zswap)).toBe(true);
  });

  it('can be picked up on another device, because it is a value and not a call', async () => {
    /* A recovery is a plain frozen object: a host can store it and carry on on another device. */
    const [google, , laptop] = await pieces();
    const started = offerPiece(startRecovery({ id: 'r2', threshold: 2, now: START }), offer(google!), START);

    const sent = JSON.stringify({
      ...started,
      gathered: started.gathered.map((p) => ({ holder: p.holder, bytes: Array.from(p.bytes) }))
    });
    const restored: RecoverySession = JSON.parse(sent, (key, value: unknown) =>
      key === 'bytes' && Array.isArray(value) ? Uint8Array.from(value, Number) : value
    );

    const finished = offerPiece(restored, offer(laptop!), START + 60_000);
    expect(finished.state).toBe('ready');
    expect(hex((await completeRecovery(finished, START + 60_001)).secret) === hex(secret)).toBe(true);
  });
});

describe('what a recovery refuses', () => {
  it('will not finish before the threshold is met', async () => {
    const [google] = await pieces();
    const session = offerPiece(startRecovery({ id: 'r3', threshold: 2, now: START }), offer(google!), START);
    await expect(completeRecovery(session, START + 1).then(() => 'completed')).rejects.toMatchObject({
      code: 'not-enough-pieces'
    });
  });

  it('COUNTS TWO PIECES FROM ONE HOLDER ONCE', async () => {
    /* One compromised account must not reach the threshold, so two pieces from one holder count once.
     * A second offer replaces the first, so a re-fetch after a dropped connection is no error. */
    const [google, paper] = await pieces();
    let session = startRecovery({ id: 'r4', threshold: 2, now: START });
    session = offerPiece(session, offer(google!), START);
    session = offerPiece(session, { holder: 'GOOGLE:Person@Example.com', bytes: google!.bytes }, START);
    expect(session.gathered.length).toBe(1);
    expect(session.state).toBe('gathering');

    session = offerPiece(session, offer(paper!), START);
    expect(session.state).toBe('ready');
  });

  it('refuses a threshold of one at the door', () => {
    expect(() => startRecovery({ id: 'r5', threshold: 1, now: START })).toThrow(/not a threshold/u);
  });

  it('refuses a piece that does not say where it came from', async () => {
    const [google] = await pieces();
    const session = startRecovery({ id: 'r6', threshold: 2, now: START });
    expect(() => offerPiece(session, { holder: '  ', bytes: google!.bytes }, START)).toThrow();
  });

  it('drops back to gathering when a piece is taken out', async () => {
    const [google, paper] = await pieces();
    let session = startRecovery({ id: 'r7', threshold: 2, now: START });
    session = offerPiece(session, offer(google!), START);
    session = offerPiece(session, offer(paper!), START);
    expect(session.state).toBe('ready');

    session = withdrawPiece(session, 'paper', START + 10);
    expect(session.state).toBe('gathering');
    expect(session.readyAt).toBeNull();
    await expect(completeRecovery(session, START + 20).then(() => 'completed')).rejects.toThrow();
  });
});

describe('what a finished recovery leaves behind', () => {
  it('A CANCELLED RECOVERY KEEPS NO PIECES EITHER', async () => {
    /* RED WHEN: a cancelled recovery, the path for a suspected theft, keeps pieces that rebuild the account. */
    const [google, paper] = await pieces();
    let session = startRecovery({ id: 'x1', threshold: 2, now: START });
    session = offerPiece(session, offer(google!), START);
    session = offerPiece(session, offer(paper!), START);

    const stopped = cancelRecovery(session, 'that was not me');
    expect(stopped.gathered.length).toBe(0);
    expect(stopped.usedCount).toBe(2);
    /* And there is nothing left in it to rebuild anything from. */
    await expect(combinePieces(stopped.gathered.map((p) => p.bytes)).then(() => 'combined')).rejects.toThrow();
  });

  it('still reports how far it got, after the pieces are gone', async () => {
    const [google, paper] = await pieces();
    let session = startRecovery({ id: 'x2', threshold: 2, now: START });
    session = offerPiece(session, offer(google!), START);
    session = offerPiece(session, offer(paper!), START);
    const { session: done } = await completeRecovery(session, START);
    expect(progress(done)).toEqual({ have: 2, need: 2, state: 'completed' });
  });

  it("REFUSES A BLOB THE LIBRARY CANNOT READ AT THE DOOR, in the library's words", async () => {
    /* RED WHEN: a piece the rebuild cannot read is counted, and refused only after all were gathered. */
    const session = startRecovery({ id: 'c81a', threshold: 2, now: START });
    expect(() => offerPiece(session, { holder: 'the safe', bytes: new Uint8Array(10) }, START)).toThrow(
      /a recovery piece is more than/u
    );
    const wrongFormat = new Uint8Array(20);
    wrongFormat[0] = 2;
    expect(() => offerPiece(session, { holder: 'the safe', bytes: wrongFormat }, START)).toThrow(/format 2/u);
  });

  it('REFUSES A PIECE THAT DISAGREES ABOUT THE THRESHOLD, and names it', async () => {
    /* RED WHEN: a piece naming another threshold changes the count shown; it is crafted from a real piece
     * so only the threshold byte differs, else the account check would refuse it first. */
    const [google, paper] = await pieces();
    let session = startRecovery({ id: 'c81b', threshold: 2, now: START });
    session = offerPiece(session, offer(google!), START);
    expect(session.threshold).toBe(2);

    const altered = Uint8Array.from(paper!.bytes);
    altered[1] = 9;
    expect(() => offerPiece(session, { holder: 'the safe', bytes: altered }, START)).toThrow(
      /says 9 pieces are needed, and the piece already in says 2/u
    );
    /* And nothing moved: the count still describes the pieces that are in. */
    expect(session.threshold).toBe(2);
    expect(session.gathered).toHaveLength(1);
  });

  it('REFUSES A PIECE FROM A DIFFERENT ACCOUNT AT THE DOOR, and says so', async () => {
    /* RED WHEN: a piece from another account is counted toward enough, though it can never combine. */
    const [google] = await pieces();
    const foreign = await splitSecret(newSecret(), THREE, 2);
    let session = startRecovery({ id: 'c83a', threshold: 2, now: START });
    session = offerPiece(session, offer(google!), START);
    expect(() => offerPiece(session, { holder: 'the safe', bytes: foreign.pieces[1]!.bytes }, START)).toThrow(
      /from a DIFFERENT ACCOUNT/u
    );
    expect(session.gathered.length).toBe(1);
    expect(session.state).toBe('gathering');
  });

  it('REFUSES A PIECE FROM A DIFFERENT CUT of the same account, and says which', async () => {
    /* RED WHEN: pieces of an old and a new cut of one account are counted together.
     * Old and new cards are kept side by side, so the refusal says which of the two differs. */
    const [google] = await pieces();
    const recut = await splitSecret(secret, THREE, 2);
    let session = startRecovery({ id: 'c83b', threshold: 2, now: START });
    session = offerPiece(session, offer(google!), START);
    expect(() => offerPiece(session, { holder: 'the safe', bytes: recut.pieces[1]!.bytes }, START)).toThrow(
      /different cut of the same account/u
    );
    /* Never "enough pieces" from a mixture that cannot combine. */
    expect(session.state).toBe('gathering');
    expect(session.gathered.length).toBe(1);
  });

  it('RECOMPUTES THE THRESHOLD ON WITHDRAWAL from the pieces that remain', async () => {
    /* RED WHEN: a recovery holding a wrong threshold keeps it after a withdrawal instead of reading it again. */
    const [google] = await pieces();
    const lying: RecoverySession = Object.freeze({
      id: 'c81c',
      state: 'gathering' as const,
      threshold: 9,
      gathered: Object.freeze([offer(google!)]),
      usedCount: 0,
      startedAt: START,
      readyAt: null,
      waitMs: 0,
      cancelledBecause: null
    });
    const corrected = withdrawPiece(lying, 'nobody-of-that-name', START + 1);
    expect(corrected.threshold).toBe(2);
    expect(corrected.gathered.length).toBe(1);
  });

  it("TAKES THE THRESHOLD OFF THE PIECES, not out of somebody's memory", async () => {
    /* RED WHEN: a wrong number given at the start outweighs the threshold the pieces carry,
     * and a person with enough pieces is told they are short of one. */
    const [google, paper] = await pieces();
    let session = startRecovery({ id: 'x3', threshold: 9, now: START });
    session = offerPiece(session, offer(google!), START);
    expect(session.threshold).toBe(2);
    session = offerPiece(session, offer(paper!), START);
    expect(session.state).toBe('ready');
    expect(hex((await completeRecovery(session, START)).secret) === hex(secret)).toBe(true);
  });
});

describe('the waiting period, which a version on the chain needs', () => {
  const WAIT = 48 * 60 * 60 * 1000;

  it('is ZERO in v1, so a recovery goes straight to ready', async () => {
    const [google, paper] = await pieces();
    let session = startRecovery({ id: 'w0', threshold: 2, now: START });
    expect(session.waitMs).toBe(0);
    session = offerPiece(session, offer(google!), START);
    session = offerPiece(session, offer(paper!), START);
    expect(session.state).toBe('ready');
  });

  it('holds a recovery in WAITING until the window is up, and refuses to finish early', async () => {
    /* RED WHEN: a recovery with a waiting period finishes before it is up, while the owner can still stop it. */
    const [google, paper] = await pieces();
    let session = startRecovery({ id: 'w1', threshold: 2, now: START, waitMs: WAIT });
    session = offerPiece(session, offer(google!), START);
    session = offerPiece(session, offer(paper!), START);

    expect(session.state).toBe('waiting');
    expect(session.readyAt).toBe(START + WAIT);
    await expect(completeRecovery(session, START + WAIT - 1).then(() => 'completed')).rejects.toThrow(
      /waiting period/u
    );

    const later = advance(session, START + WAIT);
    expect(later.state).toBe('ready');
    expect(hex((await completeRecovery(later, START + WAIT)).secret) === hex(secret)).toBe(true);
  });

  it('CAN BE VETOED while it waits, and the veto is final', async () => {
    const [google, paper] = await pieces();
    let session = startRecovery({ id: 'w2', threshold: 2, now: START, waitMs: WAIT });
    session = offerPiece(session, offer(google!), START);
    session = offerPiece(session, offer(paper!), START);
    expect(session.state).toBe('waiting');

    const stopped = cancelRecovery(session, 'that was not me');
    expect(stopped.state).toBe('cancelled');
    expect(stopped.cancelledBecause).toBe('that was not me');

    /* Terminal in every direction. */
    await expect(completeRecovery(stopped, START + WAIT + 1).then(() => 'completed')).rejects.toThrow(/cancelled/u);
    expect(() => offerPiece(stopped, offer(google!), START + WAIT)).toThrow(/cancelled/u);
    expect(advance(stopped, START + WAIT * 10).state).toBe('cancelled');
    expect(cancelRecovery(stopped, 'again').cancelledBecause).toBe('that was not me');
  });

  it('does not restart its clock when pieces are shuffled', async () => {
    /* A window that restarts on every change could be held open for ever, so the deadline is set once. */
    const [google, paper, laptop] = await pieces();
    let session = startRecovery({ id: 'w3', threshold: 2, now: START, waitMs: WAIT });
    session = offerPiece(session, offer(google!), START);
    session = offerPiece(session, offer(paper!), START);
    const deadline = session.readyAt;

    session = offerPiece(session, offer(laptop!), START + 5_000);
    expect(session.readyAt).toBe(deadline);
    expect(session.state).toBe('waiting');
  });

  it('starts a NEW clock if the threshold was lost and met again', async () => {
    /* Dropping below the threshold clears the deadline, so a piece put back inherits no earlier window. */
    const [google, paper] = await pieces();
    let session = startRecovery({ id: 'w4', threshold: 2, now: START, waitMs: WAIT });
    session = offerPiece(session, offer(google!), START);
    session = offerPiece(session, offer(paper!), START);
    expect(session.readyAt).toBe(START + WAIT);

    session = withdrawPiece(session, 'paper', START + WAIT - 1_000);
    expect(session.readyAt).toBeNull();

    session = offerPiece(session, offer(paper!), START + WAIT - 1_000);
    expect(session.readyAt).toBe(START + WAIT - 1_000 + WAIT);
    await expect(completeRecovery(session, START + WAIT).then(() => 'completed')).rejects.toThrow(/waiting period/u);
  });

  it('cannot be cancelled after it has finished, and says why', async () => {
    const [google, paper] = await pieces();
    let session = startRecovery({ id: 'w5', threshold: 2, now: START });
    session = offerPiece(session, offer(google!), START);
    session = offerPiece(session, offer(paper!), START);
    const { session: done } = await completeRecovery(session, START);
    expect(() => cancelRecovery(done, 'too late')).toThrow(/already finished/u);
  });

  it('cannot be completed twice', async () => {
    const [google, paper] = await pieces();
    let session = startRecovery({ id: 'w6', threshold: 2, now: START });
    session = offerPiece(session, offer(google!), START);
    session = offerPiece(session, offer(paper!), START);
    const { session: done } = await completeRecovery(session, START);
    await expect(completeRecovery(done, START + 1).then(() => 'completed')).rejects.toThrow(/completed/u);
  });
});
