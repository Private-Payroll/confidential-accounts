// @vitest-environment jsdom
import { identityFromSecret, newSecret } from 'midnight-identity/keys/derivation';
import { type CompanyLabel, drawCompanyLabel } from 'midnight-identity/profile/company-label';
import type { ActIntent } from 'midnight-identity/profile/request';
import { unwrapKey } from 'vaults-core/core/crypto.js';
import { openStateRecord } from 'vaults-core/core/founding-state.js';
import { DEPLOYED_CIRCUITS, PLUGIN_CIRCUITS } from 'vaults-core/midnight/deferral.js';
import { payKeyCommitmentOf } from 'vaults-core/midnight/pay-key-commitment.js';
import { accountAddressFrom } from 'vaults-core/testing/branded-ids.js';
import { type Keyring, metadataOf, type PinFrom, type SavedCreation } from 'vaults-web-shared/keyring-blob.js';
import { type AnsweredCall, creationRecordSource, invitationSource } from 'vaults-web-shared/service-asks.js';
import { describe, expect, it } from 'vitest';

import type { FoundingSealStanding } from '../chain/account-builder.js';
import { accountBuilding } from '../chain/account-builder-client.js';
import { foundingSeatOf } from '../keyring/founding-seat.js';
import { aBuilderAnswering, keptFor as keptAs } from './a-company-kept-to-be-finished.test-support.js';
import type { ActionStep, StepContext, WalletRecord } from './definition.js';
import { StepRefused } from './definition.js';
import { finishCompanyAction, stepLanded } from './finish-company.js';
import type { FinishCompanyReach } from './finish-company-run.js';
import { pinnedIn } from './seats-the-words-make.test-support.js';

/*
 * What finishing a company shows, checks and refuses before anything is sent, with the chain and the account builder stood in
 * for. What it sends is held in `a-company-is-created-from-its-founders-wallet.test.ts`.
 */
const secret = newSecret();
const identity = identityFromSecret(secret);
const ACCOUNT = 'c0'.repeat(32);
const DEPLOY = 'REVQTE9Z';
const INSERT = 'SU5TRVJU';
const THIRD = 'VEhJUkQ=';

/** A company this wallet founded for `label`, as its saved keys keep it once its account was sent. */
const keptFor = (label: CompanyLabel, over: Partial<SavedCreation> = {}, seatOf = label) =>
  keptAs(
    identity,
    label,
    {
      recorded: true,
      deploy: { account: accountAddressFrom(ACCOUNT), tx: DEPLOY, builtAt: Date.now() },
      signed: [INSERT, THIRD].map((tx) => ({
        tx,
        signature: { tag: 'schnorr', value: '5a'.repeat(64) },
        builtAt: Date.now()
      })),
      ...over
    },
    seatOf
  );

/* By default the account is committed to the company's own first pay key, and the founding seat has sealed nothing. */
const standingOf = (over: Partial<FoundingSealStanding> = {}): FoundingSealStanding => ({
  committed: 'c1'.repeat(32),
  isThisKey: true,
  published: false,
  wrapped: false,
  sealed: false,
  ...over
});

const intentFor = (label: string): ActIntent => ({ name: 'finish-company', fields: { company: label } }) as ActIntent;

