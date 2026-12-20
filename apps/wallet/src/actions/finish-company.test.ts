// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import * as runtime from '@midnight-ntwrk/compact-runtime';
import { CompiledContract } from '@midnightntwrk/compact-js';
import * as L from '@midnightntwrk/ledger-v9';
import { identityFromSecret, newSecret } from 'midnight-identity/keys/derivation';
import { NETWORK } from 'midnight-identity/network';
import { toBase64Url } from 'midnight-identity/passkey/bytes';
import type { RelayLabel } from 'midnight-identity/profile/channel';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import { type CompanyLabel, drawCompanyLabel } from 'midnight-identity/profile/company-label';
import type { ActIntent } from 'midnight-identity/profile/request';
import { firstPayKeyFor, seatKeysFor } from 'midnight-identity/profile/seat-keys';
import { beforeAll, describe, expect, it } from 'vitest';

import * as accountModule from '../../../../contracts/managed/contract/index.js';
import { witnesses } from '../../../../contracts/src/witnesses.js';
import { provingKeysHere } from '../../../../contracts/test/keys-on-disk.js';
import type { ContractCalls } from '../../../../packages/web-shared/src/contract-call-built.js';
import {
  type Keyring,
  metadataOf,
  type PinFrom,
  type SavedCreation,
  withCreation,
  withNewSeat
} from '../../../../packages/web-shared/src/keyring-blob.js';
import { type AnsweredCall, invitationSource } from '../../../../packages/web-shared/src/records-source.js';
import type * as VaultBuilder from '../../../../packages/web-shared/src/vault-builder.js';
import type { Provable } from '../../../../packages/web-shared/src/vault-proof-workers.js';
import { foundTheCompanyHere } from '../../../../src/core/company-founding.js';
import { fromHex, toHex, unwrapKey } from '../../../../src/core/crypto.js';
import { MADE_ON_THE_DEVICE } from '../../../../src/core/founding-request.js';
import { openStateRecord } from '../../../../src/core/founding-state.js';
import { accountStartOf, assetBlindingOf } from '../../../../src/midnight/commitments.js';
import {
  DEPLOYED_CIRCUITS,
  FIRST_STEP_CIRCUITS,
  LATER_STEP_CIRCUITS,
  PLUGIN_CIRCUITS
} from '../../../../src/midnight/deferral.js';
import { contextOf, sealingKeyPairOf } from '../../../../src/midnight/on-chain-seal.js';
import { openSealed } from '../../../../src/midnight/on-chain-seal-opened.js';
import { payKeyCommitmentOf } from '../../../../src/midnight/pay-key-commitment.js';
import { bodyField, bodyList, bodyString } from '../../../../src/testing/answer-body.js';
import { accountAddressFrom } from '../../../../src/testing/branded-ids.js';
import { liveConstruction } from '../chain/account-as-constructed.js';
import type { FoundingSealStanding } from '../chain/account-builder.js';
import { accountBuilderDeps, startAccountBuilder } from '../chain/account-builder.js';
import { accountBuilding, type BuilderWorkerLike } from '../chain/account-builder-client.js';
import { labelReader } from '../chain/company-label-on-chain.js';
import { foundingSeatOf } from '../keyring/founding-seat.js';
import type { ActionStep, StepContext, WalletRecord } from './definition.js';
import { StepRefused } from './definition.js';
import { finishCompanyAction, type FinishCompanyReach } from './finish-company.js';
import { pinnedIn } from './seats-the-words-make.test-support.js';

/*
 * Finishing a company as one wallet action, with the chain and the account builder stood in for: what each step reads, proves
 * with, hands the page and refuses, each taken up from what the saved keys and the chain already show.
 */
const secret = newSecret();
const identity = identityFromSecret(secret);
const ACCOUNT = 'c0'.repeat(32);
const DEPLOY = 'REVQTE9Z';
const INSERT = 'SU5TRVJU';
const AGAIN = 'QUdBSU4=';
const AGAIN_INSERT = 'QUdBSU5JTg==';
const THIRD = 'VEhJUkQ=';
const AGAIN_THIRD = 'QUdBSU5USA==';
const MINUTE = 60_000;

