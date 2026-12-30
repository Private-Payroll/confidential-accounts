import { readVaultAddress } from 'midnight-identity/profile/company-label';
import type { ActIntent } from 'midnight-identity/profile/request';
import type { Hex } from 'vaults-core/core/crypto.js';
import type { VaultBuilderClient } from 'vaults-web-shared/vault-worker-client.js';

import { type CompanyChain, type CompanyReach, companyReachFor, keptReach } from './company-reach.js';
import {
  type ActionDefinition,
  type ActionStep,
  type ShownLine,
  type StepContext,
  StepRefused,
  type Words
} from './definition.js';
import { UPKEEP_CHECK, upkeepShown, upkeepSteps } from './upkeep.js';
import { rotationDoorsIn } from './upkeep-rotation-doors.js';
import type { VaultDoorsReach } from './vault-doors-here.js';
import { vaultCalled } from './vault-named.js';
import { stillOwed, toldOf, type VaultsChanged, vaultSecretsChangedHere } from './vault-secrets-changed-here.js';

// Changes a vault's secret that a removal still owes, for the vault the page names or every adopted vault, or gives the
// one vault a signer asked for a new secret. A run already open on the chain is never raised again.

/** What the action reads: the company's chain and builder. */
export interface RotateVaultSecretsReach extends VaultDoorsReach {
  readonly chain: () => CompanyChain;
  readonly builder: () => VaultBuilderClient;
  /** Tests only: the company as read, without the chain. */
  readonly reachFor?: (ctx: StepContext) => Promise<CompanyReach>;
}

const why = (key: string, values?: Readonly<Record<string, string | number>>): Words => ({
  key: `act.rotate-vault-secrets.why.${key}`,
  ...(values === undefined ? {} : { values })
});

/** The vault the page names, null for every vault, or the words refusing a vault that is not one. */
const vaultAsked = (intent: ActIntent): Hex | null | Words => {
  const named = intent.fields['vault'];
  if (named === undefined) return null;
  const vault = readVaultAddress(named);
  return vault === null ? why('not-a-vault') : (String(vault).toLowerCase() as Hex);
};

/** True when a signer asks for a new secret for the vault named, though nothing requires one. */
const newSecretAsked = (intent: ActIntent): boolean => intent.fields['asked'] === 'yes';

/** What the window says of the change: one asked for, or those owed. */
const changeShown = (intent: ActIntent): readonly ShownLine[] =>
  newSecretAsked(intent)
    ? [
        vaultCalled(intent),
        { key: 'act.rotate-vault-secrets.shown.asked', from: 'action' },
        { key: 'act.rotate-vault-secrets.shown.asked-pause', from: 'action' }
      ]
    : [
        intent.fields['vault'] === undefined
          ? { key: 'act.rotate-vault-secrets.shown.every-vault', from: 'action' }
          : vaultCalled(intent),
        { key: 'act.rotate-vault-secrets.shown.what', from: 'action' }
      ];

/** Stops a press for one vault where a change is open already, or the vault has no secret yet to replace. */
const refusedWhenNoneWasMade = (changed: VaultsChanged): void => {
  const state = changed[0]?.state;
  if (state === 'already-open') throw new StepRefused(why('already-open'));
  if (state === undefined || state === 'not-owed') throw new StepRefused(why('no-secret-yet'));
};

/** What changed, as the page is told it: the press's state, and how many vaults ended in each. */
const STATE = { done: 'done', partial: 'partial' } as const;

/** Change the company's vault secrets: the upkeep, the change raised (and carried where its approvals are met), the upkeep. */
export function rotateVaultSecretsAction(reach: RotateVaultSecretsReach): ActionDefinition {
  return Object.freeze({
    headline: 'act.rotate-vault-secrets.headline',
    shown: async (intent: ActIntent): Promise<readonly ShownLine[]> => [
      ...changeShown(intent),
      { key: 'act.rotate-vault-secrets.shown.proofs', from: 'action' as const },
      ...upkeepShown(),
      { key: 'act.rotate-vault-secrets.shown.nothing-else', from: 'action' as const }
    ],
    checks: [{ key: 'act.rotate-vault-secrets.check.owed' }, UPKEEP_CHECK],
    checksFor: (intent) => [
      { key: newSecretAsked(intent) ? 'act.rotate-vault-secrets.check.asked' : 'act.rotate-vault-secrets.check.owed' },
      UPKEEP_CHECK
    ],
    check: async (intent) => {
      if (intent.fields['record'] === undefined) return why('not-a-company');
      const v = vaultAsked(intent);
      if (v === null && newSecretAsked(intent)) return why('not-a-vault');
      return v !== null && typeof v === 'object' ? v : null;
    },
    steps: (intent) => {
      const read = keptReach(
        reach.reachFor ?? ((c: StepContext) => companyReachFor(c, reach.chain(), reach.builder(), (k) => why(k)))
      );
      const upkeep = upkeepSteps({ reach: read.at, renew: read.renew }, { vaultSecrets: reach });
      const change: ActionStep = {
        title: { key: 'act.rotate-vault-secrets.step.change' },
        run: async (ctx) => {
          const v = vaultAsked(intent);
          if (v !== null && typeof v === 'object') throw new StepRefused(v);
          const r = await read.at(ctx);
          const changed = await vaultSecretsChangedHere(
            ctx,
            r,
            reach,
            await rotationDoorsIn(r),
            'raise',
            v === null ? {} : { vault: v, ...(newSecretAsked(intent) ? { asked: true } : {}) }
          );
          if (newSecretAsked(intent)) refusedWhenNoneWasMade(changed);
          const told = toldOf(changed);
          ctx.tell({ state: stillOwed(changed) ? STATE.partial : STATE.done, ...told });
          if (told.vaultsNotChanged === 0 && told.vaultsAwaiting > 0) return 'needs-approvals';
          if (stillOwed(changed)) return 'not-finished';
          return told.vaultsRotated === 0 ? 'not-needed' : 'done';
        }
      };
      return [upkeep.first, change, upkeep.last];
    }
  } satisfies ActionDefinition);
}
