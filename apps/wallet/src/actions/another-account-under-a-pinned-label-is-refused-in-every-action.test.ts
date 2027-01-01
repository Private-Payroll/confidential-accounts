import { identityFromSecret } from 'midnight-identity/keys/derivation';
import { ACT_INTENTS } from 'midnight-identity/profile/act-intents';
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import type { ActIntentName } from 'midnight-identity/profile/request';
import type { Keyring } from 'vaults-web-shared/keyring-blob.js';
import { KINDS_IN_THE_WALLET } from 'vaults-web-shared/proposal-kinds-in-the-wallet.js';
import { describe, expect, it, vi } from 'vitest';

import type * as PrivateRegistryModule from '../chain/private-registry-on-chain.js';
import { REGISTRY_STATE, registryWorld } from '../chain/registry-entries.test-support.js';
import CONVERSION from '../locales/conversion/en.json' with { type: 'json' };
import EN from '../locales/en.json' with { type: 'json' };
import { aKeyringReading, aStepContext, intent, nothingElse } from './a-company-reach.test-support.js';
import { HEAD_REFUSALS } from './company-reach-head.js';
import { type StepContext, StepRefused } from './definition.js';

/** A page naming another account under a label this wallet pinned is refused in every action of the registry that
 * reaches a company, before anything is read for it; those that reach none, or write the pin themselves, are named. */

/* The person acting. With no pin for the label, the lookup of their companies reads one registry holding no entry of
 * theirs, never the live chain. */
const SECRET = new Uint8Array(32).fill(7);
const PERSON = identityFromSecret(SECRET);
const lookedUp = vi.hoisted(() => ({ states: [] as string[] }));
vi.mock('../chain/private-registry-on-chain.js', async (real) => {
  const actual = await real<typeof PrivateRegistryModule>();
  return {
    ...actual,
    liveRegistryReads: () => {
      const world = registryWorld(PERSON, {
        registries: { ['e1'.repeat(32)]: { state: REGISTRY_STATE, held: {} } },
        accounts: {}
      });
      lookedUp.states = world.asked.states;
      return world.reads;
    }
  };
});

/* The wallet's settings read the page's address as they load. */
const g = globalThis as { window?: unknown };
const hadAWindow = 'window' in g;
if (!hadAWindow) g.window = { location: { hostname: 'wallet.example', origin: 'https://wallet.example' } };
const { ACTIONS } = await import('./registry.js');
if (!hadAWindow) delete g.window;

/* Actions that reach no company through the head: they move nothing for one or hold or write the pin themselves. */
const OUTSIDE_THE_HEAD = new Set<string>([
  'finish-company',
  'claim-by-address',
  'join-by-code',
  'reader-keys',
  'drop-role-change'
]);
/* These refuse a label pinned to another account themselves and go on without a pin: the seating writes it, and a super
 * admin who sends a change need hold no seat, so may keep none. */
const WITHOUT_A_PIN: readonly string[] = ['seat-invited', 'change-super-admins'];

const LABEL = drawCompanyLabel();
const PINNED = 'c0'.repeat(32);
const NAMED = 'c1'.repeat(32);
const words = EN as Readonly<Record<string, string>>;

/* What an ask names besides the company: enough of each field for the ask's own shape checks to pass. */
const FIELDS = {
  leaf: 'ab'.repeat(32),
  address: 'mn_addr_test1',
  personName: 'Ada',
  role: 'admin',
  proposal: 'prp_1',
  token: 'ab'.repeat(32)
};

const ctxFor = (name: ActIntentName, kind?: string, pinned = true): StepContext => {
  const kept: Keyring = pinned
    ? { accounts: {}, pins: { [LABEL]: { account: PINNED, from: 'created', at: 'then' } } }
    : { accounts: {} };
  return aStepContext({
    intent: intent(name, { ...FIELDS, record: 'acc_1', company: LABEL, account: NAMED, kind }),
    step: 1,
    steps: 1,
    held: { identity: PERSON, secret: SECRET, account: 0 },
    call: nothingElse('the service'),
    tell: () => undefined,
    sentByTheWallet: () => undefined,
    keys: kept,
    keyring: aKeyringReading(() => structuredClone(kept), nothingElse('the keeping of keys'))
  });
};

/** The words the first step that reaches the company stops with. */
const refusedWith = async (name: ActIntentName, kind?: string, pinned = true): Promise<string> => {
  const ctx = ctxFor(name, kind, pinned);
  const steps = ACTIONS[name].steps(ctx.intent);
  if (steps.length === 0) return 'no steps';
  for (const step of steps) {
    try {
      await step.run(ctx);
    } catch (e) {
      if (e instanceof StepRefused) return e.words.key;
      return `threw: ${e instanceof Error ? e.message : String(e)}`;
    }
  }
  return 'ran';
};