/** A company this wallet founded for `label`, as its saved keys keep it once its account was sent. */
const keptFor = async (
  label: CompanyLabel,
  over: Partial<SavedCreation> = {},
  seatOf = label
): Promise<{ keys: Keyring; creation: SavedCreation }> => {
  const seat = await foundingSeatOf(identity, seatOf);
  const founded = foundTheCompanyHere({
    name: 'Acme Ltd',
    signer: { name: 'Priya' },
    userId: 'usr_a',
    label,
    seat: { signingPublicKey: seat.signingPublicKey, wrappingPublicKey: seat.wrappingPublicKey, leaf: seat.leaf },
    signingSecret: seat.signingSecret,
    firstPayKey: toHex(firstPayKeyFor(identity, label)),
    assetBlindingOf,
    startOf: accountStartOf
  });
  const walletKey = {
    tag: 'schnorr' as const,
    value: String(committeeKeyFor(identity, label).value).toLowerCase()
  };
  const creation: SavedCreation = {
    accountId: founded.account.id,
    person: 'usr_a',
    label,
    foundingKey: walletKey,
    request: MADE_ON_THE_DEVICE.parse({
      name: 'Acme Ltd',
      signers: [{ name: 'Priya', role: 'admin' }],
      threshold: 1,
      companyLabel: label,
      foundingKey: walletKey,
      founding: founded
    }),
    made: true,
    recorded: true,
    deploy: { account: accountAddressFrom(ACCOUNT), tx: DEPLOY, insert: [], builtAt: Date.now() },
    signed: [INSERT, THIRD].map((tx) => ({
      tx,
      signature: { tag: 'schnorr', value: '5a'.repeat(64) },
      builtAt: Date.now()
    })),
    ...over
  };
  const keys = withCreation(
    withNewSeat({ accounts: {} }, creation.accountId, {
      signerId: founded.seat.signerId,
      signingSecret: seat.signingSecret,
      wrappingSecret: seat.wrappingSecret,
      blinding: seat.blinding,
      scope: seat.scope
    }),
    creation
  );
  return { keys, creation };
};

/* By default the account is committed to the company's own first pay key, and the founding seat has sealed nothing. */
const standingOf = (over: Partial<FoundingSealStanding> = {}): FoundingSealStanding => ({
  committed: 'c1'.repeat(32),
  isThisKey: true,
  published: false,
  wrapped: false,
  sealed: false,
  ...over
});
const SEALED = standingOf({ published: true, wrapped: true, sealed: true });

/** The wallet's account builder stood in for as its worker: it says it listens, then answers each ask under the ask's own id. */
const aBuilderAnswering = (answer: (ask: Record<string, unknown>) => Promise<unknown>): BuilderWorkerLike => {
  const hears: ((event: { data: unknown }) => void)[] = [];
  const say = (data: unknown) => {
    for (const listener of hears) listener({ data });
  };
  return {
    postMessage: (message) => {
      if (typeof message !== 'object' || message === null) throw new Error('the builder was sent no ask');
      const { id, ...ask } = Object.fromEntries(Object.entries(message));
      answer(ask).then(
        (reply) =>
          say(
            typeof reply === 'object' && reply !== null
              ? { ...reply, id }
              : { id, ok: false, error: `this test builds nothing for ${String(ask['ask'])}` }
          ),
        (e: unknown) => say({ id, ok: false, error: e instanceof Error ? e.message : String(e) })
      );
    },
    addEventListener: (type: string, listener: (event: { data: unknown; message?: string }) => void) => {
      if (type !== 'message') return;
      hears.push(listener);
      queueMicrotask(() => listener({ data: { kind: 'account-builder-ready' } }));
    }
  };
};

const intentFor = (label: string): ActIntent => ({ name: 'finish-company', fields: { company: label } }) as ActIntent;

