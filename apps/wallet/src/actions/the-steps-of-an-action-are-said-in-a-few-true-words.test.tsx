// @vitest-environment jsdom
/** The steps in the wallet's window: a few words each, the same in every action, and never less than what is true. */
import { cleanup, fireEvent, render as draw } from '@testing-library/react';
import { ACT_ENDED_SCHEMA } from 'midnight-identity/profile/channel';
import type { ActIntent } from 'midnight-identity/profile/request';
import type { ReactNode } from 'react';
import type { Hex } from 'vaults-core/core/crypto.js';
import { ALL_VAULTS, rightsScopeOf, seatRightsRecordOf } from 'vaults-core/core/seat-rights.js';
import { KitProvider } from 'vaults-ui';
import { standIn } from 'vaults-web-shared/vault-operation.test-support.js';
import { beforeEach, describe, expect, it } from 'vitest';

import { LANGUAGES } from '../languages.js';
import conversion from '../locales/conversion/en.json' with { type: 'json' };
import en from '../locales/en.json' with { type: 'json' };
import { ActOver } from '../screens/ask-over.js';
import { ActionSteps } from './action-steps.js';
import type { ActionStep, StepContext, StepEnd } from './definition.js';
import type { EndedHere } from './ended-here.js';
import { mustBeRead } from './how-it-ended.js';
import { saidWhetherProposingApproves } from './proposing-approves.js';
import { ACTIONS } from './registry.js';
import {
  stateOnceOver,
  stateWhileItRuns,
  STEP_NOTES,
  type StepShown,
  stepsShown,
  type StepState
} from './step-words.js';

const WORDS: Readonly<Record<string, string>> = { ...en, ...conversion };
const render = (ui: ReactNode) => draw(<KitProvider languages={LANGUAGES}>{ui}</KitProvider>);
beforeEach(cleanup);

/* The fields that choose which steps an action lists: what the page names, and the kind of proposal or person. */
const WAYS: readonly Record<string, string>[] = [
  {},
  { proposal: 'p1' },
  { run: 'r1' },
  { step: 'raise' },
  { step: 'carry' },
  { lookAgain: 'yes' },
  ...[
    'add-signer',
    'one-off',
    'threshold',
    'vault-threshold',
    'removal',
    'payroll',
    'recovery',
    'spending-policy',
    'policy-bar',
    'adopt-vault',
    'vault-secret',
    'retire-vault',
    'signer'
  ].map((kind) => ({ kind }))
];
/* An action lists its steps by the fields alone. */
const ANY_ASK: ActIntent = { name: 'pay-run', fields: {} };
const stepsOfEveryAction = (): ReadonlyMap<string, readonly string[]> => {
  const out = new Map<string, readonly string[]>();
  for (const [name, action] of Object.entries(ACTIONS)) {
    for (const way of WAYS) {
      const fields = {
        record: 'c-1',
        company: `co_${'c1'.repeat(32)}`,
        account: 'c0'.repeat(32),
        leaf: 'ab'.repeat(32),
        role: 'approver',
        address: 'x',
        personName: 'Ana',
        ...way
      };
      const steps = action.steps({ ...ANY_ASK, fields });
      if (steps.length > 0)
        out.set(
          `${name} ${JSON.stringify(way)}`,
          steps.map((s) => s.title.key)
        );
    }
  }
  return out;
};
const LISTED = stepsOfEveryAction();
const KEYS = [...new Set([...LISTED.values()].flat())];
const SHORT_FORMS = Object.keys(WORDS).filter(
  (k) => /^act\.[a-z-]+\.step\.[a-z-]+$/u.test(k) && !k.startsWith('act.step.')
);

