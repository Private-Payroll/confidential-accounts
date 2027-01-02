/** Creating a vault, in the wallet, as one action. */
import { readAccountAddress, readCompanyLabel, readVaultAddress } from 'midnight-identity/profile/company-label';
import type { Hex } from 'vaults-core/core/crypto.js';
import type { Committee } from 'vaults-core/midnight/vault-committee.js';
import type { VaultDeployExpectations } from 'vaults-core/wiring/deploy-and-handover-submission.js';
import { createCompanyVault } from 'vaults-web-shared/vault-created-and-started.js';
import type { CreateVaultDoors, VaultStage } from 'vaults-web-shared/vault-doors.js';
import { VaultInfoRefused } from 'vaults-web-shared/vault-info-here.js';
import { vaultsMadeHere } from 'vaults-web-shared/vault-made-here.js';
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
 * Creates a vault in one action: gives this seat its vault keys, then proves, signs and sends each step of the vault's
 * start from this wallet. The vault's secret is sealed only to seats the wallet believes from the chain.
 */

/** What creating a vault reaches beyond this seat's vault keys: its pauses between reads of the chain, and the indexer. */
export interface CreateVaultReach extends VaultKeysReach {
  readonly pause: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly indexerHttp: string;
  /**
   * What a new vault's deploy must match before anybody is asked to pay for it; this build's own vault when left out.
   */
  readonly deployExpected?: (of: {
    readonly account: string;
    readonly holders: Committee;
  }) => Promise<VaultDeployExpectations>;
}

const why = (key: string, values?: Readonly<Record<string, string | number>>): Words => ({
  key: `act.create-vault.why.${key}`,
  ...(values === undefined ? {} : { values })
});

/**
 * The stop codes a refused start may give the page, each with its own words: the start's, its reads' and those of a
 * vault not built.
 */
const NAMED_TO_THE_PAGE = new Set<string>([
  ...Object.values(START_STOP),
  ...Object.values(START_READ_STOP),
  ...Object.values(NOT_BUILT)
]);
export const namedCode = (code: string | undefined): string | undefined =>
  code !== undefined && NAMED_TO_THE_PAGE.has(code) ? code : undefined;

/**
 * Turns what stopped a vault's creation or start into the step's refusal, with the stop code the page may see, and
 * tells the page the vault when one was sent. Null for any other error, which the step rethrows unchanged.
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

/**
 * The doors a start uses. For a retired vault adopted again, they also carry the proposal that retired it, as the chain
 * shows it.
 */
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

/**
 * Adds to the doors what making a new vault needs: where this device keeps its record, and what its deploy must match.
 */
const makingDoors = (
  doors: CreateVaultDoors,
  reach: CreateVaultReach,
  r: Pick<CompanyReach, 'paymentRecord' | 'onDevice'>
): CreateVaultDoors => ({
  ...doors,
  making: {
    records: vaultsMadeHere(r.onDevice, doors.me),
    openRounds: async () => (await r.paymentRecord())([]).openRounds,
    expected: (holders) => (reach.deployExpected ?? vaultDeployExpected)({ account: doors.account, holders })
  }
});

/**
 * The window's words for each stage of the vault's start. A stage not listed here leaves the current words in place.
 */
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
      /*
       * A retired vault is adopted again only when the page names both the vault and the company's record of the
       * proposal that retired it.
       */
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
          /*
           * Uses the keys the step before gave. The company is read again here, because that step may have written the
           * roster.
           */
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