/** What the steps were handed and did: their relays, what they kept, and what they asked the builder and the chain. */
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
  /** How far the chain's clock is ahead of this device's. */
  skew?: number;
  /** Each transaction's time to live; one not named lives the full thirty minutes from now. */
  ttl?: Record<string, number>;
  relayRefuses?: boolean;
  keepRefuses?: boolean;
  /** Answers the builder gives for what it builds, in place of this file's own. */
  builds?: (ask: Record<string, unknown>) => Promise<unknown> | undefined;
}) => {
  const relays: { tx: string; label: RelayLabel | undefined }[] = [];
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
    if (ask['ask'] === 'seal-to-seat') return { id: 0, ok: true, ask: 'seal-to-seat', tx: 'VFgtseal' };
    const theirs = opts.builds?.(ask);
    if (theirs !== undefined) return theirs;
    if (ask['ask'] === 'creation-again')
      return {
        id: 0,
        ok: true,
        ask: 'creation-again',
        account: ACCOUNT,
        deploy: AGAIN,
        inserts: [AGAIN_INSERT, AGAIN_THIRD]
      };
    throw new Error(`this test builds no ${String(ask['ask'])}`);
  };
  const reach: FinishCompanyReach = {
    build: accountBuilding(() => aBuilderAnswering(answerTo)),
    chain: {
      presence: async () => {
        const held = Array.isArray(opts.held) ? opts.held[Math.min(h++, opts.held.length - 1)]! : (opts.held ?? true);
        return { held, blockTime: Date.now() + (opts.skew ?? 0) };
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
    timeToLive: async (tx) => opts.ttl?.[tx] ?? Date.now() + (opts.skew ?? 0) + 30 * 60_000
  };
  const record: WalletRecord = { drewTheLabel: () => false, ...opts.record };
  const call: AnsweredCall = async (method, path, body) => {
    events.push(`call ${method} ${path}`);
    calls.push({ method, path, body: body === undefined ? undefined : JSON.parse(body) });
    return { status: 201, body: {} };
  };
  const ctx = (step: number): StepContext => ({
    intent: intentFor(labelKept ?? 'co_x'),
    asker: { origin: 'https://app.example', name: 'Payroll', rdns: 'example.payroll' },
    person: null,
    held: { identity, secret, wallet: record },
    at: { step, steps: 3 },
    signal: new AbortController().signal,
    relay: async (tx, label) => {
      events.push(`relay ${label?.what ?? ''} ${tx}`);
      if (opts.relayRefuses === true) throw new Error('relay-refused');
      relays.push({ tx, label });
    },
    invitations: invitationSource(call),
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
    seenOnTheChain: () => undefined,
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
        if (opts.keepRefuses === true) throw new Error('keep-refused');
        keys = change(structuredClone(keys));
        events.push('keep');
      }
    }
  });
  return { reach, ctx, relays, calls, asks, keysNow: () => keys, record, events, shown };
};

const runAll = async (steps: readonly ActionStep[], ctx: (step: number) => StepContext, from = 0): Promise<void> => {
  for (let i = from; i < steps.length; i += 1) await steps[i]!.run(ctx(i + 1));
};