/* The steps that move no money and can be undone or change nothing, or whose short form names the approval itself. */
const NEEDS_NO_NOTE = new Set([
  'act.add-signer-by-code.step.add',
  'act.admit-person.step.admit',
  'act.admit-signer.step.admit',
  'act.approve-policy.step.carry',
  'act.approve-proposal.step.approve',
  'act.approve-start.step.carry',
  'act.change-person.step.change',
  'act.change-role.step.decide',
  'act.change-role.step.done',
  'act.change-super-admins.step.send',
  'act.change-threshold.step.carry',
  'act.choose-company-prover.step.file',
  'act.choose-company-prover.step.recorded',
  'act.choose-company-service.step.file',
  'act.claim-by-address.step.claim',
  'act.convert.step.arrive',
  'act.convert.step.begin',
  'act.convert.step.look',
  'act.convert.step.prove',
  'act.create-vault.step.entry',
  'act.create-vault.step.offer',
  'act.drop-role-change.step.drop',
  'act.finish-company.step.finish',
  'act.finish-company.step.seal',
  'act.finish-company.step.send',
  'act.give-vault-keys.step.entry',
  'act.give-vault-keys.step.offer',
  'act.grant-read.step.file',
  'act.invite.step.invite',
  'act.join-by-code.step.join',
  'act.one-off-payment.step.approve',
  'act.one-off-payment.step.charge',
  'act.pay-run.step.check',
  'act.reader-keys.step.read',
  'act.recovery.step.approve',
  'act.reissue-invitation.step.reissue',
  'act.repair-company-key.step.repair',
  'act.seat-invited.step.admission',
  'act.seat-invited.step.seat',
  'act.set-policy-bar.step.carry',
  'act.set-recovery-window.step.file',
  'act.set-spending-policy.step.carry',
  'act.take-reissue.step.take',
  'act.withdraw-waiting-signer.step.withdraw'
]);
const readsOnly = (key: string): boolean => /\.step\.seat(?:-and-confirm)?$/u.test(key) && !NEEDS_NO_NOTE.has(key);

describe('a step is said in two to four words, with its detail folded under it', () => {
  it('has a short form and a detail for every step any action lists', () => {
    expect(LISTED.size).toBeGreaterThan(40);
    for (const key of [...KEYS, ...SHORT_FORMS]) {
      /* RED WHEN: a step's short form is a sentence, so it cannot stand on one line in the narrowest window. */
      const words = (WORDS[key] ?? '').split(' ');
      expect(words.length, key).toBeGreaterThanOrEqual(2);
      expect(words.length, `${key}: ${WORDS[key]}`).toBeLessThanOrEqual(4);
      expect(WORDS[key]!.length, key).toBeLessThanOrEqual(27);
      /* RED WHEN: a step's detail is missing, so what the short form leaves out is said nowhere. */
      expect(WORDS[`${key}.detail`], key).toMatch(/\.$/u);
    }
    /* RED WHEN: the words of a step no action lists any more are left behind. */
    expect(SHORT_FORMS.filter((k) => !KEYS.includes(k))).toEqual([]);
  });

  it('says for every step whether it needs a note, and has the words of each note', () => {
    /* RED WHEN: a new step is added without deciding whether it moves money, cannot be undone or approves. */
    expect(KEYS.filter((k) => !Object.hasOwn(STEP_NOTES, k) && !NEEDS_NO_NOTE.has(k) && !readsOnly(k))).toEqual([]);
    /* RED WHEN: a note is kept for a step that is gone. */
    expect([...Object.keys(STEP_NOTES), ...NEEDS_NO_NOTE].filter((k) => !KEYS.includes(k))).toEqual([]);
    /* RED WHEN: a note says less than it did when it was agreed. */
    expect(WORDS['act.step.note.may-approve']).toBe('May approve for you');
    expect(WORDS['act.step.note.cannot-be-undone']).toBe('Cannot be undone');
    for (const note of new Set(Object.values(STEP_NOTES)))
      if (note !== 'counts-where-the-role-approves') expect(WORDS[`act.step.note.${note}`], note).toBeTypeOf('string');
  });

  it('says beside every step that pays that it sends money', () => {
    /* RED WHEN: a step that moves money says so nowhere but in the folded detail. */
    for (const key of KEYS.filter((k) => /\.step\.(?:pay|deposit)$/u.test(k)))
      expect(STEP_NOTES[key], key).toBe('sends-money');
  });

  it('says beside every step that can approve what the person did not press for that it may, and in the detail that it does', () => {
    const may = ['act.change-role.step.finish', 'act.create-vault.step.start', 'act.rotate-vault-secrets.step.change'];
    /* RED WHEN: changing vault secrets, starting a vault or finishing a removal approves for the person and says so nowhere they must look. */
    for (const key of may) {
      expect(STEP_NOTES[key], key).toBe('may-approve');
      expect(WORDS[`${key}.detail`], key).toMatch(/approv/iu);
    }
    /* RED WHEN: carrying out a removal loses that it cannot be undone, or never says that it approves new vault secrets. */
    expect(STEP_NOTES['act.remove-signer.step.carry']).toBe('cannot-be-undone');
    expect(WORDS['act.remove-signer.step.carry.detail']).toMatch(
      /new secret for each vault and approves it from your seat/u
    );
  });

  it("lets no note or short form guess at the person's role", () => {
    /* RED WHEN: a note says a proposal may count, or counts if the role allows it, in place of what the wallet has read. */
    expect(WORDS['act.step.note.counts-as-approval']).not.toMatch(/\bmay\b/iu);
    for (const [k, v] of Object.entries(WORDS))
      if (k.startsWith('act.step.') || SHORT_FORMS.includes(k))
        expect(/if your role/iu.test(v), `${k}: ${v}`).toBe(false);
  });
});

