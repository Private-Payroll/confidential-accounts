import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type * as ActChannelModule from 'midnight-identity/profile/act-channel';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { standIn } from './vault-operation.test-support.js';

/* An action whose entry lists a read of its company, so a call can be made inside a step. */
vi.mock('midnight-identity/profile/act-channel', async (importOriginal) => {
  const actual = await importOriginal<typeof ActChannelModule>();
  const shape = { fields: { company: 'record' }, calls: [{ method: 'GET', path: '/api/accounts/:company' }] };
  return { ...actual, intentShapeOf: (name: string) => (name === 'name-a-vault' ? shape : actual.intentShapeOf(name)) };
});
import { ACT_CALL_SCHEMA, ACT_ENDED_SCHEMA, PROGRESS_SCHEMA, READY_PING } from 'midnight-identity/profile/channel';

import { appendWebConsole } from '../../../src/server/web-console-log.js';
import { installErrorSink, type SinkWindow } from './error-sink.js';
import { ACT_LOG_EVERY_MS, actInTheWallet } from './wallet-act.js';
import type { Openable, WalletWindow } from './wallet-sign-in.js';

/* The page writes each step it is told of, a line each minute a step runs past one, and how the action ended, to its console.
 * The wallet's side is spoken by the test; the console report is the real one, writing to a file of its own. */

const WALLET = 'https://wallet.example';
const START = 1_755_000_000_000;
const NONCE = 'act-log-1';
/* Put where only the wallet and the service may see it: in the action's fields. */
const SECRET_FIELD = 'hidden-ostrich-word';

class APage implements Openable {
  clock = START;
  private handler: ((e: MessageEvent) => void) | null = null;
  private timers = new Map<number, { run: () => void; at: number }>();
  private next = 1;
  readonly wallet: WalletWindow = {
    postMessage: () => undefined,
    close: () => undefined,
    focus: () => undefined,
    closed: false
  };

