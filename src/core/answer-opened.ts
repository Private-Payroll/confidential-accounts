/** Opens an answer to an invitation from the company's inbox; one sealed to an older inbox is believed only when the
 * change of key that replaced it named it, so nothing handed in later or sealed with a kept key is acted on. */
import type { KeysHeld } from './company-key.js';
import { canonical, commit, type Hex, type Sealed } from './crypto.js';
import { openFromInbox } from './sealed-records.js';

/** An answer as it is sealed to the company's inbox. */
export type SealedAnswer = { readonly ephemeral: Hex } & Sealed;

const ANSWER_DOMAIN = 'confidential-accounts/company-key-waiting-answer/v1';

/** The digest a change of the company's key names a waiting answer by: over its sealed bytes, never what it holds. */
export const answerDigestOf = (sealed: SealedAnswer): Hex =>
  commit(canonical({ ephemeral: sealed.ephemeral, iv: sealed.iv, tag: sealed.tag, body: sealed.body }), ANSWER_DOMAIN);

/** Refused because the answer was sealed to an inbox from before the company's key changed, and that change did not name it. */
export class AnswerToAnOldInvitation extends Error {
  readonly nothingWasSent = true as const;
  constructor() {
    super(
      "This answer was sealed to the company's key from before it changed, and the signer who changed the key did not " +
        'find it waiting, so this device does not act on it. Nothing was sent. Ask the person for a new answer: withdraw this ' +
        'one and invite them again.'
    );
    this.name = 'AnswerToAnOldInvitation';
  }
}

/** Refused because no key of the company this device holds opens the answer. */
export class AnswerNotOpened extends Error {
  readonly nothingWasSent = true as const;
  constructor() {
    super(
      'This answer does not open with any key of the company this device holds, so it was sealed for somebody else. ' +
        'Nothing was sent. Ask the person to accept a new invitation.'
    );
    this.name = 'AnswerNotOpened';
  }
}

/** The answer opened, with the key that opened it and its epoch: the inbox in force first, then each older key held,
 * an older one only when the change that replaced it names the answer's digest. @throws AnswerToAnOldInvitation */
export const answerOpenedWith = <T>(
  keys: KeysHeld,
  box: SealedAnswer,
  accountId: string
): { readonly value: T; readonly key: Hex; readonly epoch: number } => {
  if (typeof keys === 'string') {
    try {
      return { value: openFromInbox<T>(box, accountId, keys as Hex), key: keys as Hex, epoch: 0 };
    } catch {
      throw new AnswerNotOpened();
    }
  }
  try {
    return { value: openFromInbox<T>(box, accountId, keys.key), key: keys.key, epoch: keys.epoch };
  } catch {
    /* sealed to another inbox: an older one is tried below */
  }
  for (let e = keys.epoch - 1; e >= 0; e -= 1) {
    let key: Hex;
    try {
      key = keys.keyAt(e);
    } catch {
      continue;
    }
    let value: T;
    try {
      value = openFromInbox<T>(box, accountId, key);
    } catch {
      continue;
    }
    if (keys.answered?.get(e)?.has(answerDigestOf(box)) !== true) throw new AnswerToAnOldInvitation();
    return { value, key, epoch: e };
  }
  throw new AnswerNotOpened();
};