const step = (key: string): ActionStep => ({ title: { key }, run: async () => undefined });
const RAISE = 'act.raise-run.step.raise';

describe('proposing is said to approve only once the wallet has read that it does', () => {
  const noteOf = (proposingApproves?: boolean) => stepsShown([step(RAISE)], () => null, proposingApproves)[0]!.note;
  it('says nothing before the seat is read, and nothing for a seat that only starts runs', () => {
    /* RED WHEN: a person who has not opened the wallet, or whose role approves nothing, is told their proposal counts as an approval. */
    expect(noteOf()).toBeNull();
    expect(noteOf(false)).toBeNull();
    expect(noteOf(true)).toBe('counts-as-approval');
  });

  it('says it of no proposal this wallet did not raise', () => {
    const noted = (state: StepState) => stepsShown([step('act.retire-vault.step.raise')], () => state)[0]!.note;
    /* RED WHEN: a retirement another signer raised, or one never reached, is said to count as this person's approval. */
    expect([noted('not-needed'), noted('not-run')]).toEqual([null, null]);
    expect([noted('running'), noted('done')]).toEqual(['counts-as-approval', 'counts-as-approval']);
  });

  it("reads it from the seat's own rights on the vault that pays", () => {
    const vault = 'ab'.repeat(32);
    const said = (scope: string, rights: ReturnType<typeof seatRightsRecordOf> = null): boolean | undefined => {
      let heard: boolean | undefined;
      const ctx = standIn<StepContext>({
        proposingApproves: (approves: boolean) => {
          heard = approves;
        }
      });
      const seat = { scope: scope.toLowerCase(), ...(rights === null ? {} : { rights }) };
      saidWhetherProposingApproves(ctx, standIn(seat), { name: 'raise-run', fields: { vault } });
      return heard;
    };
    expect(said(ALL_VAULTS)).toBe(true);
    const starts = seatRightsRecordOf('initiator')!;
    /* RED WHEN: a seat whose role only starts runs, or one whose rights this wallet cannot match to its leaf, is said to approve. */
    expect(said(rightsScopeOf(starts), starts)).toBe(false);
    expect(said('12'.repeat(32), seatRightsRecordOf('admin', [vault as Hex]))).toBe(false);
  });
});

