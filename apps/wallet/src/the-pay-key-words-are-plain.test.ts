/** The wallet's words about the company's pay key, read by a person who does not know how the keys work. */
import { describe, expect, it } from 'vitest';

import EN from './locales/en.json' with { type: 'json' };

const WORDS = EN as Record<string, string>;
const JARGON = /\b(epoch|blinding|pay-record|sealing key|seal(?:s|ed)?|seat actions?|upkeep|published)\b/iu;
const LONGEST_SENTENCE = 25;

const longestSentence = (text: string): number =>
  Math.max(...text.split(/(?<=[.:;])\s+/u).map((s) => s.split(/\s+/u).length));

const PAY_KEY_WORDS = [
  'act.finish-company.shown.what',
  'act.upkeep.shown.pay-key-change',
  'act.upkeep.shown.pay-key',
  'act.upkeep.left.pay-key-waits-for-runs',
  'act.upkeep.left.pay-key-runs-not-closed',
  'act.upkeep.left.pay-key-not-held',
  'act.upkeep.left.pay-key-not-sealed'
];

describe('the words about the pay key and the vault secrets', () => {
  it.each(['act.finish-company.why.no-asset-blinding', ...PAY_KEY_WORDS])(
    '%s uses no word of how the keys are built',
    (key) => {
      // RED WHEN: the string goes back to a word only the key's own code uses.
      expect(WORDS[key]).not.toMatch(JARGON);
    }
  );

  it.each(PAY_KEY_WORDS)('%s is read in sentences of at most 25 words', (key) => {
    // RED WHEN: one sentence of the string grows past the limit.
    expect(longestSentence(WORDS[key]!)).toBeLessThanOrEqual(LONGEST_SENTENCE);
  });

  it.each([
    [
      'act.finish-company.shown.what',
      "This wallet builds your company's account, sends it to the network itself, finishes it, and gives your seat its copy of the company's pay key."
    ],
    [
      'act.upkeep.shown.pay-key-change',
      "If a signer left, this wallet changes the company's pay key. It raises the change, or approves it if another signer did. It carries the change out once it has enough approvals and no payroll run is open. A change that a removal voided, or that ran out of time, is raised again. One transaction each."
    ],
    [
      'act.upkeep.left.pay-key-waits-for-runs',
      "The change of the company's pay key is approved. It waits for the {runs} payroll run(s) that are still open. It is carried out the next time a remaining signer uses this wallet after they close."
    ],
    [
      'act.upkeep.left.pay-key-runs-not-closed',
      "The change of the company's pay key waits for the {runs} payroll run(s) that are still open. This wallet could not close the ones past their time ({why}). It tries again next time."
    ],
    [
      'act.upkeep.left.pay-key-not-held',
      "This wallet does not hold the company's newest pay key, so it could not share it with other signers. You cannot read the newest pay records yet. A signer who holds it will share it with you next time they use their wallet."
    ],
    [
      'act.upkeep.left.pay-key-not-sealed',
      "This wallet could not share the company's newest pay key with these signers, so they cannot read the newest pay records yet: {seats}. It tries again the next time you or another signer who holds the key uses their wallet."
    ],
    [
      'act.why.older-keys',
      'The page gave this wallet a copy of your saved keys that is older than the one this device last opened, so nothing was saved. Reload the page and try again. An older copy is never saved over a newer one, because it can be missing a seat you hold.'
    ]
  ])('%s says exactly what the person reads', (key, said) => {
    // RED WHEN: any word of the string changes without this line changing with it.
    expect(WORDS[key]).toBe(said);
  });

  it('what a vault secret change does is read in short sentences', () => {
    // RED WHEN: the change is described in one sentence longer than the limit.
    expect(longestSentence(WORDS['act.rotate-vault-secrets.shown.what']!)).toBeLessThanOrEqual(35);
  });

  it('when a vault secret is changed is said in two sentences', () => {
    // RED WHEN: the two conditions are joined in one sentence again.
    expect(WORDS['act.rotate-vault-secrets.check.owed']).toMatch(/\. It is changed only once/u);
  });

  it('the first record refusal says what to do next', () => {
    // RED WHEN: the refusal leaves the person with no next step.
    expect(WORDS['act.finish-company.why.no-asset-blinding']).toMatch(/Reload the page and try again\.$/u);
  });
});