/* Every ask run here: one per action, and one per kind of proposal for the actions that run a proposal by its kind. */
const BY_KIND = new Set<string>(['approve-proposal', 'withdraw-proposal']);
const isAnAction = (name: string): name is ActIntentName => Object.hasOwn(ACTIONS, name);
/* An action whose ask has no place to name a company belongs to none: it moves the person's own tokens, and has no label to pin. */
const namesACompany = (name: ActIntentName): boolean =>
  Object.values<string>(ACT_INTENTS[name].fields).includes('company');
const OF_NO_COMPANY = Object.keys(ACTIONS)
  .filter(isAnAction)
  .filter((name) => !namesACompany(name));
const reaching = Object.keys(ACTIONS)
  .filter(isAnAction)
  .filter(namesACompany)
  .filter((name) => !OUTSIDE_THE_HEAD.has(name))
  .flatMap((name): { readonly name: ActIntentName; readonly kind?: string }[] =>
    BY_KIND.has(name) ? Object.keys(KINDS_IN_THE_WALLET).map((kind) => ({ name, kind })) : [{ name }]
  );

describe('another account under a pinned label', () => {
  it('is refused in every action that reaches a company, before anything is read, with words for each', async () => {
    const notRefused: string[] = [];
    const unsaid: string[] = [];
    for (const { name, kind } of reaching) {
      const key = await refusedWith(name, kind);
      if (key === 'no steps' && kind !== undefined) continue;
      if (!/^act\.[a-z-]+\.why\.pinned-elsewhere$/u.test(key))
        notRefused.push(`${name}${kind === undefined ? '' : ` (${kind})`}: ${key}`);
      else if (typeof words[key] !== 'string') unsaid.push(key);
    }
    /* RED WHEN: an action reaches a company the page names under a label this wallet pinned to another account. */
    expect(notRefused).toEqual([]);
    /* RED WHEN: the refusal has no words in the wallet's language file. */
    expect(unsaid).toEqual([]);
  });

  it('with no pin for the label, is refused in every action that reaches a company, but those that go on without one', async () => {
    const notRefused: string[] = [];
    for (const { name, kind } of reaching) {
      if (WITHOUT_A_PIN.includes(name)) continue;
      const key = await refusedWith(name, kind, false);
      if (key === 'no steps' && kind !== undefined) continue;
      if (!/^act\.[a-z-]+\.why\.no-pin$/u.test(key))
        notRefused.push(`${name}${kind === undefined ? '' : ` (${kind})`}: ${key}`);
    }
    /* RED WHEN: an action acts on a seat whose company this wallet never pinned, through a reach of its own or the head. */
    expect(notRefused).toEqual([]);
    /* RED WHEN: the head refuses for the missing pin without first looking the person's companies up. */
    expect(lookedUp.states.length).toBeGreaterThan(0);
  });

  it('has words for every refusal the head raises, in every action that reaches through it', async () => {
    const prefixes = new Set<string>();
    for (const { name, kind } of reaching) {
      const key = await refusedWith(name, kind);
      if (key !== 'no steps') prefixes.add(key.replace(/\.why\.[a-z-]+$/u, ''));
    }
    for (const name of WITHOUT_A_PIN) prefixes.delete(`act.${name}`);
    const unsaid = [...prefixes]
      .flatMap((prefix) => HEAD_REFUSALS.map((refusal) => `${prefix}.why.${refusal}`))
      .filter((key) => typeof words[key] !== 'string');
    /* RED WHEN: a refusal the head can raise for an action shows the person a bare key. */
    expect(unsaid).toEqual([]);
  });

  it('is never what stops an action of no company, which is handed nothing to reach one with', async () => {
    expect(OF_NO_COMPANY.length).toBeGreaterThan(0);
    const reached: string[] = [];
    const stops: string[] = [];
    for (const name of OF_NO_COMPANY) {
      /* Every way to a company from a step, each noted as it is read. */
      const ways: readonly PropertyKey[] = ['viewFor', 'keyring', 'person', 'invitations', 'movesWhoHolds'];
      const ctx = new Proxy(ctxFor(name), {
        get: (of, member) => {
          if (ways.includes(member)) reached.push(`${name}: ${String(member)}`);
          return Reflect.get(of, member);
        }
      });
      for (const step of ACTIONS[name].steps(ctx.intent)) {
        const stopped: unknown = await Promise.resolve(step.run(ctx)).then(
          () => null,
          (cause: unknown) => cause
        );
        if (stopped instanceof StepRefused) stops.push(stopped.words.key);
      }
    }
    /* RED WHEN: an action whose ask names no company reaches for one, so its refusals would have to be raised, and said. */
    expect(reached).toEqual([]);
    const isOfTheHead = (key: string) => HEAD_REFUSALS.some((refusal) => key.endsWith(`.why.${refusal}`));
    expect(stops).not.toEqual([]);
    expect(stops.filter(isOfTheHead)).toEqual([]);
    /* RED WHEN: words are written for a refusal that nobody can meet. */
    expect(Object.keys(CONVERSION).filter(isOfTheHead)).toEqual([]);
  });
});