const TWO = [step('act.pay-run.step.seat'), step('act.pay-run.step.pay'), step('act.upkeep.step.last')];
const at = (n: number, passed: readonly StepEnd[]) => ({ step: n, steps: 3, passed });
const rows = () =>
  [...document.querySelectorAll<HTMLElement>('[data-act-steps] [data-step]')].map((r) => [
    r.dataset['stepState'],
    r.querySelector('button')!.textContent
  ]);

describe('what became of each step is read without colour or movement', () => {
  it('says every state in words, written or read aloud', () => {
    const states: readonly StepState[] = [
      'done',
      'running',
      'waiting',
      'asking',
      'not-needed',
      'not-run',
      'needs-approvals',
      'waits-for-signer',
      'not-finished',
      'stopped'
    ];
    render(<ActionSteps steps={states.map((state) => stepsShown([TWO[1]!], () => state)[0]!)} />);
    /* RED WHEN: a state is told by its mark, its colour or its movement alone. */
    expect(rows()).toEqual(
      states.map((s) => [
        s,
        expect.stringContaining(s === 'running' ? WORDS['act.step.running']! : WORDS[`act.step.${s}`]!)
      ])
    );
    /* RED WHEN: the note that a step sends money goes when the step is not needed, stopped or did not finish. */
    for (const r of document.querySelectorAll('[data-step] button')) expect(r.textContent).toContain('Sends money');
  });

  it('opens a step to its detail, and shows none before', () => {
    render(<ActionSteps steps={stepsShown(TWO, () => null)} />);
    const button = document.querySelector<HTMLElement>('[data-step="2"] button')!;
    /* RED WHEN: a person decides on Approve without being shown that a step sends money. */
    expect(button.textContent).toContain(WORDS['act.step.note.sends-money']);
    /* RED WHEN: the long text is on the screen before anybody asks for it, or cannot be reached. */
    expect(document.body.textContent).not.toContain(WORDS['act.pay-run.step.pay.detail']);
    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(document.body.textContent).toContain(WORDS['act.pay-run.step.pay.detail']);
  });

  it('places each step while the action runs, asks and ends', () => {
    const list = (of: (n: number) => StepState) => [1, 2, 3].map(of);
    expect(list(stateWhileItRuns(at(2, ['done'])))).toEqual(['done', 'running', 'waiting']);
    expect(list(stateWhileItRuns(at(1, []), true))).toEqual(['asking', 'waiting', 'waiting']);
    /* RED WHEN: a step that waits for other signers is listed as done or not needed once it has passed. */
    expect(list(stateWhileItRuns(at(3, ['done', 'needs-approvals'])))).toEqual(['done', 'needs-approvals', 'running']);
    expect(list(stateOnceOver(at(3, ['done', 'needs-approvals', 'done']), null))).toEqual([
      'done',
      'needs-approvals',
      'done'
    ]);
    /* RED WHEN: the step an action stopped at, or one it never reached, is listed as done. */
    expect(list(stateOnceOver(at(2, ['done']), 'by-itself'))).toEqual(['done', 'not-finished', 'not-run']);
    expect(list(stateOnceOver(at(2, ['done']), 'by-the-person'))).toEqual(['done', 'stopped', 'not-run']);
    /* RED WHEN: a payment that went through is said not to have finished, because the action stopped just after it. */
    expect(list(stateOnceOver(at(2, ['done', 'done']), 'by-itself'))).toEqual(['done', 'done', 'not-run']);
  });
});

