import { readAccountAddress, readCompanyLabel, readVaultAddress } from 'midnight-identity/profile/company-label';
import type { Hex } from 'vaults-core/core/crypto.js';
import type { Committee } from 'vaults-core/midnight/vault-committee.js';
import type { VaultDeployExpectations } from 'vaults-core/wiring/deploy-and-handover-submission.js';
import { browserVaultsMade } from 'vaults-web-shared/in-flight-in-this-browser.js';
import type { InFlightOpener } from 'vaults-web-shared/in-flight-on-this-device.js';
import { createCompanyVault } from 'vaults-web-shared/vault-created-and-started.js';
import type { CreateVaultDoors, SecretKeptHere, VaultStage } from 'vaults-web-shared/vault-doors.js';
import { VaultInfoRefused } from 'vaults-web-shared/vault-info-here.js';
import type { VaultsMadeHere } from 'vaults-web-shared/vault-made-here.js';
import { retiredBy, RetireRefused } from 'vaults-web-shared/vault-retire-round.js';
import {
  NOT_BUILT,
  START_READ_STOP,
  START_STOP,
  VaultLeftUnfinished,
  VaultNotBuilt,
  VaultNotTheCompanys,
  VaultsNotLookedAt,
  VaultStartOwed
} from 'vaults-web-shared/vault-start-stops.js';

import { vaultDeployExpected } from '../chain/vault-deploy-expected.js';
import type { CompanyReach } from './company-reach.js';
import {
  type ActionDefinition,
  type ActionStep,
  type StepContext,
  StepRefused,
  type StepStage,
  type Words
} from './definition.js';
import { type VaultKeysReach, vaultKeysShown, vaultKeysSteps } from './give-vault-keys.js';
import { UPKEEP_CHECK, upkeepShown, upkeepSteps } from './upkeep.js';
import { recordsKeepingTheSecret, rosterChecksOut, vaultDoorsFor } from './vault-doors-here.js';
import { vaultCalled } from './vault-named.js';

export { recordsKeepingTheSecret, rosterChecksOut, vaultDoorsFor };

/*
 * CREATE A VAULT, IN THE WALLET, AS ONE ACTION: this seat's vault keys, then each step of the vault's start proved and
 * signed and sent here, its secret sealed only to seats the wallet believes from the chain.
 */

/** Where the action keeps a new vault's secret, and how it pauses between reads of the chain. */
export interface CreateVaultReach extends VaultKeysReach {
  readonly secrets: (person: string) => SecretKeptHere;
  readonly pause: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly indexerHttp: string;
  /** Where this device keeps the vault it made until the chain shows it adopted; the browser's own store when left out. */
  readonly vaultsMade?: (me: InFlightOpener) => VaultsMadeHere;
  /** What a new vault's deploy is held to before anybody is asked for its fee; this build's own vault when left out. */
  readonly deployExpected?: (of: {
    readonly account: string;
    readonly holders: Committee;
  }) => Promise<VaultDeployExpectations>;
}

const why = (key: string, values?: Readonly<Record<string, string | number>>): Words => ({
  key: `act.create-vault.why.${key}`,
  ...(values === undefined ? {} : { values })
});

/** The kinds of stop a refused start names to the page with its words' key: the start's own, its reads' and a vault not built. */
const NAMED_TO_THE_PAGE = new Set<string>([
  ...Object.values(START_STOP),
  ...Object.values(START_READ_STOP),
  ...Object.values(NOT_BUILT)
]);
export const namedCode = (code: string | undefined): string | undefined =>
  code !== undefined && NAMED_TO_THE_PAGE.has(code) ? code : undefined;

/**
 * The step's refusal for what stopped the vault's creation or start, with the kind of stop the page may be told, and
 * the vault told when one was sent; null for anything else, which the step throws as it came.
 */
