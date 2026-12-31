// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://identity.payroll.example/"}
import type * as MidnightIdentity from 'midnight-identity';
import type * as ActIntents from 'midnight-identity/profile/act-intents';
import { useEffect } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { cleanup, fireEvent, render, waitFor } from '../testing/render.js';

/* Every wait gets the same fifteen seconds, so a slow batch cannot fail the file and a real hang still does. */
const until = (check: () => void): Promise<void> => waitFor(check, { timeout: 15_000 });

/*
 * Mounts the whole wallet over real storage, opened by a stand-in page that answers each transaction as the test says;
 * only the passkey and its verification are faked, and the actions are stand-ins that run through the real runner.
 */

vi.hoisted(() => {
  process.env['VITE_APP_ORIGIN'] = 'https://app.payroll.example';
});

vi.mock('midnight-identity/browser', () => ({
  ensureBuffer: vi.fn(),
  passkeysAvailable: (): boolean => true,
  createPasskey: vi.fn(),
  usePasskey: vi.fn()
}));

vi.mock('midnight-identity', async (importOriginal) => {
  const actual = await importOriginal<typeof MidnightIdentity>();
  return { ...actual, verifyRegistration: vi.fn(), verifyAssertion: vi.fn() };
});

vi.mock('midnight-identity/profile/act-intents', async (importOriginal) => ({
  ...(await importOriginal<typeof ActIntents>()),
  ACT_INTENTS: Object.freeze({
    'three-transfers': { fields: { vault: 'vault' } },
    /* The same action as one whose calls go through the page, so its act may name which way they go. */
    'three-transfers-sent': {
      fields: { vault: 'vault' },
      calls: [{ method: 'POST', path: '/api/transfers' }]
    },
    'read-then-sign': { fields: { vault: 'vault' } },
    'read-fails': { fields: { vault: 'vault' } },
    'confirm-after-a-send': { fields: { vault: 'vault' } },
    'confirm-after-a-write': {
      fields: { vault: 'vault' },
      calls: [{ method: 'POST', path: '/api/invites/:invitation/accept-signer' }]
    },
    'confirms-twice': { fields: { vault: 'vault' } },
    'fee-after-a-send': { fields: { vault: 'vault' } },
    'held-by-a-service': { fields: { vault: 'vault' } },
    'reads-the-role': { fields: { vault: 'vault' } },
    'left-over': { fields: { vault: 'vault' }, outcome: { approvals: 'count', needed: 'count' } }
  })
}));

/* What the second step waits on before it builds, so a press can land between two steps. */
const gate = vi.hoisted(() => ({
  open: vi.fn(),
  wait: Promise.resolve() as Promise<void>,
  built: [] as number[],
  /* What the first step says it read of whether proposing approves. */
  approves: true,
  /* What the last action leaves over: how its step ends, or `short` of its approvals by its own count. */
  leaves: 'done',
  /* What each step sent from this wallet, and what a send waits on or fails with. */
  sent: [] as string[],
  sending: async (_n: number): Promise<void> => undefined
}));

vi.mock('./registry.js', async () => {
  const { StepRefused } = await import('./definition.js');
  interface Sends {
    sendStraight(send: (door: { handedOver(): void }) => Promise<void>): Promise<void>;
  }
  const sends = (c: Sends, n: number) =>
    c.sendStraight(async (door) => {
      gate.sent.push(`dHg${n}`);
      door.handedOver();
      await gate.sending(n);
    });
  const step = (n: number) => ({
    title: { key: 'act.vault.shown.called', values: { name: `step ${n}` } },
    run: async (
      c: Sends & { signal: AbortSignal; show(w: unknown): void; proposingApproves?(approves: boolean): void }
    ) => {
      if (n === 1) c.proposingApproves?.(gate.approves);
      if (n === 2) await gate.wait;
      if (c.signal.aborted) throw new Error('stopped before it was built');
      gate.built.push(n);
      await sends(c, n);
      if (n === 3)
        c.show({
          key: 'act.join-by-code.over.fingerprint',
          values: { fingerprint: 'K7QM-2XRT-9VBN-4HCD-PW3S', address: 'an address' }
        });
    }
  });
  const action = {
    headline: 'ask.act.headline',
    shown: async (intent: { fields: Record<string, string> }) => [
      { key: 'act.vault.shown.called', values: { name: intent.fields['vault'] ?? '' }, from: 'page' },
      { key: 'ask.committee.check', from: 'action' }
    ],
    checks: [{ key: 'ask.committee.check' }],
    checksFor: (intent: { fields: Record<string, string> }) => [
      { key: 'act.vault.shown.called', values: { name: `checked for ${intent.fields['vault'] ?? ''}` } }
    ],
    check: async () => null,
    steps: () => [step(1), step(2), step(3)]
  };
  type Ctx = Sends & {
    confirm(lines: readonly unknown[]): Promise<void>;
    confirmFee(lines: readonly unknown[]): Promise<boolean>;
    invitations: { acceptSigner(invitation: string, body: unknown): Promise<unknown> };
  };
  const READ = [{ key: 'act.vault.shown.called', values: { name: 'read with the seat keys' } }];
  /* Reads with the seat's keys, asks for the Confirm, and only then hands its transaction over. */
  const reads = {
    title: { key: 'act.vault.shown.called', values: { name: 'read' } },
    run: async (c: Ctx) => {
      gate.built.push(0);
      await c.confirm(READ);
      gate.built.push(1);
      await sends(c, 1);
    }
  };
  const fails = {
    title: { key: 'act.vault.shown.called', values: { name: 'read' } },
    run: async () => {
      throw new StepRefused({ key: 'ask.act.unread' });
    }
  };
  const late = {
    title: { key: 'act.vault.shown.called', values: { name: 'read' } },
    run: async (c: Ctx) => {
      await sends(c, 1);
      await c.confirm(READ);
      gate.built.push(1);
    }
  };
  /* Writes to the service, sending nothing to the chain, and only then asks for the Confirm. */
  const wrote = {
    title: { key: 'act.vault.shown.called', values: { name: 'read' } },
    run: async (c: Ctx) => {
      await c.invitations.acceptSigner('1', {});
      await c.confirm(READ);
      gate.built.push(1);
    }
  };
  const twice = {
    title: { key: 'act.vault.shown.called', values: { name: 'read' } },
    run: async (c: Ctx) => {
      await c.confirm(READ);
      gate.built.push(1);
      await c.confirm(READ);
      gate.built.push(2);
    }
  };
  /* Hands its transaction over, then asks whether to pay a fee from the person's own DUST. */
  const fee = {
    title: { key: 'act.vault.shown.called', values: { name: 'read' } },
    run: async (c: Ctx) => {
      await sends(c, 1);
      if (await c.confirmFee(READ)) gate.built.push(1);
    }
  };
  /* Its payment was given to a proving service and is not seen landed: the step waits on it until it is cut short. */
  const held = {
    title: { key: 'act.vault.shown.called', values: { name: 'paid' } },
    run: async (c: { signal: AbortSignal; heldByAService(notSentHere: number | null): void }) => {
      c.heldByAService(1);
      gate.built.push(1);
      await new Promise<never>((_, no) =>
        c.signal.addEventListener('abort', () => no(new Error('cut short')), { once: true })
      );
    }
  };
  const withSteps = (steps: readonly unknown[]) => ({ ...action, steps: () => steps });
  const acts: Record<string, unknown> = {
    'three-transfers': action,
    'three-transfers-sent': action,
    'left-over': withSteps([
      {
        title: { key: 'act.vault.shown.called', values: { name: 'left' } },
        run: async (c: { tell(o: unknown): void }) => {
          if (gate.leaves === 'short') c.tell({ approvals: 1, needed: 2 });
          return gate.leaves === 'short' ? 'done' : gate.leaves;
        }
      }
    ]),
    'reads-the-role': withSteps([step(1), { ...step(2), title: { key: 'act.raise-run.step.raise' } }]),
    'read-then-sign': withSteps([reads, step(2)]),
    'read-fails': withSteps([fails, step(2)]),
    'confirm-after-a-send': withSteps([late, step(2)]),
    'confirm-after-a-write': withSteps([wrote, step(2)]),
    'confirms-twice': withSteps([twice, step(2)]),
    'fee-after-a-send': withSteps([fee]),
    'held-by-a-service': withSteps([held])
  };
  return { ACTIONS: acts, actionFor: (name: string) => acts[name] ?? null };
});