describe('the window that says how an action ended keeps its steps', () => {
  const end = (listed: readonly StepShown[], ended: Partial<EndedHere['ended']> = {}): EndedHere => ({
    ended: {
      schema: ACT_ENDED_SCHEMA,
      nonce: 'n',
      intent: 'change-threshold',
      ended: 'done',
      step: 3,
      steps: 3,
      unconfirmed: 0,
      ...ended
    },
    says: null,
    listed,
    abandoned: false
  });
  const title = () => document.querySelector('[data-ask-over]')?.textContent;
  const ends = (passed: readonly StepEnd[]) => stepsShown(TWO, stateOnceOver(at(3, passed), null));

  it('is titled done only when no step waits or was left unfinished', () => {
    render(<ActOver end={end(ends(['done', 'done', 'done']))} framed />);
    expect(title()).toBe(WORDS['act.over.done-title']);
    cleanup();
    render(<ActOver end={end(ends(['done', 'not-needed', 'done']))} framed />);
    expect(title()).toBe(WORDS['act.over.done-title']);
    for (const left of ['needs-approvals', 'waits-for-signer', 'not-finished'] as const) {
      cleanup();
      render(<ActOver end={end(ends(['done', left, 'done']))} framed />);
      /* RED WHEN: an action whose change still waits for others, or was not finished, ends under the word Done. */
      expect(title()).toBe(WORDS[`act.step.${left}`]);
    }
  });

  it('is titled as having more to do when a step is left for another press, or only the upkeep was left over', () => {
    render(<ActOver end={end(ends(['done', 'not-run', 'done']))} framed />);
    /* RED WHEN: a role change whose removal is carried out and whose invitation is not yet sent ends under the word Done. */
    expect(title()).toBe(WORDS['act.over.more-title']);
    cleanup();
    render(<ActOver end={end(ends(['done', 'done', 'not-finished']))} framed />);
    /* RED WHEN: a payment that was made is titled as not finished, because the company's records were not brought up to date. */
    expect(title()).toBe(WORDS['act.over.more-title']);
  });

  it('after a no to a fee, what had gone through is told as gone through, with what the steps had to say', () => {
    const listed = stepsShown(TWO, stateOnceOver(at(3, ['done', 'done']), null));
    const owed = { key: 'act.remove-signer.end.secrets-to-press' };
    const drawn = (why: 'check-failed' | 'stopped', unconfirmed: number, went?: number) => {
      cleanup();
      const ended = end(listed, { step: 3, why, ended: 'stopped', unconfirmed });
      render(<ActOver end={{ ...ended, more: [owed], ...(went === undefined ? {} : { went }) }} framed />);
      return document.body.textContent;
    };
    /* RED WHEN: a removal is carried out and nobody is told that the person removed can still open a vault. */
    expect(drawn('stopped', 1, 1)).toContain(WORDS[owed.key]);
    /* RED WHEN: what went through before the no is told as never sent, or as what may still reach the network. */
    expect(drawn('check-failed', 1, 1)).toContain(WORDS['act.over.stopped-after-sending']);
    expect(drawn('check-failed', 1, 1)).not.toMatch(/before it sent any transaction|may still reach/u);
    expect(drawn('check-failed', 2, 1)).toContain(WORDS['act.over.refused-maybe-sent']);
  });

  it('a transaction the network can never take is told as refused, never as unsent or as one that may land', () => {
    const drawn = (e: Partial<EndedHere>, unconfirmed = 0) => {
      cleanup();
      const listed = stepsShown(TWO, stateOnceOver(at(3, ['done', 'done']), null));
      const stopped = { step: 3, why: 'check-failed', ended: 'stopped', unconfirmed } as const;
      render(<ActOver end={{ ...end(listed, stopped), ...e }} framed />);
      return document.body.textContent;
    };
    const NOT_TAKEN = WORDS['act.over.not-taken']!;
    /* RED WHEN: the window says it sent nothing, or that a bad proof may still reach the network. */
    expect(drawn({ notTaken: true })).toContain(NOT_TAKEN);
    expect(drawn({ notTaken: true })).not.toMatch(/before it sent any transaction|may still reach/u);
    expect(drawn({})).toContain(WORDS['act.why.check-failed']);
    /* RED WHEN: the copy a server may send with a good proof is no longer warned of. */
    expect(drawn({ notTaken: true, heldByAService: 1 }, 1)).toContain(WORDS['act.prove-here.may-still-send']);
    expect(drawn({ notTaken: true, heldByAService: 1 }, 1)).toContain(NOT_TAKEN);
  });

  it('says under its title what is missing and whether to press again', () => {
    const left = () => [...document.querySelectorAll('[data-act-left-to-do]')].map((p) => p.textContent);
    const done = ends(['done', 'done', 'done']);
    const drawn = (e: EndedHere) => {
      cleanup();
      render(<ActOver end={e} framed />);
      return [title(), ...left()];
    };
    /* RED WHEN: a payment that was made is followed by nothing but a red line, and the person pays again to find out. */
    expect(drawn(end(ends(['done', 'done', 'not-finished']), { intent: 'pay-run' }))).toEqual([
      WORDS['act.over.more-title'],
      expect.stringMatching(/is done, so do not press it again/u)
    ]);
    /* RED WHEN: a run proposed or approved, with nobody paid, ends under the word Done, whatever its approvals. */
    const raised: readonly Readonly<Record<string, string | number>>[] = [
      { state: 'raised' },
      { state: 'raised', approvals: 1, needed: 1 }
    ];
    for (const outcome of raised)
      expect(drawn(end(done, { intent: 'raise-run', outcome }))).toEqual([
        'Proposed, not paid yet',
        expect.stringMatching(/^Nobody is paid yet/u)
      ]);
    const atItsBar = { state: 'ready-to-pay', approvals: 2, needed: 2 };
    expect(drawn(end(done, { intent: 'approve-proposal', outcome: atItsBar }))[0]).toBe('Approved, not paid yet');
    expect(mustBeRead(end(done, { intent: 'raise-run', outcome: { state: 'raised' } }))).toBe(true);
    expect(drawn(end(done, { intent: 'raise-run', outcome: { state: 'raised', approvals: 1, needed: 2 } }))).toEqual([
      WORDS['act.step.needs-approvals'],
      expect.stringMatching(/^It has 1 of the 2 approvals it needs/u),
      expect.stringMatching(/^Nobody is paid yet/u)
    ]);
    /* RED WHEN: a run paid in part does not say how many are still owed, or that paying again pays nobody twice. */
    const partly = { state: 'partly-paid', paid: 12, owed: 2 };
    expect(drawn(end(ends(['done', 'not-finished', 'done']), { intent: 'pay-run', outcome: partly }))[1]).toMatch(
      /People paid: 12\. Still owed: 2\..*nobody twice/u
    );
  });

  it('says to press Close only where the window waits for it', () => {
    const locked = (e: EndedHere) => {
      cleanup();
      render(<ActOver end={e} framed />);
      return document.querySelector('[data-act-locked]')!.textContent;
    };
    /* RED WHEN: a window that goes by itself asks to be closed, or one that stays does not say how. */
    expect(locked(end(ends(['done', 'done', 'done'])))).toContain(WORDS['ask.over.framed']);
    expect(locked(end(ends(['done', 'needs-approvals', 'done'])))).toContain(WORDS['act.over.read-then-close']);
  });

  it('is titled as needing approvals when what was proposed counts fewer than it needs', () => {
    const outcome = (approvals: number) => ({ outcome: { state: 'raised', approvals, needed: 2 } });
    render(<ActOver end={end(ends(['done', 'done', 'done']), outcome(1))} framed />);
    /* RED WHEN: a run raised and short of its approvals ends under the word Done. */
    expect(title()).toBe(WORDS['act.step.needs-approvals']);
    cleanup();
    render(<ActOver end={end(ends(['done', 'done', 'done']), outcome(2))} framed />);
    expect(title()).toBe(WORDS['act.over.done-title']);
  });

  it('stays to be read unless the action is simply done with nothing to show', () => {
    const stays = (e: EndedHere) => mustBeRead(e);
    const done = ends(['done', 'done', 'done']);
    /* RED WHEN: a plain done keeps its window open, so every action needs one more press. */
    expect(stays(end(done))).toBe(false);
    expect(stays(end(ends(['done', 'not-needed', 'done'])))).toBe(false);
    /* RED WHEN: a window goes before the person can read that the action waits, was left over, has more to do or stopped. */
    for (const left of ['needs-approvals', 'waits-for-signer', 'not-finished', 'not-run'] as const)
      expect(stays(end(ends(['done', left, 'done']))), left).toBe(true);
    expect(stays(end(ends(['done', 'done', 'not-finished'])))).toBe(true);
    expect(stays(end(done, { outcome: { state: 'raised', approvals: 1, needed: 2 } }))).toBe(true);
    const unpaid = { intent: 'one-off-payment', outcome: { state: 'awaiting-approvals', approvals: 1, needed: 2 } };
    expect(stays(end(done, unpaid))).toBe(true);
    for (const why of ['stopped', 'step-failed', 'out-of-time', 'check-failed'] as const)
      expect(stays(end(done, { ended: 'stopped', why })), why).toBe(true);
    /* RED WHEN: an invitation's link goes with the window that shows it. */
    expect(stays({ ...end(done), says: { key: 'act.invite.over.link' } })).toBe(true);
  });

  it('says which step a stopped action stopped at, and which never ran', () => {
    const listed = stepsShown(TWO, stateOnceOver(at(2, ['done']), 'by-the-person'));
    render(<ActOver end={end(listed, { ended: 'stopped', why: 'stopped', step: 2 })} framed />);
    /* RED WHEN: the list goes when the action ends, so "stopped at step 2" says nothing of what step 2 was. */
    expect(rows().map(([s]) => s)).toEqual(['done', 'stopped', 'not-run']);
    expect(document.querySelector('[data-step="2"]')?.textContent).toContain('Pay the run');
  });
});