export const startRefusalOf = (e: unknown, ctx: Pick<StepContext, 'tell'>): StepRefused | null => {
  if (e instanceof VaultStartOwed) {
    ctx.tell({ vault: String(e.vault).toLowerCase(), ...(e.stoppedAt === undefined ? {} : { stopped: e.stoppedAt }) });
    return new StepRefused(why('start-owed', { says: e.message }), namedCode(e.stoppedAt));
  }
  if (e instanceof VaultLeftUnfinished) {
    ctx.tell({ vault: e.vault, stopped: e.stoppedAt, unfinished: 1 + e.also.length });
    const unnamed = 1 + e.also.length - e.names.length;
    return new StepRefused(
      e.also.length > 0
        ? why('left-unfinished-several', { names: e.names.join(', ') || '-', unnamed })
        : e.called === null
          ? why('left-unfinished-unnamed')
          : why('left-unfinished', { name: e.called }),
      e.stoppedAt
    );
  }
  if (e instanceof VaultsNotLookedAt) {
    ctx.tell({ vault: e.account, stopped: e.stoppedAt });
    return new StepRefused(why('others-not-read', { says: e.why.replace(/\.$/u, '') }), e.stoppedAt);
  }
  if (e instanceof VaultNotBuilt)
    return new StepRefused(why('not-built', { code: e.code, says: e.message }), namedCode(e.code));
  if (e instanceof VaultNotTheCompanys) return new StepRefused(why('not-the-companys', { says: e.message }));
  if (e instanceof VaultInfoRefused) return new StepRefused(why('name-refused', { says: e.message }));
  return null;
};

/**
 * How many seats a vault's secret is sealed to, shown before the passkey, read from this wallet's own indexer. Null
 * when the intent does not name both company and account or the chain could not be read.
 */
export const seatsShownFor = (
  reach: Pick<VaultKeysReach, 'chain'>,
  intent: { readonly fields: Readonly<Record<string, string>> }
): Promise<number | null> => {
  const label = readCompanyLabel(intent.fields['company']);
  const account = readAccountAddress(intent.fields['account']);
  return label === null || account === null
    ? Promise.resolve(null)
    : reach
        .chain()
        .holders(account, label)
        .then(
          (h) => ('key' in h ? null : h.seats.length),
          () => null
        );
};

/** The doors a start acts through: for a retired vault adopted again, carrying the proposal that retired it as the chain shows it. */
const adoptedAgainFrom = async (
  doors: CreateVaultDoors,
  vault: Hex | undefined,
  retired: string | undefined
): Promise<CreateVaultDoors> => {
  if (retired === undefined || vault === undefined) return doors;
  try {
    return { ...doors, again: await retiredBy(doors, { vault, proposal: retired }) };
  } catch (e) {
    if (e instanceof RetireRefused) throw new StepRefused(why('not-retired', { says: e.message }));
    throw e;
  }
};

/** The doors with what a new vault is made with: where this device keeps it, and what its deploy is held to. */
const makingDoors = (
  doors: CreateVaultDoors,
  reach: CreateVaultReach,
  r: Pick<CompanyReach, 'paymentRecord'>
): CreateVaultDoors => ({
  ...doors,
  making: {
    records: (reach.vaultsMade ?? browserVaultsMade)(doors.me),
    openRounds: async () => (await r.paymentRecord())([]).openRounds,
    expected: (holders) => (reach.deployExpected ?? vaultDeployExpected)({ account: doors.account, holders })
  }
});

/** What the window says for each stage the vault's start names; a stage left out leaves the words before it standing. */
const SAID_FOR: Partial<Record<VaultStage, StepStage | null>> = {
  'checking the committee': 'building-vault',
  'building the vault': 'building-vault',
  'sending the vault': 'awaiting-network',
  'waiting for the chain': 'awaiting-network',
  'adopting the vault': 'adopting-vault',
  'opening the pool': 'opening-pool',
  'reading the secret back': 'setting-secret',
  'setting the secret': 'setting-secret',
  'writing the sealed copies': 'setting-secret',
  'waiting for approvals': null,
  done: null
};
/** Tells the window what the vault's start says it is doing. */
export const saidAsItGoes =
  (ctx: Pick<StepContext, 'doing'>) =>
  (stage: VaultStage): void => {
    const said = SAID_FOR[stage];
    if (said !== undefined) ctx.doing?.(said);
  };

