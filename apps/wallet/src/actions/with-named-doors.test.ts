// @vitest-environment node
/** An action written for named doors gets what is listed and nothing that opens the wallet. */
import { type Identity, identityFromSecret, newSecret, type Secret } from 'midnight-identity/keys/derivation';
import { type Kind, type RecordsOfOne, walletIdOf, WalletKinds } from 'midnight-identity/store';
import { standIn } from 'vaults-web-shared/vault-operation.test-support.js';
import { expect, it, vi } from 'vitest';

import { facadeWith } from '../chain/a-facade-for-balancing.test-support.js';
import type { WalletAsks } from '../chain/wallet-asks.js';
import type { WalletWorker } from '../chain/wallet-worker-client.js';
import type { Held, StepContext } from './definition.js';
import { type DoorsGiven, type NamedContext, withNamedDoors } from './with-named-doors.js';

type ConversionAsked = WalletAsks['conversion']['ask'];

const secret = newSecret();
const identity = identityFromSecret(secret);
const ANSWER = { txHash: 'ab'.repeat(32) };

const asked: string[] = [];
const worker = facadeWith<WalletWorker>(['ask'])({
  ask: (name: string) => {
    asked.push(name);
    return { answer: Promise.resolve(ANSWER), say: () => undefined, letGo: () => undefined };
  }
});
const read: string[] = [];
const records = facadeWith<RecordsOfOne>(['read', 'change', 'drawn'])({
  id: walletIdOf(secret),
  cache: { step: async () => undefined, dropState: async () => undefined },
  drawn: () => null,
  read: async (names: readonly { readonly kind: Kind }[]) => {
    read.push(...names.map(({ kind }) => kind.name));
    return [];
  },
  change: async () => undefined
});
const given: DoorsGiven<'conversion'> = {
  worker: () => worker,
  asks: 'conversion',
  records: () => records,
  keeps: WalletKinds.conversions
};

/** Everything the runner hands a step, each thing it may not have among it. */
const handed = (held: Held): StepContext =>
  standIn<StepContext>({
    intent: { name: 'wrap', fields: {} },
    asker: { origin: 'https://convert.pay.example', name: 'x', rdns: 'x' },
    person: 'person-1',
    held,
    at: { step: 1, steps: 1 },
    signal: new AbortController().signal,
    registryEntryOwed: () => undefined,
    sentByTheWallet: () => undefined,
    confirmFee: async () => true,
    show: () => undefined,
    tell: () => undefined,
    sendStraight: async () => Promise.reject(new Error('nothing is sent here'))
  });

/** The context as a step of the action sees it. */
async function seen(held: Held): Promise<NamedContext<'conversion'>> {
  let context: NamedContext<'conversion'> | null = null;
  const action = withNamedDoors(
    {
      headline: 'x',
      shown: async () => [],
      checks: [],
      check: async () => null,
      steps: () => [
        {
          title: { key: 'x' },
          run: async (ctx) => {
            context = ctx;
          }
        }
      ]
    },
    given
  );
  await action.steps({ name: 'wrap', fields: {} })[0]?.run(handed(held));
  if (context === null) throw new Error('the step did not run');
  return context;
}

type GivenBy<T> = T extends (...asked: never[]) => infer Answer ? Awaited<Answer> : T;
/** The members of a context that are the identity or its secret, or that answer with one. */
type Opens<Context> = {
  [Name in keyof Context]: GivenBy<Context[Name]> extends Identity | Secret | Held ? Name : never;
}[keyof Context];

it('has no member that is the identity or its secret, or gives one back', () => {
  /* RED WHEN: a door is added that hands the action what opens the wallet. The typecheck refuses it. */
  const none: [Opens<NamedContext<'conversion'>>] extends [never] ? true : false = true;
  const some: Opens<Pick<StepContext, 'held' | 'at'>> = 'held';
  expect([none, some]).toEqual([true, 'held']);
});

const secrets = (): readonly Uint8Array[] => {
  const { zswap, night, dust } = identity.moneyAt(0);
  return [new Uint8Array(secret), zswap, night, dust];
};
const hexOf = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');

/** Walks all that can be reached from a value, and says where something that opens the wallet is. */
function whereASecretIs(from: unknown): string[] {
  const met = new Set<unknown>();
  const found: string[] = [];
  const walk = (value: unknown, at: string): void => {
    if (value === identity || value === secret) found.push(at);
    if (typeof value === 'string' && secrets().some((bytes) => value.includes(hexOf(bytes)))) found.push(at);
    if (value instanceof Uint8Array && secrets().some((bytes) => hexOf(bytes) === hexOf(value))) found.push(at);
    if ((typeof value !== 'object' && typeof value !== 'function') || value === null || met.has(value)) return;
    met.add(value);
    for (const name of Reflect.ownKeys(value)) walk(Reflect.get(value, name), `${at}.${String(name)}`);
  };
  walk(from, 'context');
  return found;
}

it('holds neither at run time, nor does anything its doors give back', async () => {
  const context = await seen({ identity, secret, account: 2 });
  /* RED WHEN: the runner's own context, with all it holds, is handed on under a narrower type. */
  expect(Object.keys(context).sort()).toEqual(
    [
      ...['account', 'addressOf', 'ask', 'asker', 'confirmFee', 'nameOf', 'records'],
      ...['sendStraight', 'show', 'signal', 'tell', 'timeLeft']
    ].sort()
  );
  const answers = [
    context,
    context.nameOf(2),
    context.addressOf('private', 2),
    context.addressOf('public', 2),
    await context.records.read([{ kind: WalletKinds.conversions }]),
    await context.confirmFee([], 1n),
    await context.ask(standIn<ConversionAsked>({})).answer
  ];
  expect(whereASecretIs(answers)).toEqual([]);
  expect(whereASecretIs(handed({ identity, secret }))).toContain('context.held.identity');
  expect(context.account).toBe(2);
});

it('asks the worker for one thing, and reaches one kind of record and no cache', async () => {
  const { ask, records: kept } = await seen({ identity, secret });
  asked.length = 0;
  await ask(standIn<ConversionAsked>({})).answer;
  /* RED WHEN: the action can have this wallet pay a deposit or a fee, or read whom it paid. */
  expect(asked).toEqual(['conversion']);
  const before = [asked.length, read.length];
  /* RED WHEN: the action can read, write or empty what is saved of the wallet, sealed or not. */
  for (const reached of [kept.cache.step([], 'readwrite', vi.fn()), kept.cache.dropState('0')])
    await expect(reached).rejects.toThrow(/cache/u);
  await expect(kept.read([{ kind: WalletKinds.conversions }, { kind: WalletKinds.sends }])).rejects.toThrow(/sends/u);
  await expect(kept.change([{ kind: WalletKinds.profile }], vi.fn())).rejects.toThrow(/may not reach/u);
  expect(() => kept.drawn(WalletKinds.sends)).toThrow(/memory/u);
  expect([asked.length, read.length]).toEqual(before);
});