  open(): WalletWindow {
    return this.wallet;
  }
  addEventListener(_t: 'message', h: (e: MessageEvent) => void): void {
    this.handler = h;
  }
  removeEventListener(): void {
    this.handler = null;
  }
  setTimeout(run: () => void, ms: number): number {
    const id = this.next++;
    this.timers.set(id, { run, at: this.clock + ms });
    return id;
  }
  clearTimeout(id: number): void {
    this.timers.delete(id);
  }
  now(): number {
    return this.clock;
  }
  pass(ms: number): void {
    this.clock += ms;
    for (const [id, t] of [...this.timers])
      if (t.at <= this.clock) {
        this.timers.delete(id);
        t.run();
      }
  }
  say(data: unknown): void {
    const event = new MessageEvent('message', { origin: WALLET, data });
    Object.defineProperty(event, 'source', { value: this.wallet });
    this.handler?.(event);
  }
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

let logPath = '';
const consoleWas = { warn: console.warn, error: console.error };

beforeEach(() => {
  logPath = join(mkdtempSync(join(tmpdir(), 'act-log-')), 'console-report.log');
  vi.stubEnv('WEB_CONSOLE_LOG', logPath);
  vi.stubEnv('VITE_DEV_ERROR_SINK', '1');
  console.warn = () => undefined;
  console.error = () => undefined;
  /* The report as a development page installs it, on this test's console, posting straight to the service's writer. */
  installErrorSink(
    standIn<SinkWindow>({
      addEventListener: () => undefined,
      fetch: async () => ({ ok: true, status: 204 }),
      console,
      location: { href: 'http://localhost:5173/setup' },
      setTimeout: (fn: () => void) => {
        fn();
        return 0;
      }
    }),
    (body) => appendWebConsole(body.page, body.entries)
  );
});
afterEach(() => {
  console.warn = consoleWas.warn;
  console.error = consoleWas.error;
  vi.unstubAllEnvs();
});

describe('an action in the wallet writes where it got to in the console report', () => {
  it('a step that stalls shows as still running each minute, and the stop says the step and its reason', async () => {
    const page = new APage();
    const run = actInTheWallet(page, WALLET, {
      intent: { name: 'move-between-vaults', vault: 'c'.repeat(64), memo: SECRET_FIELD },
      nonce: NONCE,
      now: () => page.clock
    });
    page.say({ schema: READY_PING });
    page.say({ schema: PROGRESS_SCHEMA, stage: 'proving', step: 1, steps: 3 });
    page.say({ schema: PROGRESS_SCHEMA, stage: 'proving', step: 2, steps: 3 });
    /* Step 2 stalls: the wallet keeps saying it is on step 2 for two and a half minutes. */
    for (let s = 0; s < 5; s += 1) {
      page.pass(30_000);
      page.say({ schema: PROGRESS_SCHEMA, stage: 'proving', step: 2, steps: 3 });
    }
    page.say({
      schema: ACT_ENDED_SCHEMA,
      nonce: NONCE,
      intent: 'move-between-vaults',
      ended: 'stopped',
      step: 2,
      steps: 3,
      unconfirmed: 1,
      why: 'step-failed'
    });
    await settle();
    expect(await run).toMatchObject({ of: 'stopped', step: 2, why: 'step-failed' });

    const report = readFileSync(logPath, 'utf8');
    /* RED WHEN: the page does not write a step the wallet says it has begun. */
    expect(report).toContain('console.warn   action move-between-vaults: step 2 of 3 started');
    /* RED WHEN: the step before is not written as finished. */
    expect(report).toContain('action move-between-vaults: step 1 of 3 finished');
    /* RED WHEN: a step running past a minute is not written as still running, with its minutes, each minute. */
    expect(report).toContain('action move-between-vaults: still running step 2 of 3, 1 minute (');
    expect(report).toContain('action move-between-vaults: still running step 2 of 3, 2 minutes (');
    /* RED WHEN: the heartbeat lines the wallet sends while a step runs are written as the step starting again. */
    expect(report.split('step 2 of 3 started').length - 1).toBe(1);
    /* RED WHEN: the stop is not written with its step, its reason and its counts. */
    expect(report).toContain('action move-between-vaults: stopped at step 2 of 3: step-failed (unconfirmed 1)');
    /* RED WHEN: a line carries the action's fields. */
    expect(report).not.toContain(SECRET_FIELD);
    expect(report).not.toContain('c'.repeat(32));
  });

  it('a stop for a refused check names the refusal by its key and kind, and never its words', async () => {
    const page = new APage();
    const run = actInTheWallet(page, WALLET, {
      intent: { name: 'move-between-vaults', vault: 'c'.repeat(64), memo: SECRET_FIELD },
      nonce: NONCE,
      now: () => page.clock
    });
    page.say({ schema: READY_PING });
    page.say({ schema: PROGRESS_SCHEMA, stage: 'proving', step: 1, steps: 3 });
    page.say({
      schema: ACT_ENDED_SCHEMA,
      nonce: NONCE,
      intent: 'move-between-vaults',
      ended: 'stopped',
      step: 1,
      steps: 3,
      unconfirmed: 0,
      why: 'check-failed',
      refused: 'act.move-between-vaults.why.start-owed',
      code: 'chain-unread',
      says: SECRET_FIELD
    });
    await settle();
    expect(await run).toMatchObject({
      of: 'stopped',
      step: 1,
      why: 'check-failed',
      refused: 'act.move-between-vaults.why.start-owed',
      code: 'chain-unread'
    });
    const report = readFileSync(logPath, 'utf8');
    /* RED WHEN: a stop for a refused check does not say which refusal ended it, and of what kind. */
    expect(report).toContain(
      'action move-between-vaults: stopped at step 1 of 3: check-failed (unconfirmed 0) ' +
        '(refused: act.move-between-vaults.why.start-owed chain-unread)'
    );
    /* RED WHEN: the refusal's words, or anything the wallet put beside its key, reach the report. */
    expect(report).not.toContain(SECRET_FIELD);
  });

  it('calls inside a later step are written under that step, whatever step their message carries', async () => {
    const page = new APage();
    const run = actInTheWallet(page, WALLET, {
      intent: { name: 'name-a-vault', company: 'acc_1' },
      nonce: NONCE,
      now: () => page.clock,
      call: async () => ({ status: 200, body: {} })
    });
    page.say({ schema: READY_PING });
    for (let step = 1; step <= 4; step += 1) page.say({ schema: PROGRESS_SCHEMA, stage: 'proving', step, steps: 5 });
    /* Inside step 4: one call whose message carries step 1 and one that carries step 4. */
    page.say({
      schema: ACT_CALL_SCHEMA,
      nonce: NONCE,
      n: 1,
      step: 1,
      steps: 5,
      method: 'GET',
      path: '/api/accounts/acc_1'
    });
    page.say({
      schema: ACT_CALL_SCHEMA,
      nonce: NONCE,
      n: 2,
      step: 4,
      steps: 5,
      method: 'GET',
      path: '/api/accounts/acc_1'
    });
    await settle();
    page.say({ schema: PROGRESS_SCHEMA, stage: 'proving', step: 5, steps: 5 });
    page.say({
      schema: ACT_ENDED_SCHEMA,
      nonce: NONCE,
      intent: 'name-a-vault',
      ended: 'done',
      step: 5,
      steps: 5,
      unconfirmed: 0
    });
    await settle();
    await run;
    const report = readFileSync(logPath, 'utf8');
    /* RED WHEN: a call is written under the step its message carries rather than the step the wallet is on. */
    expect(report).toContain('action name-a-vault: step 4 of 5: call 1 GET /api/accounts/acc_1 answered 200');
    expect(report).toContain('action name-a-vault: step 4 of 5: call 2 GET /api/accounts/acc_1 answered 200');
    /* RED WHEN: a call inside a later step writes a start or a finish for a step the wallet is not on. */
    for (let step = 1; step <= 5; step += 1) {
      expect(report.split(`step ${step} of 5 started`).length - 1, `step ${step} started`).toBe(1);
    }
    for (let step = 1; step <= 4; step += 1) {
      expect(report.split(`step ${step} of 5 finished`).length - 1, `step ${step} finished`).toBe(1);
    }
    expect(report).not.toContain('step 1 of 5:');
  });

  it('each call the page makes is written with the time it was handed over and how long it took to be answered or to fail', async () => {
    const page = new APage();
    const run = actInTheWallet(page, WALLET, {
      intent: { name: 'name-a-vault', company: 'acc_1' },
      nonce: NONCE,
      now: () => page.clock,
      call: async (_c, where) => {
        page.clock += where.n === 2 ? 75 : 250;
        if (where.n === 2) throw new Error('the service is gone');
        return { status: 200, body: {} };
      }
    });
    const at = new Date(START).toISOString();
    page.say({ schema: READY_PING });
    page.say({ schema: PROGRESS_SCHEMA, stage: 'proving', step: 1, steps: 2 });
    page.say({
      schema: ACT_CALL_SCHEMA,
      nonce: NONCE,
      n: 1,
      step: 1,
      steps: 2,
      method: 'GET',
      path: '/api/accounts/acc_1'
    });
    await settle();
    page.say({
      schema: ACT_CALL_SCHEMA,
      nonce: NONCE,
      n: 2,
      step: 1,
      steps: 2,
      method: 'GET',
      path: '/api/accounts/acc_1'
    });
    await settle();
    await settle();
    page.say({
      schema: ACT_ENDED_SCHEMA,
      nonce: NONCE,
      intent: 'name-a-vault',
      ended: 'done',
      step: 2,
      steps: 2,
      unconfirmed: 0
    });
    await settle();
    await run;
    const report = readFileSync(logPath, 'utf8');
    /* RED WHEN: a call is written with no time it was handed over, or with no time it took to be answered. */
    expect(report).toContain(`step 1 of 2: call 1 GET /api/accounts/acc_1, handed at ${at}`);
    expect(report).toContain('step 1 of 2: call 1 GET /api/accounts/acc_1 answered 200 in 250 ms');
    /* RED WHEN: a call that fails is written with no time it took to fail. */
    expect(report).toContain(
      `step 1 of 2: call 2 GET /api/accounts/acc_1, handed at ${new Date(START + 250).toISOString()}`
    );
    expect(report).toContain('call 2 GET /api/accounts/acc_1 failed in 75 ms: ');
  });

  it('a clock that reads no time still lets each call be made, and the line says the time was not read', async () => {
    const page = new APage();
    const made: number[] = [];
    const run = actInTheWallet(page, WALLET, {
      intent: { name: 'name-a-vault', company: 'acc_1' },
      nonce: NONCE,
      now: () => Number.NaN,
      call: async (_c, where) => {
        made.push(where.n);
        return { status: 200, body: {} };
      }
    });
    page.say({ schema: READY_PING });
    page.say({ schema: PROGRESS_SCHEMA, stage: 'proving', step: 1, steps: 1 });
    page.say({
      schema: ACT_CALL_SCHEMA,
      nonce: NONCE,
      n: 1,
      step: 1,
      steps: 1,
      method: 'GET',
      path: '/api/accounts/acc_1'
    });
    await settle();
    await settle();
    page.say({
      schema: ACT_ENDED_SCHEMA,
      nonce: NONCE,
      intent: 'name-a-vault',
      ended: 'done',
      step: 1,
      steps: 1,
      unconfirmed: 0
    });
    await settle();
    await run;
    /* RED WHEN: a time the clock did not read stops a call the wallet handed over from being made. */
    expect(made).toEqual([1]);
    expect(readFileSync(logPath, 'utf8')).toContain(
      'call 1 GET /api/accounts/acc_1, handed at a time the clock did not read'
    );
  });

  it('the minute line stops once the action has ended', async () => {
    const page = new APage();
    const run = actInTheWallet(page, WALLET, {
      intent: { name: 'move-between-vaults', vault: 'c'.repeat(64) },
      nonce: NONCE,
      now: () => page.clock
    });
    page.say({ schema: READY_PING });
    page.say({ schema: PROGRESS_SCHEMA, stage: 'proving', step: 1, steps: 1 });
    page.say({
      schema: ACT_ENDED_SCHEMA,
      nonce: NONCE,
      intent: 'move-between-vaults',
      ended: 'done',
      step: 1,
      steps: 1,
      unconfirmed: 0
    });
    await run;
    page.pass(3 * ACT_LOG_EVERY_MS);
    const report = readFileSync(logPath, 'utf8');
    expect(report).toContain('action move-between-vaults: done, 1 of 1 steps');
    /* RED WHEN: the minute line keeps being written after the action has ended. */
    expect(report).not.toContain('still running');
  });

  it('an action whose wallet window fails writes the error it ended with', async () => {
    const page = new APage();
    const run = actInTheWallet(page, WALLET, {
      intent: { name: 'move-between-vaults', vault: 'c'.repeat(64) },
      nonce: NONCE,
      now: () => page.clock
    });
    page.say({ schema: READY_PING });
    page.say({ schema: 'not-an-answer' });
    page.say({ nonce: NONCE, kind: 'nonsense' });
    await expect(run).rejects.toThrow();
    const report = readFileSync(logPath, 'utf8');
    /* RED WHEN: an action that ends by throwing writes nothing of why. */
    expect(report).toMatch(/action move-between-vaults: ended with an error: \S+/);
  });

  it('writes nothing outside a development build with the console report on', async () => {
    vi.stubEnv('VITE_DEV_ERROR_SINK', '');
    const page = new APage();
    const run = actInTheWallet(page, WALLET, {
      intent: { name: 'move-between-vaults', vault: 'c'.repeat(64) },
      nonce: NONCE,
      now: () => page.clock
    });
    page.say({ schema: READY_PING });
    page.say({ schema: PROGRESS_SCHEMA, stage: 'proving', step: 1, steps: 1 });
    page.say({
      schema: ACT_ENDED_SCHEMA,
      nonce: NONCE,
      intent: 'move-between-vaults',
      ended: 'done',
      step: 1,
      steps: 1,
      unconfirmed: 0
    });
    await run;
    /* RED WHEN: the page writes an action's lines to the console when the console report is not on. */
    expect(() => readFileSync(logPath, 'utf8')).toThrow();
  });
});