/** What the steps were handed and did: their calls, what they kept, and what they asked the builder and the chain. */
const world = (opts: {
  keys: Keyring;
  standings?: FoundingSealStanding[];
  finished?: boolean[];
  /** The later step the account owes at each read, by its index in the steps; overrides `finished`. */
  owed?: (number | null)[];
  held?: boolean | boolean[];
  record?: Partial<WalletRecord>;
  /** The pin the saved keys hold for the company's label: by default its account, as the company this wallet created; null for none. */
  pin?: { readonly account: string; readonly from: PinFrom } | null;
  /** Our service fails to record the creation. */
  recordFails?: boolean;
  /** Answers the builder gives for what it builds, in place of this file's own. */
  builds?: (ask: Record<string, unknown>) => Promise<unknown> | undefined;
}) => {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const events: string[] = [];
  const shown: unknown[] = [];
  let h = 0;
  const asks: Record<string, unknown>[] = [];
  const pin = opts.pin === undefined ? { account: ACCOUNT, from: 'created' as const } : opts.pin;
  const labelKept = Object.values(opts.keys.creations ?? {})[0]?.label;
  let keys =
    pin === null || labelKept === undefined ? opts.keys : pinnedIn(opts.keys, labelKept, pin.account, pin.from);
  let s = 0;
  let f = 0;
  const standings = opts.standings ?? [standingOf()];
  const finished = opts.finished ?? [true];
  const answerTo = async (ask: Record<string, unknown>): Promise<unknown> => {
    asks.push(ask);
    if (ask['ask'] === 'founding-seal-standing')
      return {
        id: 0,
        ok: true,
        ask: 'founding-seal-standing',
        standing: standings[Math.min(s++, standings.length - 1)]
      };
    const theirs = opts.builds?.(ask);
    if (theirs !== undefined) return theirs;
    throw new Error(`this test builds no ${String(ask['ask'])}`);
  };
  const reach: FinishCompanyReach = {
    build: accountBuilding(() => aBuilderAnswering(answerTo)),
    chain: {
      presence: async () => {
        const held = Array.isArray(opts.held) ? opts.held[Math.min(h++, opts.held.length - 1)]! : (opts.held ?? true);
        return { held, blockTime: Date.now() };
      },
      account: async () => ({
        state: new Uint8Array([1, 2]),
        parameters: new Uint8Array([3]),
        owed:
          opts.owed !== undefined
            ? opts.owed[Math.min(f++, opts.owed.length - 1)]!
            : finished[Math.min(f++, finished.length - 1)]!
              ? null
              : 1
      })
    },
    ledger: async () => {
      throw new Error('this test reads no ledger');
    },
    construction: async () => {
      throw new Error('nothing is built here');
    },
    built: () => ({ of: 'missing', why: 'not in this test' }),
    verifiers: () => null,
    network: 'undeployed',
    labelIn: async () => () => null,
    pause: async () => undefined,
    now: () => Date.now(),
    timeToLive: async () => Date.now() + 30 * 60_000
  };
  const record: WalletRecord = { drewTheLabel: () => false, ...opts.record };
  const call: AnsweredCall = async (method, path, body) => {
    events.push(`call ${method} ${path}`);
    calls.push({ method, path, body: body === undefined ? undefined : JSON.parse(body) });
    return { status: opts.recordFails === true ? 500 : 201, body: {} };
  };
  const ctx = (step: number): StepContext => ({
    intent: intentFor(labelKept ?? 'co_x'),
    asker: { origin: 'https://app.example', name: 'Payroll', rdns: 'example.payroll' },
    person: null,
    held: { identity, secret, wallet: record },
    at: { step, steps: 3 },
    signal: new AbortController().signal,
    invitations: invitationSource(call),
    creation: creationRecordSource(call),
    tell: () => undefined,
    show: (words) => {
      shown.push(words);
    },
    viewFor: () => {
      throw new Error('finishing a company opens no view of it');
    },
    sendStraight: (send) => send({ ready: async () => undefined, handedOver: () => undefined }),
    movesWhoHolds: () => {
      throw new Error('finishing a company moves nobody who holds it');
    },
    confirm: async () => {
      throw new Error('finishing a company waits on no Confirm in the window');
    },
    releaseReadKeys: () => {
      throw new Error('finishing a company hands a page no read keys');
    },
    /* What the wallet sends itself, and finds on the chain, is counted by the run for the window's end; these steps end in the test. */
    sentByTheWallet: () => undefined,
    keyring: {
      open: () => ({
        read: () => structuredClone(keys),
        metadata: () => metadataOf(keys),
        seal: () => {
          throw new Error('not here');
        },
        letGo: () => undefined
      }),
      keep: async (change) => {
        keys = change(structuredClone(keys));
        events.push('keep');
      }
    }
  });
  return { reach, ctx, calls, asks, keysNow: () => keys, record, events, shown };
};

const runAll = async (steps: readonly ActionStep[], ctx: (step: number) => StepContext, from = 0): Promise<void> => {
  for (let i = from; i < steps.length; i += 1) await steps[i]!.run(ctx(i + 1));
};