import { Buffer as PolyfillBuffer } from 'buffer/';

(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

import { verifyAssertion } from 'midnight-identity';
import { usePasskey } from 'midnight-identity/browser';
import { newSecret } from 'midnight-identity/keys/derivation';
import { identityFromSecret } from 'midnight-identity/keys/derivation';
import type { Passkey } from 'midnight-identity/passkey/verify';
import type { ActStop, ChannelWindow } from 'midnight-identity/profile/channel';
import {
  ACT_CALL_SCHEMA,
  ACT_CALLED_SCHEMA,
  ACT_ENDED_SCHEMA,
  ACT_STOPS,
  PROGRESS_SCHEMA,
  READY_PING
} from 'midnight-identity/profile/channel';
import { walletIdOf } from 'midnight-identity/store';

import { nameWallet } from '../accounts/wallet-names.js';
import { App } from '../app.js';
import { DWELL_MS } from '../framing.js';
import { forgetApprovalBeforeThePasskey } from '../framing.js';
import en from '../locales/en.json';
import { Approve } from '../screens/approve.js';
import { ActOver } from '../screens/ask-over.js';
import { SessionProvider, useSession } from '../session.js';
import { aBrowserWith } from '../testing/open-wallet.js';
import { act } from '../testing/render.js';
import { settled } from '../testing/settled-channel.js';
import { aFreshBrowser, aWalletHere } from '../testing/wallets-here.js';
import { type EndedHere, forgetTheEnd } from './ended-here.js';

const ASKER = 'https://app.payroll.example';
const VAULT = 'c'.repeat(64);
const mockUsePasskey = vi.mocked(usePasskey);
const mockVerifyAssertion = vi.mocked(verifyAssertion);

const passkeyFixture = (credentialId: string): Passkey => ({
  credentialId,
  personHandle: 'person-1',
  publicKeySpki: new Uint8Array([1, 2, 3]),
  algorithm: -7,
  signCount: 0,
  provenBySignIn: false,
  rpId: 'localhost',
  syncsToACloud: false,
  backedUpNow: false,
  transports: []
});
const passkeyAnswers = (credentialId: string): void => {
  mockUsePasskey.mockResolvedValueOnce({
    credentialId,
    clientDataJSON: new Uint8Array(),
    authenticatorData: new Uint8Array(),
    signature: new Uint8Array(),
    userHandle: 'cGVyc29uLTE'
  });
  mockVerifyAssertion.mockResolvedValueOnce({
    personHandle: 'person-1',
    signCount: 0,
    userVerified: false,
    backedUpNow: false,
    passkey: passkeyFixture(credentialId)
  });
};
const putWallet = async (): Promise<void> => {
  const secret = newSecret();
  await aWalletHere({ secret, passkeys: [passkeyFixture('cred-a')] });
  await nameWallet(walletIdOf(secret), 'Everyday');
};

let asked = 0;
const actAsk = (): Record<string, unknown> => ({
  schema: 'midnight-identity/disclosure-request/v1',
  kind: 'act',
  requester: { name: 'Payroll', rdns: 'example.payroll' },
  purpose: 'To move money between your vaults.',
  nonce: `act-${(asked += 1)}`,
  expiresAt: Date.now() + 20 * 60_000,
  progress: PROGRESS_SCHEMA,
  intent: { name: 'three-transfers', vault: VAULT }
});

/* The page that opened this window. */
let posted: Record<string, unknown>[] = [];
let asking: Record<string, unknown> | null = null;
const send = (data: unknown, source: unknown): void => {
  const event = new Event('message');
  Object.defineProperties(event, { data: { value: data }, origin: { value: ASKER }, source: { value: source } });
  window.dispatchEvent(event);
};
/* One page per test: a reply the last test's page still has in flight is then not from this window's opener. */
const aPageOpeningTheWindow = () => {
  const page = {
    postMessage: (m: Record<string, unknown>) => {
      posted.push(m);
      if (m['schema'] === READY_PING && asking !== null) {
        const sending = asking;
        setTimeout(() => send(sending, page), 0);
      }
      if (m['schema'] === ACT_CALL_SCHEMA) {
        const sending = {
          schema: ACT_CALLED_SCHEMA,
          nonce: m['nonce'],
          n: m['n'],
          outcome: 'answered',
          status: 200,
          body: {}
        };
        setTimeout(() => send(sending, page), 0);
      }
    }
  };
  return page;
};
const of = (schema: string) => posted.filter((m) => m['schema'] === schema);

/** The state each step is listed in, in order. */
const statesListed = () =>
  [...document.querySelectorAll('[data-act-steps] [data-step]')].map((x) => x.getAttribute('data-step-state'));
/** The folded words of a question, under their own line. */
const howItWorks = (): HTMLElement =>
  [...document.querySelectorAll<HTMLElement>('[data-slot="trace-collapsible"]')].find((x) =>
    x.textContent?.startsWith((en as Record<string, string>)['act.confirm.how']!)
  )!;

let phaseNow = '';
/* Every phase the wallet has been in, in order, so a wait can be on the lock having been set and not on the phase being seen at the moment it is polled. */
const phases: string[] = [];
function Phase(): null {
  const name = useSession().phase.name;
  useEffect(() => {
    phaseNow = name;
    phases.push(name);
  }, [name]);
  return null;
}
/** Resolves once the wallet has gone from open to locked: the lock the action's end sets. */
const lockedAfterBeingOpen = (): Promise<void> =>
  until(() => {
    const opened = phases.indexOf('unlocked');
    expect(opened).toBeGreaterThanOrEqual(0);
    expect(phases.lastIndexOf('locked')).toBeGreaterThan(opened);
  });

const runFromTheWindow = async (name?: string): Promise<void> => {
  asking = name === undefined ? actAsk() : { ...actAsk(), intent: { name, vault: VAULT } };
  render(
    <SessionProvider>
      <App />
      <Phase />
    </SessionProvider>
  );
  await until(() => expect(document.querySelector('[data-ask-window="act"]')).not.toBeNull());
  await until(() => expect(document.querySelector('[data-act-shown]')).not.toBeNull());
  passkeyAnswers('cred-a');
  fireEvent.click(document.querySelector<HTMLElement>('[data-approve-window]')!);
};

beforeEach(async () => {
  cleanup();
  vi.clearAllMocks();
  mockUsePasskey.mockReset();
  mockVerifyAssertion.mockReset();
  await aFreshBrowser();
  forgetApprovalBeforeThePasskey();
  forgetTheEnd();
  posted = [];
  phases.length = 0;
  asking = null;
  gate.sent = [];
  gate.sending = async () => undefined;
  gate.built = [];
  gate.wait = Promise.resolve();
  window.location.hash = '#/approve';
  Object.defineProperty(window, 'opener', { configurable: true, value: aPageOpeningTheWindow() });
  await putWallet();
});

describe('an action runs whole in one window, on one passkey', () => {
  it("the window shows what the action does before the passkey, marking the page's own words", async () => {
    asking = actAsk();
    render(
      <SessionProvider>
        <App />
      </SessionProvider>
    );
    await until(() => expect(document.querySelector('[data-act-shown]')).not.toBeNull());
    /* RED WHEN: a line only the page says is shown as if this wallet had read it. */
    expect(document.querySelector('[data-shown-from="page"]')?.textContent).toContain('Only the page says this');
    expect(document.querySelector('[data-shown-from="page"]')?.textContent).toContain(VAULT);
    /* RED WHEN: the action's own account of what it does or checks is marked as the page's words or as something this wallet read. */
    const own = document.querySelector('[data-shown-from="action"]')?.textContent ?? '';
    expect(own).not.toBe('');
    expect(own).not.toContain('Only the page says this');
    expect(own).not.toContain('This wallet read this itself');
    /* RED WHEN: the steps or what is checked after the passkey are not listed before Approve. */
    expect(document.querySelectorAll('[data-act-steps] [data-step]')).toHaveLength(3);
    expect(document.querySelector('[data-checked-after-the-passkey]')).not.toBeNull();
    /* RED WHEN: the window lists an action's fixed checks where the ask it runs names checks of its own. */
    expect(document.querySelector('[data-checked-after-the-passkey]')?.textContent).toContain(`checked for ${VAULT}`);
    expect(mockUsePasskey).not.toHaveBeenCalled();
  });

  it('three steps send three transactions from this wallet, with each step said, through one window and one passkey', async () => {
    await runFromTheWindow();
    await until(() => expect(of(ACT_ENDED_SCHEMA)).toHaveLength(1));
    /* RED WHEN: the action asks for a passkey per step, or a second press, rather than running on the one Approve. */
    expect(mockUsePasskey).toHaveBeenCalledTimes(1);
    expect(gate.sent).toEqual(['dHg1', 'dHg2', 'dHg3']);
    /* RED WHEN: a transaction, or any part of one, is handed to the page. */
    expect(JSON.stringify(posted)).not.toContain('dHg');
    /* RED WHEN: the page is not told which step is running, so it cannot show progress or keep waiting. */
    expect(of(PROGRESS_SCHEMA).map((m) => m['step'])).toEqual([1, 2, 3]);
    expect(of(ACT_ENDED_SCHEMA)[0]).toMatchObject({
      ended: 'done',
      step: 3,
      steps: 3,
      unconfirmed: 0,
      intent: 'three-transfers'
    });
  });

  it('the opened wallet is locked again when the action ends, and the window says how it ended', async () => {
    await runFromTheWindow();
    await until(() => expect(of(ACT_ENDED_SCHEMA)).toHaveLength(1));
    /* RED WHEN: the seed the passkey opened is still held once the action has ended, or was never opened. */
    await lockedAfterBeingOpen();
    expect(phaseNow).toBe('locked');
    /* RED WHEN: the locked window forgets the action, and shows the unlock screen or a waiting line instead. */
    await until(() => expect(document.querySelector('[data-act-ended="done"]')).not.toBeNull());
    /* RED WHEN: what a done action gave its window to show, a fingerprint to read out, is not shown there. */
    expect(document.querySelector('[data-act-shown-at-the-end]')?.textContent).toContain('K7QM-2XRT-9VBN-4HCD-PW3S');
    /* RED WHEN: the page is not told that the window shows something, and puts it away. */
    expect(of(ACT_ENDED_SCHEMA)[0]).toMatchObject({ ended: 'done', stays: true });
    /* RED WHEN: what a done action shows in its window is also sent to the page. */
    expect(JSON.stringify(posted)).not.toContain('K7QM');
  });

  it('Stop while a proving service holds a payment says that service could still send it, and tells the page', async () => {
    await runFromTheWindow('held-by-a-service');
    await until(() => expect(gate.built).toEqual([1]));
    await until(() => expect(document.querySelector('[data-act-stop]')).not.toBeNull());
    fireEvent.click(document.querySelector<HTMLElement>('[data-act-stop]')!);
    await until(() => expect(document.querySelector('[data-act-ended="stopped"]')).not.toBeNull());
    const words = en as Record<string, string>;
    /* RED WHEN: the stopped window says nothing of the payment a service was given and may still send. */
    expect(document.querySelector('[data-act-held-by-a-service]')?.textContent).toBe(
      words['act.prove-here.may-still-send']
    );
    /* RED WHEN: the window says this wallet sent a transaction, when only the service has it. */
    expect(document.querySelector('[data-act-unconfirmed]')).toBeNull();
    /* RED WHEN: the page is told that nothing of this action may still land. */
    expect(of(ACT_ENDED_SCHEMA)[0]).toMatchObject({ ended: 'stopped', why: 'stopped', unconfirmed: 1 });
  });

  it('Stop between two steps leaves "step 2 of 3", and nothing more is sent', async () => {
    let landed = (): void => undefined;
    gate.sending = (n) =>
      n === 1
        ? new Promise((resolve) => {
            landed = resolve;
          })
        : Promise.resolve();
    await runFromTheWindow();
    await until(() => expect(gate.sent).toHaveLength(1));
    await until(() => expect(document.querySelector('[data-act-stop]')).not.toBeNull());
    /* RED WHEN: the running window lists no steps, or does not say aloud which one it is at. */
    expect(statesListed()).toEqual(['running', 'waiting', 'waiting']);
    expect(document.querySelector('[data-act-said]')?.textContent).toMatch(/^Step 1 of 3: .*\. Running\.$/u);
    /* RED WHEN: the press that approved has gone and the keyboard is left nowhere. */
    expect(document.activeElement).toBe(document.querySelector('[data-act-running]'));
    fireEvent.click(document.querySelector<HTMLElement>('[data-act-stop]')!);
    /* The first step settles now: its transaction was sent before Stop. */
    landed();
    await until(() => expect(of(ACT_ENDED_SCHEMA)).toHaveLength(1));
    /* RED WHEN: Stop does not stop, or the step after it starts and sends another transaction. */
    expect(gate.sent).toEqual(['dHg1']);
    expect(gate.built).toEqual([1]);
    /* RED WHEN: the page is not told where the action stopped, or the transaction already sent is not counted. */
    expect(of(ACT_ENDED_SCHEMA)[0]).toMatchObject({
      ended: 'stopped',
      why: 'stopped',
      step: 2,
      steps: 3,
      unconfirmed: 1
    });
    await until(() => expect(phaseNow).toBe('locked'));
    await until(() => expect(document.querySelector('[data-act-ended="stopped"]')).not.toBeNull());
    /* RED WHEN: the steps go when the action ends, or the one the person stopped at is said not to have finished. */
    expect(statesListed()).toEqual(['done', 'stopped', 'not-run']);
    /* RED WHEN: the stopped screen does not say how many transactions had already gone, or not what to do about them. */
    const unconfirmed = document.querySelector('[data-act-unconfirmed]')?.textContent;
    expect(unconfirmed).toBe((en as Record<string, string>)['act.over.unconfirmed_one']);
    expect(unconfirmed).toContain('Wait a few minutes before you do anything more on the page');
    expect(document.querySelector('[data-ask-over]')?.textContent).toContain('Stopped at step 2 of 3');
  });

  it('a send that fails stops the action at that step, and nothing more is sent', async () => {
    gate.sending = async (n) => {
      if (n === 2) throw new Error('the network refused it');
    };
    await runFromTheWindow();
    await until(() => expect(of(ACT_ENDED_SCHEMA)).toHaveLength(1));
    /* RED WHEN: a failed send is taken as sent, and the next step is built on it. */
    expect([gate.sent, gate.built]).toEqual([
      ['dHg1', 'dHg2'],
      [1, 2]
    ]);
    expect(of(ACT_ENDED_SCHEMA)[0]).toMatchObject({
      ended: 'stopped',
      why: 'step-failed',
      step: 2,
      steps: 3,
      unconfirmed: 2
    });
    await until(() => expect(phaseNow).toBe('locked'));
    await until(() => expect(document.querySelector('[data-act-ended="stopped"]')).not.toBeNull());
    /* RED WHEN: the page is not told that a stopped action must be read. */
    expect(of(ACT_ENDED_SCHEMA)[0]).toMatchObject({ stays: true });
    /* RED WHEN: a step that failed is listed as stopped by the person, or as done. */
    expect(statesListed()).toEqual(['done', 'not-finished', 'not-run']);
  });

  it.each([
    ['nothing, for a role that only starts runs', false, null],
    ['that it counts, for a role that approves', true, 'counts-as-approval']
  ])('says of proposing, once a step has read the role, %s', async (_, approves, note) => {
    gate.approves = approves;
    let go = (): void => undefined;
    gate.wait = new Promise<void>((resolve) => {
      go = resolve;
    });
    await runFromTheWindow('reads-the-role');
    const second = () => document.querySelector('[data-step="2"]');
    await until(() => expect(second()?.getAttribute('data-step-state')).toBe('running'));
    /* RED WHEN: a person whose role only starts runs is told their proposal approves, or one whose role approves is told nothing. */
    expect(second()?.getAttribute('data-step-note') ?? null).toBe(note);
    go();
    await until(() => expect(of(ACT_ENDED_SCHEMA)).toHaveLength(1));
    await until(() => expect(phaseNow).toBe('locked'));
  });

  it.each([
    ['needs-approvals', true],
    ['not-finished', true],
    ['not-run', true],
    ['short', true],
    ['done', false],
    ['not-needed', false]
  ])('an action done with its step %s tells the page whether its window stays: %s', async (leaves, stays) => {
    gate.leaves = leaves;
    await runFromTheWindow('left-over');
    await until(() => expect(of(ACT_ENDED_SCHEMA)).toHaveLength(1));
    /* RED WHEN: the page puts away a window that says something is still open, or keeps one that says nothing is. */
    expect(of(ACT_ENDED_SCHEMA)[0]!['stays'] ?? false).toBe(stays);
    await until(() => expect(phaseNow).toBe('locked'));
  });

  /*
   * RED WHEN: what a step read with the seat's keys is not shown in the window before anything is handed over; the
   * Confirm is a second passkey or a second unlock; or the step goes on, or hands anything over, before Confirm.
   */
  it('an action that reads what it approves shows it in the same window after the one passkey, and hands nothing over before Confirm', async () => {
    await runFromTheWindow('read-then-sign');
    await until(() => expect(document.querySelector('[data-act-confirm]')).not.toBeNull());
    expect(document.querySelector('[data-act-read]')?.textContent).toContain('read with the seat keys');
    expect(gate.sent).toEqual([]);
    expect(gate.built).toEqual([0]);
    expect(phaseNow).toBe('unlocked');
    fireEvent.click(document.querySelector<HTMLElement>('[data-act-confirm-button]')!);
    await until(() => expect(of(ACT_ENDED_SCHEMA)).toHaveLength(1));
    expect(of(ACT_ENDED_SCHEMA)[0]).toMatchObject({
      ended: 'done',
      step: 2,
      steps: 2,
      intent: 'read-then-sign'
    });
    expect(gate.sent).toEqual(['dHg1', 'dHg2']);
    /* RED WHEN: an action simply done tells the page to leave its window open. */
    expect(of(ACT_ENDED_SCHEMA)[0]).not.toHaveProperty('stays');
    /* RED WHEN: confirming asks for the passkey again. */
    expect(mockUsePasskey).toHaveBeenCalledTimes(1);
    await until(() => expect(phaseNow).toBe('locked'));
  });

  it('holds the wallet open for as long as it runs, its own question included', async () => {
    await runFromTheWindow('read-then-sign');
    await until(() => expect(document.querySelector('[data-act-confirm]')).not.toBeNull());
    const later = Date.now() + 60 * 60_000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(later);
    fireEvent.focus(window);
    /* RED WHEN: a wallet locks itself, and stops its worker, under a company's action that takes long. */
    expect(phaseNow).toBe('unlocked');
    clock.mockRestore();
    fireEvent.click(document.querySelector<HTMLElement>('[data-act-confirm-button]')!);
    await until(() => expect(phaseNow).toBe('locked'));
    expect(of(ACT_ENDED_SCHEMA)[0]).toMatchObject({ ended: 'done' });
  });

  it('the fee question after a hand-over is shown as that, not as a read before anything was sent', async () => {
    await runFromTheWindow('fee-after-a-send');
    await until(() => expect(document.querySelector('[data-act-confirm]')).not.toBeNull());
    const words = en as Record<string, string>;
    /* RED WHEN: the fee question says nothing was sent yet, as the read question does, or names another button. */
    expect(document.querySelector('[data-act-confirm]')?.textContent).toBe(words['act.confirm.fee-title']);
    expect(document.querySelector('[data-act-confirm-lede]')?.textContent).not.toContain('Nothing is approved');
    expect(document.querySelector('[data-act-confirm-button]')?.textContent).toBe(words['act.confirm.fee-button']);
    const how = howItWorks();
    fireEvent.click(how.querySelector('button')!);
    /* RED WHEN: the folded words are those of a question asked before anything was handed over. */
    expect(how.textContent).not.toMatch(/signed or sent to the network yet/u);
    expect(how.textContent!.length).toBeGreaterThan(words['act.confirm.how']!.length + 40);
    fireEvent.click(document.querySelector<HTMLElement>('[data-act-confirm-button]')!);
    await until(() => expect(of(ACT_ENDED_SCHEMA)).toHaveLength(1));
    expect(gate.built).toEqual([1]);
  });

  /* RED WHEN: Stop at the window's Confirm lets the step go on, or anything is handed to the page after it. */
  it('Stop at the Confirm signs nothing and hands nothing to the page', async () => {
    await runFromTheWindow('read-then-sign');
    await until(() => expect(document.querySelector('[data-act-confirm]')).not.toBeNull());
    fireEvent.click(document.querySelector<HTMLElement>('[data-act-stop]')!);
    await until(() => expect(of(ACT_ENDED_SCHEMA)).toHaveLength(1));
    expect(of(ACT_ENDED_SCHEMA)[0]).toMatchObject({
      ended: 'stopped',
      why: 'stopped',
      step: 1,
      unconfirmed: 0
    });
    expect(gate.sent).toEqual([]);
    expect(gate.built).toEqual([0]);
    expect(mockUsePasskey).toHaveBeenCalledTimes(1);
    await until(() => expect(phaseNow).toBe('locked'));
  });

  /* RED WHEN: a read that failed still asks for the Confirm, or anything is handed to the page after it. */
  it('a read that fails signs nothing, asks no Confirm, and says why', async () => {
    await runFromTheWindow('read-fails');
    await until(() => expect(of(ACT_ENDED_SCHEMA)).toHaveLength(1));
    expect(of(ACT_ENDED_SCHEMA)[0]).toMatchObject({ ended: 'stopped', why: 'check-failed', step: 1, unconfirmed: 0 });
    expect(gate.sent).toEqual([]);
    expect(document.querySelector('[data-act-confirm]')).toBeNull();
    await until(() => expect(document.querySelector('[data-act-ended="stopped"]')).not.toBeNull());
    await until(() => expect(phaseNow).toBe('locked'));
  });

  /* RED WHEN: a step can ask for the Confirm after it has handed something to the page, so the person confirms what has already gone. */
  it('a Confirm asked after anything was handed over stops the action, and nothing more is handed over', async () => {
    await runFromTheWindow('confirm-after-a-send');
    await until(() => expect(of(ACT_ENDED_SCHEMA)).toHaveLength(1));
    expect(of(ACT_ENDED_SCHEMA)[0]).toMatchObject({ ended: 'stopped', why: 'step-failed', step: 1, unconfirmed: 1 });
    expect(gate.sent).toHaveLength(1);
    expect(gate.built).toEqual([]);
    expect(document.querySelector('[data-act-confirm]')).toBeNull();
    await until(() => expect(phaseNow).toBe('locked'));
  });

  /* RED WHEN: a step can write to the service, sending nothing to the chain, and still ask the person to confirm afterwards. */
  it('a Confirm asked after a write that sends nothing to the chain stops the action too', async () => {
    await runFromTheWindow('confirm-after-a-write');
    await until(() => expect(of(ACT_ENDED_SCHEMA)).toHaveLength(1));
    expect(of(ACT_CALL_SCHEMA).map((m) => [m['method'], m['path']])).toEqual([
      ['POST', '/api/invites/1/accept-signer']
    ]);
    expect(of(ACT_ENDED_SCHEMA)[0]).toMatchObject({ ended: 'stopped', why: 'step-failed', step: 1 });
    expect(gate.built).toEqual([]);
    expect(document.querySelector('[data-act-confirm]')).toBeNull();
    await until(() => expect(phaseNow).toBe('locked'));
  });

  /* RED WHEN: an action can ask the person to confirm twice, so a second question could follow what the first one showed. */
  it('a second Confirm in one action stops it', async () => {
    await runFromTheWindow('confirms-twice');
    await until(() => expect(document.querySelector('[data-act-confirm-button]')).not.toBeNull());
    fireEvent.click(document.querySelector<HTMLElement>('[data-act-confirm-button]')!);
    await until(() => expect(of(ACT_ENDED_SCHEMA)).toHaveLength(1));
    expect(of(ACT_ENDED_SCHEMA)[0]).toMatchObject({ ended: 'stopped', why: 'step-failed', step: 1, unconfirmed: 0 });
    expect(gate.built).toEqual([1]);
    await until(() => expect(phaseNow).toBe('locked'));
  });

  /*
   * RED WHEN: the Confirm takes Stop's place, focus lands on a button, the question omits that Confirm is a button and
   * not a passkey, or a long address in what was read cannot wrap.
   */
  it('the Confirm window keeps Stop where it was, puts focus on its heading, and says Confirm is a button, not a passkey', async () => {
    await runFromTheWindow('read-then-sign');
    await until(() => expect(document.querySelector('[data-act-confirm]')).not.toBeNull());
    const bar = document.querySelector('[data-ask-actions]')!;
    expect(bar.querySelector('button')?.hasAttribute('data-act-stop')).toBe(true);
    await until(() => expect(document.activeElement).toBe(document.querySelector('[data-act-confirm]')));
    /* The line that nothing has gone yet always shows; the rest is one press away. */
    expect(document.querySelector('[data-act-confirm-lede]')?.textContent).toContain(
      'Nothing is approved, signed or sent until you press Confirm'
    );
    const how = howItWorks();
    fireEvent.click(how.querySelector('button')!);
    expect(how.textContent).toMatch(/Step 1 of 2 of the same action\..*not another passkey/u);
    /* The step that asks says it waits for the person. */
    expect(document.querySelector('[data-step="1"]')?.getAttribute('data-step-state')).toBe('asking');
    expect(document.querySelector('[data-act-read]')?.className).toContain('wrap-anywhere');
    fireEvent.click(document.querySelector<HTMLElement>('[data-act-stop]')!);
    await until(() => expect(of(ACT_ENDED_SCHEMA)).toHaveLength(1));
    await until(() => expect(phaseNow).toBe('locked'));
  });

  it('an action that ended with a step still running never says its keys and work are over', () => {
    const end = {
      ended: {
        schema: ACT_ENDED_SCHEMA,
        nonce: 'n',
        intent: 'three-transfers',
        ended: 'stopped',
        step: 1,
        steps: 3,
        unconfirmed: 0,
        why: 'out-of-time'
      },
      says: null,
      listed: [],
      abandoned: true
    } as const;
    render(<ActOver end={end} framed={false} />);
    /* RED WHEN: a step left running is described as if the keys it could reach were already gone and its work done. */
    expect(document.querySelector('[data-act-locked]')?.textContent).toContain('may still be finishing');
    expect(document.querySelector('[data-act-locked]')?.textContent).not.toContain('no longer held here');
  });
});

describe('the window before the passkey shows only what is being approved, never which way the calls go', () => {
  const shownFor = async (path?: string): Promise<string> => {
    asking = {
      ...actAsk(),
      intent: { name: 'three-transfers-sent', vault: VAULT, ...(path === undefined ? {} : { path }) }
    };
    render(
      <SessionProvider>
        <App />
      </SessionProvider>
    );
    await until(() => expect(document.querySelector('[data-act-shown]')).not.toBeNull());
    return document.querySelector('[data-act-shown]')?.textContent ?? '';
  };

  it('whatever way a page names, the lines the passkey approves are the same, and none of them is about the way', async () => {
    const plain = await shownFor();
    const words = en as Record<string, string>;
    for (const path of ['chain', 'service']) {
      cleanup();
      /* RED WHEN: a page naming a way in the act changes what the person approves, or asks them to choose it. */
      expect(await shownFor(path), path).toBe(plain);
    }
    /* RED WHEN: the window before the passkey speaks of a fallback no call has used yet. */
    for (const key of Object.keys(words).filter((k) => k.startsWith('act.fell-back.')))
      expect(plain).not.toContain(words[key]);
    expect(mockUsePasskey).not.toHaveBeenCalled();
  });
});

describe('the stopped window says truly what had left the wallet, and what pressing again does', () => {
  const words = en as Record<string, string>;
  const stopped = (intent: string, why: ActStop, unconfirmed: number): EndedHere => ({
    ended: {
      schema: ACT_ENDED_SCHEMA,
      nonce: 'n',
      intent,
      ended: 'stopped',
      step: 3,
      steps: 4,
      unconfirmed,
      why
    },
    says: { key: 'act.private-deposit.why.not-yet-seen' },
    listed: [],
    abandoned: false
  });
  const title = (): string => document.querySelector('[data-slot="alert-title"]')?.textContent ?? '';

  it('has words for every way an action can stop', () => {
    for (const why of ACT_STOPS) {
      /* RED WHEN: a way an action can stop has no words, so the stopped window's title is the raw key. */
      expect(words[`act.why.${why}`], why).toBeTypeOf('string');
    }
  });

  it('never titles a refusal after a send as if nothing was built', () => {
    render(<ActOver end={stopped('private-deposit', 'check-failed', 1)} framed={false} />);
    /* RED WHEN: a refusal after a send is titled as having sent nothing. */
    expect(title()).toBe(words['act.over.refused-maybe-sent']);
    cleanup();
    render(<ActOver end={stopped('give-vault-keys', 'check-failed', 0)} framed={false} />);
    /* RED WHEN: a refusal before anything was handed over is not titled as one. */
    expect(title()).toBe(words['act.why.check-failed']);
  });

  it('says per action what pressing again on the page does, and never that it carries on from the step it stopped at', () => {
    render(<ActOver end={stopped('private-deposit', 'out-of-time', 1)} framed={false} />);
    /* RED WHEN: a stopped deposit invites pressing again as if that carried it on, when it makes a new deposit. */
    expect(document.querySelector('[data-act-continue]')?.textContent).toBe(words['act.private-deposit.over.continue']);
    cleanup();
    render(<ActOver end={stopped('create-vault', 'out-of-time', 1)} framed={false} />);
    /* RED WHEN: a stopped vault creation does not say that Create vault starts a new vault. */
    expect(document.querySelector('[data-act-continue]')?.textContent).toBe(words['act.create-vault.over.continue']);
    cleanup();
    render(<ActOver end={stopped('finish-company', 'out-of-time', 1)} framed={false} />);
    /* RED WHEN: the window says the action is taken up from the step it stopped at, when it always starts at the first. */
    expect(document.querySelector('[data-act-continue]')?.textContent).toBe(words['act.over.continue']);
    expect(document.querySelector('[data-act-continue]')?.textContent).not.toMatch(/from step/);
  });
  it('a stopped removal of a signer says pressing again finds the removal it raised, and raises nothing twice', () => {
    render(<ActOver end={stopped('remove-signer', 'out-of-time', 1)} framed={false} />);
    /* RED WHEN: a stopped removal says pressing again starts from the first step, when it finds the removal already raised. */
    expect(document.querySelector('[data-act-continue]')?.textContent).toBe(words['act.remove-signer.over.continue']);
  });

  it('a stopped one-off payment says pressing again proposes a second payment', () => {
    render(<ActOver end={stopped('one-off-payment', 'out-of-time', 1)} framed={false} />);
    /* RED WHEN: a stopped one-off invites pressing Pay again as if that carried this payment on, when it proposes another. */
    expect(document.querySelector('[data-act-continue]')?.textContent).toBe(words['act.one-off-payment.over.continue']);
  });

  it('a one-off payment that ends awaiting approvals is not told as done with every step run', () => {
    const ended = (outcome: Record<string, string | number>): EndedHere => ({
      ended: {
        schema: ACT_ENDED_SCHEMA,
        nonce: 'n',
        intent: 'one-off-payment',
        ended: 'done',
        step: 6,
        steps: 6,
        unconfirmed: 0,
        outcome
      },
      says: null,
      listed: [],
      abandoned: false
    });
    render(<ActOver end={ended({ state: 'awaiting-approvals', approvals: 1, needed: 2 })} framed={false} />);
    /* RED WHEN: a payment still short of its approvals ends titled Done, saying all its steps ran. */
    expect(document.querySelector('[data-ask-over]')?.textContent).toBe(
      words['act.one-off-payment.over.awaiting-title']
    );
    expect(document.querySelector('[data-act-left-to-do]')?.textContent).toBe(
      'Proposed. Not paid yet: the payment needs 2 approvals and has 1. Once the others approve, a signer carries it out.'
    );
    cleanup();
    render(<ActOver end={ended({ state: 'paid', approvals: 2, needed: 2 })} framed={false} />);
    /* RED WHEN: a payment carried out is not told as done. */
    expect(document.querySelector('[data-ask-over]')?.textContent).toBe(words['act.over.done-title']);
  });

  it('a done action shows every set of words its steps gave, in order, and a link that can be copied', async () => {
    const copied = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copied } });
    const end: EndedHere = {
      ended: {
        schema: ACT_ENDED_SCHEMA,
        nonce: 'n',
        intent: 'invite',
        ended: 'done',
        step: 4,
        steps: 4,
        unconfirmed: 0,
        outcome: { state: 'filed' }
      },
      says: { key: 'act.invite.over.link', values: { name: 'Dee', link: 'https://app.example/join/a#b' } },
      more: [{ key: 'act.upkeep.left.seat-rights-unread', values: { seats: 's1' } }],
      listed: [],
      abandoned: false
    };
    render(<ActOver end={end} framed={false} />);
    /* RED WHEN: an invitation's link, or a warning shown after it, is not on the window once the action is done. */
    const [invitation, warning] = document.querySelectorAll('[data-act-shown-at-the-end]');
    expect(invitation!.textContent).toContain(words['act.invite.over.link']!.replace('{name}', 'Dee'));
    expect(warning!.textContent).toBe(words['act.upkeep.left.seat-rights-unread']!.replace('{seats}', 's1'));
    /* RED WHEN: the link is cut, or cannot be taken from the window with one press. */
    expect(invitation!.querySelector('input')!.value).toBe('https://app.example/join/a#b');
    await act(async () => {
      fireEvent.click(invitation!.querySelector('button')!);
    });
    expect(copied).toHaveBeenCalledWith('https://app.example/join/a#b');
    expect(invitation!.textContent).toContain(words['act.over.link-copied']);
  });
});

