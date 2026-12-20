/** Names the transaction that created a note a vault call made, from the call's own result or else from the chain. */
import type { Hex } from '../core/crypto.js';
import { messageOf } from '../core/what-was-thrown.js';
import {
  establishCreatingTransaction,
  type NoteEvents,
  NoteIndexUnaskable,
  vaultNoteCommitment
} from './note-index.js';
import type { VaultCallResult } from './vault-contract.js';

const HASH = /^[0-9a-f]{64}$/i;
const IDENTIFIER = /^[0-9a-f]{66}$/i;

/**
 * Names the transaction that created the note, from the call or else the chain, and never throws: a failure becomes recordedFrom 'nowhere'
 * with its reason, which is repairable, where a throw would lose the note from the pool.
 */
export async function creatingTransactionOf(
  result: VaultCallResult,
  events: NoteEvents | undefined,
  coin: { nonce: Hex; token: Hex; value: bigint },
  vaultAddress: string
): Promise<{
  createdIn?: Hex;
  recordedFrom: 'the call' | 'the chain' | 'nowhere';
  stranded?: string;
  permanent?: boolean;
}> {
  const { txHash, txId } = result.public;
  if (HASH.test(txHash)) return { createdIn: txHash.toLowerCase(), recordedFrom: 'the call' };

  const identifier = IDENTIFIER.test(txId) ? txId.toLowerCase() : undefined;
  if (identifier === undefined) {
    return {
      recordedFrom: 'nowhere',
      stranded:
        'the call reported neither a transaction hash nor an identifier, so there is ' +
        'no name to record and none to look one up by'
    };
  }
  if (events === undefined) {
    return {
      recordedFrom: 'nowhere',
      stranded:
        'the call reported no transaction hash, and no source of the chain\x27s events ' +
        'was given to read one from the identifier it did report'
    };
  }
  try {
    const served = await events.eventsOf({ identifier });
    /* The events must be this note's: a hash nothing established created it would read healthy until the spend refuses it. */
    const commitment = await vaultNoteCommitment(coin, vaultAddress as Hex);
    /* The three questions and the hash's shape are stated once, in establishCreatingTransaction, which every writer of createdIn calls. */
    const { createdIn } = establishCreatingTransaction(served, {
      vault: vaultAddress as Hex,
      commitment,
      transaction: { identifier }
    });
    return { createdIn, recordedFrom: 'the chain' };
  } catch (cause) {
    /*
     * Only NoteIndexUnaskable is final, since it means the indexer and this client are out of step; every other refusal stays retryable,
     * because telling someone to stop waiting for an answer that would have come is worse.
     */
    const finalWord = cause instanceof NoteIndexUnaskable;
    return {
      recordedFrom: 'nowhere',
      ...(finalWord ? { permanent: true } : {}),
      stranded: finalWord
        ? `${messageOf(cause)}`
        : `the chain could not say which transaction this was: ` + `${messageOf(cause)}`
    };
  }
}