describe('a running step says what it is doing now', () => {
  const START = 'act.create-vault.step.start';
  const drawn = (state: StepState | null, doing?: 'opening-pool' | { readonly provingAt: string }) =>
    render(<ActionSteps steps={stepsShown([step(START)], () => state, undefined, doing)} />).container;

  it('says it in the place of the note, and says nothing once the step is over', () => {
    /* RED WHEN: a person watching a vault being created sees one fixed sentence and cannot tell that it moves. */
    expect(drawn('running', 'opening-pool').querySelector('[data-step-doing]')?.textContent).toBe('Opening vault pool');
    /* RED WHEN: a payment at a server is waited for with the server not named. */
    expect(
      drawn('running', { provingAt: 'https://prover.example.com' }).querySelector('[data-step-doing]')?.textContent
    ).toBe('Being proved by https://prover.example.com');
    cleanup();
    /* RED WHEN: "May approve for you" stands beside a step that is running or done, in the place of what it does. */
    for (const state of ['running', 'done', 'waiting'] as const) {
      expect(drawn(state).textContent, state).not.toContain('May approve for you');
      cleanup();
    }
    expect(drawn('done', 'opening-pool').querySelector('[data-step-doing]')).toBeNull();
    cleanup();
    /* RED WHEN: a person is no longer told before they press that their wallet can approve for them. */
    expect(drawn(null).textContent).toContain('May approve for you');
  });

  it('has the words agreed for each stage', () => {
    /* RED WHEN: a stage's words are changed, or a stage is added with none. */
    expect(Object.fromEntries(Object.entries(WORDS).filter(([k]) => k.startsWith('act.step.doing.')))).toEqual({
      'act.step.doing.building-vault': 'Building the vault',
      'act.step.doing.awaiting-network': 'Awaiting network confirmation',
      'act.step.doing.adopting-vault': 'Adopting to company',
      'act.step.doing.opening-pool': 'Opening vault pool',
      'act.step.doing.setting-secret': 'Setting vault secret',
      'act.step.doing.checking-records': 'Checking vault records',
      'act.step.doing.encrypting-secrets': 'Encrypting vault secrets for signers',
      'act.step.doing.encrypting-pay-key': 'Encrypting pay key for signers',
      'act.step.doing.anchoring-records': 'Anchoring company records',
      'act.step.doing.proving-at-service': 'Being proved by {service}'
    });
  });
});