describe('FINISHING A COMPANY IN THE WALLET', () => {
  /* RED WHEN: a step proves with anything but the founding seat this wallet makes from its words, or reads the chain from anywhere but its own reads, or hands the page anything but built transactions in order. */
  it("carries a company sent and not finished to its end: the later step, then the founding seat's seal in one call", async () => {
    const label = drawCompanyLabel();
    const { keys, creation } = await keptFor(label);
    const w = world({ keys, finished: [false, true], standings: [standingOf(), SEALED] });
    const steps = finishCompanyAction(w.reach).steps(intentFor(label));
    expect(steps).toHaveLength(3);
    await runAll(steps, w.ctx);
    /* RED WHEN: a transaction is handed over for anything but what it is, or out of order. */
    expect(w.relays.map((r) => [r.label?.what, r.tx])).toEqual([
      ['creation-finish', INSERT],
      ['pay-key-seal', 'VFgtseal']
    ]);
    expect(w.calls).toEqual([]);
    const words = seatKeysFor(identity, label, 0);
    const seat = await foundingSeatOf(identity, label);
    const [built] = w.asks.filter((a) => a['ask'] === 'seal-to-seat');
    /* RED WHEN: the seal is made with a seat's secret from anywhere but this wallet's words, or from another read of the chain. */
    expect(bodyField(built!['material'], 'signingSecret')).toBe(toHex(words.signingSecret));
    expect(built!['chain']).toEqual({
      accountState: Buffer.from([1, 2]).toString('base64'),
      parameters: Buffer.from([3]).toString('base64')
    });
    /* RED WHEN: the seat publishes another key than its own, seals another key or to another seat, or names an epoch. */
    const own = sealingKeyPairOf(words.sealingSeed);
    expect(built!['sealingKey']).toBe(toHex(own.publicKey));
    const wrap = bodyField(built, 'wrap');
    expect([bodyString(wrap, 'recipient'), bodyField(wrap, 'epoch'), bodyString(wrap, 'payKey')]).toEqual([
      seat.leaf,
      undefined,
      toHex(firstPayKeyFor(identity, label))
    ]);
    const opened = openSealed({
      sealed: fromHex(bodyString(wrap, 'sealed')),
      secretKey: own.secretKey,
      context: contextOf(fromHex(ACCOUNT), fromHex(seat.leaf)),
      plaintextBytes: 32
    });
    expect(toHex(opened)).toBe(toHex(firstPayKeyFor(identity, label)));
    /* RED WHEN: any part of the seat's secrets is in what the page is handed. */
    const handed = JSON.stringify([w.relays, w.calls]);
    for (const part of [words.signingSecret, words.wrappingSecret, words.salt, words.sealingSeed]) {
      expect(handed).not.toContain(toHex(part));
      expect(handed).not.toContain(toBase64Url(part));
    }
    /* RED WHEN: what was kept of the creation is left in the saved keys once the company is finished, or the seat is dropped with it. */
    expect(w.keysNow().creations?.[creation.accountId]).toBeUndefined();
    expect(w.keysNow().accounts[creation.accountId]).toBeDefined();
  });

  it('taken up again, sends only what the chain does not show: the wrap alone once the key is published, nothing once both are', async () => {
    const label = drawCompanyLabel();
    const { keys } = await keptFor(label);
    const half = world({ keys, standings: [standingOf({ published: true }), SEALED] });
    await runAll(finishCompanyAction(half.reach).steps(intentFor(label)), half.ctx, 2);
    const [built] = half.asks.filter((a) => a['ask'] === 'seal-to-seat');
    /* RED WHEN: a seat publishes its sealing key a second time, which the account refuses, so the seal never lands. */
    expect(built!['sealingKey']).toBeUndefined();
    expect(built!['wrap']).toBeDefined();
    const done = world({ keys, standings: [SEALED] });
    await runAll(finishCompanyAction(done.reach).steps(intentFor(label)), done.ctx, 2);
    /* RED WHEN: a seal already on the chain is built or sent again. */
    expect(done.asks.filter((a) => a['ask'] === 'seal-to-seat')).toEqual([]);
    expect(done.relays).toEqual([]);
  });

  it('sends nothing for a founding seat that sealed and has since left, and lets the creation go', async () => {
    const label = drawCompanyLabel();
    const { keys, creation } = await keptFor(label);
    const w = world({ keys, standings: [standingOf({ sealed: true })] });
    await runAll(finishCompanyAction(w.reach).steps(intentFor(label)), w.ctx, 2);
    /* RED WHEN: a seat that left, whose key and wrap the chain dropped with it, is sealed again or kept waiting. */
    expect(w.asks.filter((a) => a['ask'] === 'seal-to-seat')).toEqual([]);
    expect(w.relays).toEqual([]);
    expect(w.keysNow().creations?.[creation.accountId]).toBeUndefined();
  });

  it('after the seal is handed over, waits until the chain shows the key and the wrap before it lets the creation go', async () => {
    const label = drawCompanyLabel();
    const { keys, creation } = await keptFor(label);
    const w = world({ keys, standings: [standingOf(), standingOf(), standingOf({ published: true }), SEALED] });
    await runAll(finishCompanyAction(w.reach).steps(intentFor(label)), w.ctx, 2);
    /* RED WHEN: the creation is dropped from the saved keys before the chain shows the founding seal whole. */
    expect(w.asks.filter((a) => a['ask'] === 'founding-seal-standing')).toHaveLength(4);
    expect(w.relays.map((r) => r.label?.what)).toEqual(['pay-key-seal']);
    expect(w.keysNow().creations?.[creation.accountId]).toBeUndefined();
  });

  /* RED WHEN: a creation set aside (Start again) cannot be finished once its deploy turned up, or is finished still marked aside. */
  it('finishes a creation set aside, taking it up again in the saved keys first', async () => {
    const label = drawCompanyLabel();
    const { keys, creation } = await keptFor(label);
    const aside = {
      ...keys,
      creations: { [creation.accountId]: { ...keys.creations![creation.accountId]!, setAside: true as const } }
    };
    const w = world({
      keys: aside,
      standings: [standingOf(), SEALED]
    });
    const steps = finishCompanyAction(w.reach).steps(intentFor(label));
    await steps[0]!.run(w.ctx(1));
    expect(w.events[0]).toBe('keep');
    expect(w.keysNow().creations?.[creation.accountId]?.setAside).toBeUndefined();
    await runAll(steps, w.ctx, 1);
    expect(w.relays.map((r) => r.label?.what)).toEqual(['pay-key-seal']);
  });

  /* RED WHEN: a company this wallet did not start, or whose account it did not pin as one it created, is finished from a page's ask. */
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
      expect(w.relays).toEqual([]);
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
    expect(w.relays).toEqual([]);
  });

  /* RED WHEN: a pin this wallet holds for the company disagrees with the account its saved keys keep, and an account is built over it. */
  it('refuses when this wallet pinned the company to an account its saved keys do not keep', async () => {
    const label = drawCompanyLabel();
    const { keys } = await keptFor(label, { deploy: null, signed: null, recorded: false });
    const w = world({ keys });
    await expect(finishCompanyAction(w.reach).steps(intentFor(label))[0]!.run(w.ctx(1))).rejects.toMatchObject({
      words: { key: 'act.finish-company.why.pinned-without-deploy' }
    });
    expect(w.relays).toEqual([]);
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
    expect(w.relays).toEqual([]);
  });

  /* RED WHEN: a deploy kept from a relay that was refused or answered late is handed over again at whatever age, so the service refuses it as too old on every press and the company can never be finished. */
  it('a kept deploy with less life left than the service needs is carried again on the next press, kept, and only then handed over: never the old one', async () => {
    const label = drawCompanyLabel();
    const { keys, creation } = await keptFor(label, { recorded: false });
    const w = world({
      keys,
      held: false,
      ttl: { [DEPLOY]: Date.now() + 10 * MINUTE, [INSERT]: Date.now() + 10 * MINUTE }
    });
    await finishCompanyAction(w.reach).steps(intentFor(label))[0]!.run(w.ctx(1));
    expect(w.asks.filter((a) => a['ask'] === 'creation-again')).toHaveLength(1);
    expect(w.relays).toEqual([{ tx: AGAIN, label: { what: 'creation-again', also: [AGAIN_INSERT, AGAIN_THIRD] } }]);
    /* RED WHEN: what was carried again is handed over before it is kept, so a stop in between loses it. */
    expect(w.events).toEqual(['keep', `relay creation-again ${AGAIN}`, 'keep']);
    expect(w.keysNow().creations?.[creation.accountId]).toMatchObject({
      deploy: { tx: AGAIN },
      signed: [{ tx: AGAIN_INSERT }, { tx: AGAIN_THIRD }],
      recorded: true
    });
  });

  it('a kept deploy with life to spare is handed over as it was kept, and nothing is built again', async () => {
    const label = drawCompanyLabel();
    const { keys } = await keptFor(label, { recorded: false });
    const w = world({ keys, held: false });
    await finishCompanyAction(w.reach).steps(intentFor(label))[0]!.run(w.ctx(1));
    expect(w.asks.filter((a) => a['ask'] === 'creation-again')).toEqual([]);
    expect(w.relays).toEqual([{ tx: DEPLOY, label: { what: 'creation', also: [INSERT, THIRD] } }]);
  });

  /* RED WHEN: waiting for the account, a deploy is carried again only once it has run out for good, after the service has stopped taking it. */
  it("waiting for the account, a deploy under the service's margin is carried again before it runs out, and the second step sent is the one carried with it", async () => {
    const label = drawCompanyLabel();
    const { keys } = await keptFor(label);
    const w = world({
      keys,
      held: [false, true],
      finished: [false, true],
      ttl: { [DEPLOY]: Date.now() + 10 * MINUTE, [INSERT]: Date.now() + 10 * MINUTE }
    });
    await finishCompanyAction(w.reach).steps(intentFor(label))[1]!.run(w.ctx(2));
    expect(w.relays).toEqual([
      { tx: AGAIN, label: { what: 'creation-again', also: [AGAIN_INSERT, AGAIN_THIRD] } },
      { tx: AGAIN_INSERT, label: { what: 'creation-finish' } }
    ]);
  });

  /* RED WHEN: a later step is handed over before the one before it has landed, or one is handed over twice while it is owed. */
  it('hands over each later step once, in order: the third only once the chain shows the second landed', async () => {
    const label = drawCompanyLabel();
    const { keys } = await keptFor(label);
    const w = world({ keys, owed: [1, 1, 2, 2, null] });
    await finishCompanyAction(w.reach).steps(intentFor(label))[1]!.run(w.ctx(2));
    expect(w.relays).toEqual([
      { tx: INSERT, label: { what: 'creation-finish' } },
      { tx: THIRD, label: { what: 'creation-finish' } }
    ]);
  });

  /* RED WHEN: a time to live is built or judged by this device's clock alone, which may be wrong, rather than by the chain's clock the wallet reads. */
  it("builds and judges each time to live by the chain's clock, read from its own indexer, not by this device's", async () => {
    const label = drawCompanyLabel();
    const { keys } = await keptFor(label, { recorded: false });
    /* Twenty-five minutes left by this device's clock; five by the chain's, which is twenty minutes ahead. */
    const skew = 20 * MINUTE;
    const w = world({
      keys,
      held: false,
      skew,
      ttl: { [DEPLOY]: Date.now() + 25 * MINUTE, [INSERT]: Date.now() + 25 * MINUTE }
    });
    await finishCompanyAction(w.reach).steps(intentFor(label))[0]!.run(w.ctx(1));
    const again = w.asks.filter((a) => a['ask'] === 'creation-again');
    expect(again).toHaveLength(1);
    expect(Math.abs(Number(again[0]!['now']) - (Date.now() + skew))).toBeLessThan(5_000);
  });

  /* RED WHEN: a refused step, with this device's clock far from the chain's, does not say so and name the clock. */
  it("a step refused while this device's clock is far from the chain's says so, and names the clock", async () => {
    const label = drawCompanyLabel();
    const { keys } = await keptFor(label, { recorded: false });
    const ahead = world({ keys, held: false, skew: -20 * MINUTE, relayRefuses: true });
    await expect(finishCompanyAction(ahead.reach).steps(intentFor(label))[0]!.run(ahead.ctx(1))).rejects.toMatchObject({
      words: { key: 'act.finish-company.why.clock-ahead', values: { minutes: 20 } }
    });
    const behind = world({ keys, held: false, skew: 20 * MINUTE, relayRefuses: true });
    await expect(
      finishCompanyAction(behind.reach).steps(intentFor(label))[0]!.run(behind.ctx(1))
    ).rejects.toMatchObject({ words: { key: 'act.finish-company.why.clock-behind', values: { minutes: 20 } } });
    /* With the clocks together, the refusal is the page's own, and nothing is said about a clock. */
    const together = world({ keys, held: false, relayRefuses: true });
    const refused = await finishCompanyAction(together.reach)
      .steps(intentFor(label))[0]!
      .run(together.ctx(1))
      .catch((e: unknown) => e);
    expect(refused).not.toBeInstanceOf(StepRefused);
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
    expect(shown.filter((l) => l.from === 'action').length).toBe(4);
    expect(action.checks.length).toBe(5);
  });
});