/** Create a vault: the seat's vault keys given first, then the vault built, started and its secret set, in one action. */
export function createVaultAction(reach: CreateVaultReach): ActionDefinition {
  return Object.freeze({
    headline: 'act.create-vault.headline',
    shown: async (intent) => {
      const named = intent.fields['vault'];
      const readers = intent.fields['readers'];
      const seated = await seatsShownFor(reach, intent);
      return [
        ...vaultKeysShown(intent, 'act.create-vault'),
        ...(named === undefined
          ? [{ key: 'act.create-vault.shown.new', from: 'action' as const }]
          : [vaultCalled(intent), { key: 'act.create-vault.shown.carry-on-check', from: 'action' as const }]),
        ...(intent.fields['title'] === undefined
          ? []
          : [
              { key: 'act.create-vault.shown.title', values: { title: intent.fields['title']! }, from: 'page' as const }
            ]),
        ...(intent.fields['about'] === undefined
          ? []
          : [
              { key: 'act.create-vault.shown.about', values: { about: intent.fields['about']! }, from: 'page' as const }
            ]),
        ...(intent.fields['beside'] === undefined
          ? []
          : [
              {
                key: `act.create-vault.shown.beside${intent.fields['beside'] === intent.fields['account'] ? '-unread' : ''}`,
                from: 'page' as const
              }
            ]),
        seated === null
          ? { key: 'act.create-vault.shown.sealed-to-unread', from: 'action' as const }
          : { key: 'act.create-vault.shown.sealed-to', values: { seats: seated }, from: 'wallet' as const },
        ...(readers === undefined
          ? []
          : [{ key: 'act.create-vault.shown.readers', values: { names: readers }, from: 'page' as const }]),
        ...upkeepShown(),
        { key: 'act.create-vault.shown.nothing-else', from: 'action' as const }
      ];
    },
    checks: [
      { key: 'act.create-vault.check.seat' },
      { key: 'act.create-vault.check.readers' },
      { key: 'act.create-vault.check.born-held' },
      { key: 'act.create-vault.check.made-here' },
      UPKEEP_CHECK
    ],
    check: async (intent, held) => {
      if (held.wallet === undefined) return why('no-record');
      if (intent.fields['record'] === undefined) return why('not-a-company');
      if (intent.fields['vault'] !== undefined && readVaultAddress(intent.fields['vault']) === null)
        return why('not-a-vault');
      if (
        intent.fields['beside'] !== undefined &&
        (intent.fields['vault'] !== undefined || readVaultAddress(intent.fields['beside']) === null)
      )
        return why('not-a-vault');
      /* A retired vault adopted again names the company's record of the retire that retired it, and is always a vault already made. */
      const retired = intent.fields['retired'];
      if (retired !== undefined && (intent.fields['vault'] === undefined || !/^[A-Za-z0-9_-]{1,64}$/u.test(retired)))
        return why('not-a-retire');
      return null;
    },
    steps: (intent) => {
      const keys = vaultKeysSteps(reach, why, 'act.create-vault');
      const start: ActionStep = {
        title: { key: 'act.create-vault.step.start' },
        run: async (ctx) => {
          ctx.doing?.('building-vault');
          /* The keys the wallet gave in the step before; the company is this step's own read, taken after that step's roster write. */
          await keys.given(ctx);
          const r = await keys.company(ctx);
          const vault = intent.fields['vault'];
          if (vault !== undefined) ctx.tell({ vault: vault.toLowerCase() });
          /* A new vault is built only on a roster that names every seat and that no signer's keys contradict. */
          if (vault === undefined) await rosterChecksOut(r);
          const title = intent.fields['title'];
          const info = title === undefined ? undefined : { name: title, description: intent.fields['about'] ?? '' };
          try {
            const doors = await adoptedAgainFrom(
              { ...makingDoors(vaultDoorsFor(ctx, r, reach), reach, r), progress: saidAsItGoes(ctx) },
              vault as Hex | undefined,
              intent.fields['retired']
            );
            const done = await createCompanyVault(doors, {
              resume: vault as Hex | undefined,
              info,
              beside: intent.fields['beside'] as Hex | undefined
            });
            ctx.tell({
              vault: done.vault.toLowerCase(),
              ...(done.saidCodes === undefined || done.saidCodes.length === 0 ? {} : { said: done.saidCodes.join(',') })
            });
            if (done.state === 'awaiting-approvals') {
              ctx.tell({
                round: done.awaiting.round,
                approvals: done.awaiting.approvals,
                needed: done.awaiting.needed
              });
              return 'needs-approvals';
            }
            return 'done';
          } catch (e) {
            throw startRefusalOf(e, ctx) ?? e;
          }
        }
      };
      const upkeep = upkeepSteps({ reach: keys.company, renew: keys.renew }, reach);
      return [upkeep.first, ...keys.steps, start, upkeep.last];
    }
  } satisfies ActionDefinition);
}