describe("a framed wallet's Confirm is held like its Approve, from the moment it appears", () => {
  const identity = identityFromSecret(newSecret());
  const SECRET = newSecret();
  const messageFrom = (source: unknown, data: unknown): MessageEvent => {
    const event = new MessageEvent('message', { data, origin: ASKER });
    Object.defineProperty(event, 'source', { value: source });
    return event;
  };
  const framedPage = () => {
    const handlers: ((e: MessageEvent) => void)[] = [];
    /* The page around the frame. */
    const parent = {
      postMessage: (m: Record<string, unknown>) => {
        posted.push(m);
      }
    };
    const view: ChannelWindow = {
      opener: null,
      parent,
      get self() {
        return view;
      },
      location: { ancestorOrigins: [ASKER] },
      addEventListener: (_t: 'message', h: (e: MessageEvent) => void) => {
        handlers.push(h);
      },
      removeEventListener: vi.fn()
    };
    const ask = (data: unknown) =>
      act(() => {
        for (const h of handlers) h(messageFrom(parent, data));
      });
    return { view, ask };
  };
  const pause = (ms: number) =>
    act(
      () =>
        new Promise<void>((r) => {
          setTimeout(r, ms);
        })
    );
  const toTheConfirm = async (): Promise<HTMLButtonElement> => {
    await aBrowserWith(SECRET);
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 460 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 720 });
    const { view, ask } = framedPage();
    render(
      <SessionProvider>
        <Approve identity={identity} secret={SECRET} view={view} now={() => Date.now()} embedder={ASKER} />
      </SessionProvider>
    );
    ask({ ...actAsk(), intent: { name: 'read-then-sign', vault: VAULT } });
    await settled();
    /* The wallet was open when the ask came, so the account that pays any fee is picked here first. */
    fireEvent.click(document.querySelector<HTMLElement>('[data-pay-from-open]')!);
    await pause(DWELL_MS + 100);
    fireEvent.click(document.querySelector<HTMLElement>('[data-approve]')!);
    await until(() => expect(document.querySelector('[data-act-confirm-button]')).not.toBeNull());
    return document.querySelector<HTMLButtonElement>('[data-act-confirm-button]')!;
  };

  /* RED WHEN: the Confirm can be pressed the moment it appears in a frame, before anybody could read what it confirms. */
  it('the Confirm is held for the wait, counted from when it appears, and then can be pressed', async () => {
    const confirm = await toTheConfirm();
    expect(confirm.disabled).toBe(true);
    expect(document.querySelector('[data-consent-refused]')?.textContent).toContain('only just appeared');
    await pause(DWELL_MS + 100);
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    await until(() => expect(of(ACT_ENDED_SCHEMA)).toHaveLength(1));
    expect(of(ACT_ENDED_SCHEMA)[0]).toMatchObject({ ended: 'done' });
  });

  /* RED WHEN: a frame shrunk below what can be read still lets the Confirm be pressed. */
  it('a frame shrunk too small to read never lets the Confirm be pressed', async () => {
    const confirm = await toTheConfirm();
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 40 });
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    await pause(DWELL_MS + 100);
    expect(confirm.disabled).toBe(true);
    expect(document.querySelector('[data-consent-refused]')?.textContent).toContain('too small');
    expect(gate.sent).toEqual([]);
  });
});