/*
 * The half that builds and signs the account against the compiled account and its keys on disk: both steps kept before
 * either is handed over, then applied in order to an empty ledger with every signature checked.
 */
const ON_DISK = provingKeysHere();
const KEYS = join(import.meta.dirname, '../../../../contracts/managed/keys');
const keyFile = (c: string) => new Uint8Array(readFileSync(join(KEYS, `${c}.verifier`)));
const fromB64 = (b: string) => new Uint8Array(Buffer.from(b, 'base64'));
const asB64 = (b: Uint8Array) => Buffer.from(b).toString('base64');

describe.skipIf(!ON_DISK)(
  'THE ACCOUNT BUILT AND SIGNED IN THE WALLET [needs contracts/managed/keys; `npm run compact` builds them]',
  () => {
    let builder: typeof VaultBuilder;
    let calls: ContractCalls;
    let runtimeVersion: () => unknown;
    beforeAll(async () => {
      /* The device's own builder and the call builders the product hands it, loaded only where the keys are on disk. */
      builder = await import('../../../../packages/web-shared/src/vault-builder.js');
      calls = (await import('../../../../contracts/test/the-calls-the-product-builds.js')).callsTheProductBuilds();
      /* Which compiler built the keys, read from the build itself, so the deploy is built for this ledger. */
      const { NodeZkConfigProvider } = await import('@midnightntwrk/midnight-js-node-zk-config-provider');
      const built = new NodeZkConfigProvider(join(KEYS, '..'));
      runtimeVersion = () => built.getArtifactRuntimeVersion();
    }, 120_000);

    /* Creation runs no circuit, so its transactions are proved by a prover that refuses to check or prove anything. */
    const refusesToProve: L.ProvingProvider = {
      check: async () => {
        throw new Error('asked to check');
      },
      prove: async () => {
        throw new Error('asked to prove');
      },
      lookupKey: async () => undefined
    };
    const prove = async (tx: Provable) => {
      if (!(tx instanceof L.Transaction)) throw new Error('this test proves only the ledger transactions it is handed');
      return tx.prove(refusesToProve, L.CostModel.initialCostModel());
    };
    const keyAt = (ask: Record<string, unknown>, field: string) => ({
      tag: bodyString(ask[field], 'tag'),
      value: bodyString(ask[field], 'value')
    });

    /* What the device's builder answers, built for real; `foundingKey` builds the deploy for another key than asked. */
    const realBuilds =
      (over: { foundingKey?: { tag: string; value: string } } = {}) =>
      async (ask: Record<string, unknown>) => {
        const now = () => Number(ask['now']);
        if (ask['ask'] === 'account-deploy') {
          const b = await builder.buildAccountDeploy(
            {
              ledger: L,
              runtimeState: runtime.ContractState,
              contracts: calls,
              network: NETWORK,
              prove,
              now,
              accountCompiled: CompiledContract.make('ConfidentialAccount', accountModule.Contract).pipe(
                CompiledContract.withWitnesses(witnesses)
              ),
              accountKeys: {
                getVerifierKey: async (c: string) => keyFile(c),
                getVerifierKeys: async (cs: readonly string[]) =>
                  cs.map((c) => [c, keyFile(c)] as [string, Uint8Array]),
                getArtifactRuntimeVersion: runtimeVersion
              }
            },
            {
              foundingLeaf: bodyString(ask, 'foundingLeaf'),
              label: bodyString(ask, 'label'),
              payKeyCommitment: bodyString(ask, 'payKeyCommitment'),
              foundingKey: over.foundingKey ?? keyAt(ask, 'foundingKey')
            }
          );
          return { id: 0, ok: true, ask: 'account-deploy', account: b.address, tx: asB64(b.proven) };
        }
        if (ask['ask'] === 'finished-creation') {
          const keys = new Map(
            bodyList(ask, 'verifiers').map((pair) => [bodyString(pair, '0'), fromB64(bodyString(pair, '1'))] as const)
          );
          const b = await builder.finishedCreation(
            { ledger: L, prove, network: NETWORK, now },
            { account: bodyString(ask, 'account'), step: Number(ask['step']), keys, signature: keyAt(ask, 'signature') }
          );
          return { id: 0, ok: true, ask: 'finished-creation', tx: asB64(b.proven) };
        }
        return undefined;
      };

    const realWorld = async (
      label: CompanyLabel,
      opts: { foundingKey?: { tag: string; value: string }; keepRefuses?: boolean } = {}
    ) => {
      const { keys, creation } = await keptFor(label, { deploy: null, signed: null, recorded: false });
      const w = world({
        keys,
        held: false,
        builds: realBuilds(opts),
        ...(opts.keepRefuses === true ? { keepRefuses: true } : {}),
        pin: null,
        record: { drewTheLabel: (l) => l === label }
      });
      const expected = accountModule.expectedVk;
      Object.assign(w.reach, {
        ledger: async () => await import('@midnightntwrk/ledger-v9'),
        construction: liveConstruction,
        built: () => ({
          of: 'built',
          keys: {
            first: new Map(FIRST_STEP_CIRCUITS.map((c) => [c, fromHex(expected[c]!)] as [string, Uint8Array])),
            later: new Map(LATER_STEP_CIRCUITS.map((c) => [c, fromHex(expected[c]!)] as [string, Uint8Array]))
          }
        }),
        verifiers: () =>
          new Map(
            [...FIRST_STEP_CIRCUITS, ...LATER_STEP_CIRCUITS, ...PLUGIN_CIRCUITS].map(
              (c) => [c, keyFile(c)] as [string, Uint8Array]
            )
          ),
        network: NETWORK,
        labelIn: labelReader
      });
      return { w, creation };
    };

    /** The one transaction handed over, and what it was handed over as. */
    const theOneRelayed = (relays: readonly { tx: string; label: RelayLabel | undefined }[]) => {
      const [only, ...more] = relays;
      if (only?.label === undefined || more.length > 0) throw new Error('not one labelled transaction was handed over');
      return { tx: only.tx, what: only.label };
    };

    const applied = (txs: readonly string[]) => {
      let state = L.LedgerState.blank(NETWORK);
      for (const b of txs) {
        const now = new Date();
        const t = BigInt(Math.floor(now.getTime() / 1000));
        const strict = new L.WellFormedStrictness();
        strict.enforceBalancing = false;
        strict.verifyNativeProofs = false;
        strict.verifyContractProofs = false;
        strict.enforceLimits = true;
        strict.verifySignatures = true;
        const tx = L.Transaction.deserialize('signature', 'proof', 'pre-binding', fromB64(b)).bind();
        const [next, r] = state.apply(
          tx.wellFormed(state, strict, now),
          new L.TransactionContext(state, {
            secondsSinceEpoch: t,
            secondsSinceEpochErr: 30,
            parentBlockHash: '00'.repeat(32),
            lastBlockTime: t - 6n
          })
        );
        if (r.type !== 'success') throw new Error(`the ledger refused it: ${String(r.error ?? r.type)}`);
        state = next;
      }
      return state;
    };

    it('builds the deploy and its later steps from the seat this wallet makes, keeps both before handing them over, and the ledger takes them with the committee signature checked', async () => {
      const label = drawCompanyLabel();
      const { w, creation } = await realWorld(label);
      await finishCompanyAction(w.reach).steps(intentFor(label))[0]!.run(w.ctx(1));
      expect(w.relays).toHaveLength(1);
      const { tx, what } = theOneRelayed(w.relays);
      expect(what.what).toBe('creation');
      /* RED WHEN: either is handed over before it is kept, or before the account is pinned, so a stop in between leaves a creation the wallet cannot carry on. */
      expect(w.events).toEqual(['keep', 'keep', `relay creation ${tx}`, 'keep']);
      const kept = w.keysNow().creations?.[creation.accountId];
      expect(kept).toMatchObject({ deploy: { tx }, signed: what.also!.map((one) => ({ tx: one })), recorded: true });
      /* RED WHEN: a later step is signed with anything but the company's committee key over what this wallet built: the ledger refuses it. */
      const state = applied([tx, ...what.also!]);
      expect(state.index(kept!.deploy!.account)).toBeTruthy();
      /* RED WHEN: the account read off the deploy this wallet signed is not pinned as the company it created. */
      expect(w.keysNow().pins?.[label]).toMatchObject({ account: kept!.deploy!.account, from: 'created' });
    }, 120_000);

    /*
     * The wallet's own account builder, run in this thread as its worker runs it: it listens only once its code has loaded,
     * and a message that reaches it before then is lost, as a worker's is.
     */
    const theWalletsBuilder = (): BuilderWorkerLike => {
      const builderHears: ((e: { data: unknown }) => void)[] = [];
      const walletHears: ((e: { data: unknown }) => void)[] = [];
      const deliver = (to: ((e: { data: unknown }) => void)[], data: unknown) => {
        setTimeout(() => {
          for (const l of [...to]) l({ data: structuredClone(data) });
        }, 0);
      };
      void (async () => {
        const deps = accountBuilderDeps();
        await deps();
        await new Promise((r) => setTimeout(r, 50));
        startAccountBuilder(
          {
            postMessage: (m) => deliver(walletHears, m),
            addEventListener: (_t, l) => {
              builderHears.push(l);
            }
          },
          deps
        );
      })();
      return {
        postMessage: (m) => deliver(builderHears, m),
        addEventListener: (type: string, l: (e: { data: unknown; message?: string }) => void) => {
          if (type === 'message') walletHears.push(l);
        },
        terminate: () => undefined
      };
    };

    it("through the wallet's own account builder, the account is built from this build's keys and handed over, never waited on with nothing sent", async () => {
      const label = drawCompanyLabel();
      const { w } = await realWorld(label);
      Object.assign(w.reach, { build: accountBuilding(theWalletsBuilder) });
      const ran = finishCompanyAction(w.reach)
        .steps(intentFor(label))[0]!
        .run(w.ctx(1))
        .then(
          () => 'handed over',
          (e: unknown) => `refused: ${e instanceof Error ? e.message : String(e)}`
        );
      const said = await Promise.race([
        ran,
        new Promise<string>((r) =>
          setTimeout(() => r('still waiting after 60 seconds, with nothing handed over'), 60_000)
        )
      ]);
      /* RED WHEN: the first ask reaches the builder before it listens and is lost, so the step waits for ever with nothing sent;
       * or the deploy is asked for with fewer verifier keys than the account is built from, so the builder refuses it. */
      expect(said).toBe('handed over');
      const { tx, what } = theOneRelayed(w.relays);
      expect(what.what).toBe('creation');
      expect(
        applied([tx, ...what.also!]).index(
          w.keysNow().creations![Object.keys(w.keysNow().creations!)[0]!]!.deploy!.account
        )
      ).toBeTruthy();
    }, 120_000);

    it('a deploy the builder answers for another founding key is refused as not the account this wallet makes, and nothing is kept or handed over', async () => {
      const label = drawCompanyLabel();
      const other = committeeKeyFor(identity, drawCompanyLabel());
      const { w } = await realWorld(label, { foundingKey: { tag: String(other.tag), value: String(other.value) } });
      /* RED WHEN: the account as made is not checked, so a deploy held by another key is signed for and sent. */
      await expect(finishCompanyAction(w.reach).steps(intentFor(label))[0]!.run(w.ctx(1))).rejects.toMatchObject({
        words: { key: 'act.finish-company.why.deploy-not-as-made' }
      });
      expect(w.relays).toEqual([]);
      expect(w.events).toEqual([]);
    }, 120_000);

    it('a keep the page refuses hands nothing over', async () => {
      const label = drawCompanyLabel();
      const { w } = await realWorld(label, { keepRefuses: true });
      /* RED WHEN: a creation is handed over though it was not kept. */
      await expect(finishCompanyAction(w.reach).steps(intentFor(label))[0]!.run(w.ctx(1))).rejects.toThrow(
        'keep-refused'
      );
      expect(w.relays).toEqual([]);
    }, 120_000);
  }
);
