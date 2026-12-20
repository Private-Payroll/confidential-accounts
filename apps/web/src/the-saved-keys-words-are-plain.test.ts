/** The page's words about saved keys, signer lists and vault secrets, read by a person who does not know how they are stored. */
import { describe, expect, it } from 'vitest';

import { ENGLISH } from './english.test-support.js';

describe('the words about saved keys and signers', () => {
  it.each([
    ['landing.kept.part.directoryEntriesOwed', /\bowed\b|directory/iu],
    ['landing.kept.part.pins', /\bpinned\b/iu],
    ['landing.kept.readOnly', /handed/iu]
  ])('%s uses no word of how the keys are stored', (key, word) => {
    // RED WHEN: the string goes back to a word only the code uses.
    expect(ENGLISH[key]).not.toMatch(word);
  });

  it('a saved seat that could not be read says who makes it again', () => {
    // RED WHEN: the refusal says the seat has to be made again and not by whom.
    expect(ENGLISH['act.refused.seatKeptUnread']).toMatch(/Ask a signer to invite you again\./u);
  });

  it('the saved keys that could not be read say what was done and who can help', () => {
    // RED WHEN: the string goes back to "has to be made again" or joins its two ideas with a semicolon.
    expect(ENGLISH['landing.kept.unread']).toBe(
      'Some of your saved keys could not be read on this device. They were left as they were, and a signer may need to invite you again. Everything else opens as usual:'
    );
  });

  it('the refused signer check says what to press first without joining two ideas', () => {
    // RED WHEN: the instruction goes back to one sentence joined with a semicolon.
    expect(ENGLISH['createVault.why.rosterRefused']).not.toContain(';');
  });

  it('a closed proposal says it can no longer be carried out', () => {
    // RED WHEN: the status goes back to a cause the chain does not tell.
    expect(ENGLISH['proposals.status.expired']).toBe('Closed: it can no longer be carried out');
  });

  it('the vault secret owed to a signer is said in two sentences', () => {
    // RED WHEN: the sentence is joined again with "so that signer".
    expect(ENGLISH['signers.vaults.owedUncopied']).toContain('. That signer can read it only through');
  });
});