describe('FINISHING A COMPANY IN THE WALLET', () => {
  it('sends nothing for a founding seat that sealed and has since left, and lets the creation go', async () => {
    const label = drawCompanyLabel();
    const { keys, creation } = await keptFor(label);
    const w = world({ keys, standings: [standingOf({ sealed: true })] });
    await runAll(finishCompanyAction(w.reach).steps(intentFor(label)), w.ctx, 2);
    /* RED WHEN: a seat that left, whose key and wrap the chain dropped with it, is sealed again or kept waiting. */
    expect(w.asks.filter((a) => a['ask'] === 'seal-to-seat')).toEqual([]);
    expect(w.calls).toEqual([]);
    expect(w.keysNow().creations?.[creation.accountId]).toBeUndefined();
  });

  it('a creation our service never recorded is handed to it again before it is let go, and kept while it fails', async () => {
    const label = drawCompanyLabel();
    const { keys, creation } = await keptFor(label, { recorded: false });
    for (const recordFails of [true, false]) {
      const w = world({ keys, standings: [standingOf({ sealed: true })], recordFails });
      await runAll(finishCompanyAction(w.reach).steps(intentFor(label)), w.ctx, 2);
      expect(w.calls.map((c) => c.path)).toEqual([`/api/accounts/${creation.accountId}/creation`]);
      /* RED WHEN: a company finished on the chain is dropped here while our service knows nothing of it, or is kept once it does. */
      expect(w.keysNow().creations?.[creation.accountId] !== undefined).toBe(recordFails);
    }
  });

  /* RED WHEN: a creation set aside (Start again) cannot be finished once its deploy turned up, or is finished still marked aside. */
  it('finishes a creation set aside, taking it up again in the saved keys first', async () => {
    const label = drawCompanyLabel();
    const { keys, creation } = await keptFor(label);
    const aside = {
      ...keys,
      creations: { [creation.accountId]: { ...keys.creations![creation.accountId]!, setAside: true as const } }
    };
    const w = world({ keys: aside });
    const steps = finishCompanyAction(w.reach).steps(intentFor(label));
    await steps[0]!.run(w.ctx(1));
    expect(w.events[0]).toBe('keep');
    expect(w.keysNow().creations?.[creation.accountId]?.setAside).toBeUndefined();
  });

  /* RED WHEN: a company this wallet did not start, or whose account it did not pin as one it created, is finished from a page's ask. */
  it('a step of the creation landed only once the account is past it', () => {
    /* RED WHEN: an indexer a block behind makes a step pass for sent, and the creation waits for what nobody sent. */
    expect([null, { owed: 1 }, { owed: 2 }, { owed: 3 }, { owed: null }].map((seen) => stepLanded(seen, 2))).toEqual([
      false,
      false,
      false,
      true,
      true
    ]);
  });

  it("names the founding seat's registry entry owed once the account is seen finished and pinned to it, and never otherwise", async () => {
    const label = drawCompanyLabel();
    const named = async (over: {
      pin?: { readonly account: string; readonly from: PinFrom };
      finished?: boolean[];
      mark?: boolean;
    }) => {
      const { keys, creation } = await keptFor(label);
      const seat = keys.accounts[creation.accountId]!;
      const leaf = (await foundingSeatOf(identity, label)).leaf;
      const k =
        over.mark === true
          ? {
              ...keys,
              accounts: {
                ...keys.accounts,
                [creation.accountId]: { ...seat, registry: { leaf, written: true as const } }
              }
            }
          : keys;
      const w = world({
        keys: k,
        finished: over.finished ?? [true],
        ...(over.pin === undefined ? {} : { pin: over.pin })
      });
      const owed: unknown[] = [];
      const steps = finishCompanyAction(w.reach).steps(intentFor(label));
      await steps[1]!
        .run({
          ...w.ctx(2),
          registryEntryOwed: (write) => {
            owed.push(write);
          }
        })
        .catch(() => undefined);
      return owed.length;
    };
    /* RED WHEN: a finished company pinned to this account owes no entry, or owes it twice. */
    expect(await named({})).toBe(1);
    /* RED WHEN: an entry is owed for an account other than the one this label is pinned to. */
    expect(await named({ pin: { account: 'f0'.repeat(32), from: 'created' } })).toBe(0);
    /* RED WHEN: an entry already found written is owed again. */
    expect(await named({ mark: true })).toBe(0);
  });

  it('refuses, before anything is built, a label this wallet did not draw or pin as a company it created', async () => {
    const label = drawCompanyLabel();
    const { keys } = await keptFor(label);
    for (const over of [
      { pin: null, record: { drewTheLabel: () => false } },
      { pin: { account: ACCOUNT, from: 'invited' as const } }
    ]) {
      const w = world({ keys, ...over });
      const action = finishCompanyAction(w.reach);
      expect(await action.check(intentFor(label), w.ctx(1).held)).toEqual({
        key: 'act.finish-company.why.not-drawn-here'
      });
      await expect(action.steps(intentFor(label))[0]!.run(w.ctx(1))).rejects.toBeInstanceOf(StepRefused);
      expect(w.calls).toEqual([]);
      expect(w.asks).toEqual([]);
    }
  });

  /* RED WHEN: a founding the saved keys keep for another seat than this wallet's words make is finished, which would commit the account to a pay-record key somebody else chose. */
  it("refuses a kept founding whose seat is not the one this wallet's words make", async () => {
    const label = drawCompanyLabel();
    const { keys } = await keptFor(label, {}, drawCompanyLabel());
    const w = world({ keys });
    await expect(finishCompanyAction(w.reach).steps(intentFor(label))[0]!.run(w.ctx(1))).rejects.toMatchObject({
      words: { key: 'act.finish-company.why.not-your-seat' }
    });
    expect(w.calls).toEqual([]);
  });

  /* RED WHEN: a pin this wallet holds for the company disagrees with the account its saved keys keep, and an account is built over it. */
  it('refuses when this wallet pinned the company to an account its saved keys do not keep', async () => {
    const label = drawCompanyLabel();
    const { keys } = await keptFor(label, { deploy: null, signed: null, recorded: false });
    const w = world({ keys });
    await expect(finishCompanyAction(w.reach).steps(intentFor(label))[0]!.run(w.ctx(1))).rejects.toMatchObject({
      words: { key: 'act.finish-company.why.pinned-without-deploy' }
    });
    expect(w.calls).toEqual([]);
  });

  /* RED WHEN: the deploy asked for carries a commitment other than that of the company's own first pay key. */
  it("asks for the account's deploy with the commitment of the company's own first pay key", async () => {
    const label = drawCompanyLabel();
    const { keys, creation } = await keptFor(label, { deploy: null, signed: null, recorded: false });
    const w = world({
      keys,
      pin: null,
      record: { drewTheLabel: (l) => l === label },
      builds: (ask) => (ask['ask'] === 'account-deploy' ? Promise.reject(new Error('built no further')) : undefined)
    });
    Object.assign(w.reach, {
      built: () => ({ of: 'built', keys: { first: new Map(), later: new Map() } }),
      verifiers: () =>
        new Map([...DEPLOYED_CIRCUITS, ...PLUGIN_CIRCUITS].map((c) => [c, new Uint8Array([1])] as [string, Uint8Array]))
    });
    await expect(finishCompanyAction(w.reach).steps(intentFor(label))[0]!.run(w.ctx(1))).rejects.toThrow();
    const seat = await foundingSeatOf(identity, label);
    const founding = creation.request.founding;
    const companyKey = unwrapKey(founding.account.wrappedKeys[0]!, seat.wrappingSecret);
    const { blinding } = openStateRecord(founding.state, companyKey);
    const deploys = w.asks.filter((a) => a['ask'] === 'account-deploy');
    expect(deploys.map((a) => a['payKeyCommitment'])).toEqual([payKeyCommitmentOf(blinding.payRecordKey!)]);
  });

  /* RED WHEN: a company the saved keys keep nothing of is finished on the page's word. */
  it('refuses a company the saved keys keep no creation of', async () => {
    const label = drawCompanyLabel();
    const w = world({ keys: { accounts: {} } });
    await expect(finishCompanyAction(w.reach).steps(intentFor(label))[0]!.run(w.ctx(1))).rejects.toMatchObject({
      words: { key: 'act.finish-company.why.no-creation' }
    });
  });

  /* RED WHEN: an account committed to another pay-record key than the one the company was founded with is sealed for. */
  it('refuses to seal for an account committed to another pay-record key', async () => {
    const label = drawCompanyLabel();
    const { keys } = await keptFor(label);
    const w = world({ keys, standings: [standingOf({ committed: 'ee'.repeat(32), isThisKey: false })] });
    const steps = finishCompanyAction(w.reach).steps(intentFor(label));
    await steps[0]!.run(w.ctx(1));
    await steps[1]!.run(w.ctx(2));
    await expect(steps[2]!.run(w.ctx(3))).rejects.toMatchObject({
      words: { key: 'act.finish-company.why.other-pay-record-key' }
    });
    expect(w.asks.filter((a) => a['ask'] === 'seal-to-seat')).toEqual([]);
  });

  /* RED WHEN: the window shows a line as the wallet's own read that only the page says, or lists no checks. */
  it("marks the label as the page's words before the passkey, what the action does as its own, and lists what it checks after it", async () => {
    const w = world({ keys: { accounts: {} } });
    const action = finishCompanyAction(w.reach);
    const shown = await action.shown(intentFor('co_x'));
    expect(shown.find((l) => l.key === 'act.finish-company.shown.company')?.from).toBe('page');
    /* RED WHEN: the check of the label is shown inside the line marked as only the page's words. */
    expect(shown.find((l) => l.key === 'act.finish-company.shown.company-check')?.from).toBe('action');
    /* RED WHEN: a line is marked as something this wallet read, when nothing is read before the passkey. */
    expect(shown.filter((l) => l.from === 'wallet')).toEqual([]);
    expect(shown.filter((l) => l.from === 'action').length).toBe(5);
    expect(action.checks.length).toBe(5);
  });
});
