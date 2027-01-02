/**
 * Repairs the company's key from the wallet: a new key made from the newest one this seat holds, wrapped to every
 * signer who stays. The upkeep then wraps the read grants to it, so readers keep their access.
 */
import type { ActIntent } from 'midnight-identity/profile/request';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { rotateTheCompanyKeyHere } from 'vaults-web-shared/company-key-sealed.js';
import type { VaultBuilderClient } from 'vaults-web-shared/vault-worker-client.js';

import { type CompanyChain, type CompanyReach, companyReachFor, keptReach } from './company-reach.js';
import {
  type ActionDefinition,
  type ActionStep,
  codeOfError,
  type ShownLine,
  type StepContext,
  StepRefused,
  type Words
} from './definition.js';
import { ActionStopped } from './run.js';
import { UPKEEP_CHECK, upkeepShown, upkeepSteps } from './upkeep.js';
import { rotationDoorsIn } from './upkeep-rotation-doors.js';

/** Where the act reads the chain and the company; the wallet's own, or a test's. */
export interface RepairCompanyKeyReach {
  readonly chain: () => CompanyChain;
  readonly builder: () => VaultBuilderClient;
  readonly reachFor?: (ctx: StepContext) => Promise<CompanyReach>;
}

const why = (key: string, values?: Readonly<Record<string, string | number>>): Words => ({
  key: `act.repair-company-key.why.${key}`,
  ...(values === undefined ? {} : { values })
});

/** The shared code's answers that mean this seat changed nothing. Each is refused in this act's words. */
const DECLINED: ReadonlySet<string> = new Set(['not-rotated', 'waits', 'not-this-seat', 'not-needed']);

/**
 * Asks the person to confirm, then has the shared code repair the key between the upkeep's two steps. If the key was
 * already changed during that upkeep, that is the repair. Tells the page `state` and the new key's `epoch`.
 */
export function repairCompanyKeyAction(reach: RepairCompanyKeyReach): ActionDefinition {
  return Object.freeze({
    headline: 'act.repair-company-key.headline',
    shown: async (): Promise<readonly ShownLine[]> => [
      { key: 'act.repair-company-key.shown.what', from: 'action' },
      { key: 'act.repair-company-key.shown.readers', from: 'action' },
      ...upkeepShown(),
      { key: 'act.repair-company-key.shown.nothing-else', from: 'action' }
    ],
    checks: [{ key: 'act.repair-company-key.check.newest' }, UPKEEP_CHECK],
    check: async (intent: ActIntent) => (intent.fields['record'] === undefined ? why('not-a-company') : null),
    steps: (): readonly ActionStep[] => {
      const read = keptReach(
        reach.reachFor ?? ((c: StepContext) => companyReachFor(c, reach.chain(), reach.builder(), (k) => why(k)))
      );
      let newestAtStart = 0;
      const seat: ActionStep = {
        title: { key: 'act.repair-company-key.step.seat' },
        run: async (ctx) => {
          newestAtStart = (await read.at(ctx)).companyKeys.newest;
          await ctx.confirm([{ key: 'act.repair-company-key.confirm.repair' }]);
        }
      };
      const upkeep = upkeepSteps({ reach: read.at, renew: read.renew }, {});
      const repair: ActionStep = {
        title: { key: 'act.repair-company-key.step.repair' },
        run: async (ctx) => {
          read.renew();
          const r = await read.at(ctx);
          if (r.companyKeys.newest > newestAtStart) {
            ctx.tell({ state: 'rotated-elsewhere', epoch: r.companyKeys.newest });
            return 'not-needed';
          }
          let rotated: Awaited<ReturnType<typeof rotateTheCompanyKeyHere>>;
          try {
            rotated = await rotateTheCompanyKeyHere(await rotationDoorsIn(r), { repair: true });
          } catch (e) {
            if (e instanceof ActionStopped) throw e;
            throw new StepRefused(why('not-repaired', { says: messageOf(e) }), codeOfError(e));
          }
          if (DECLINED.has(rotated.state))
            throw new StepRefused(why(rotated.state, { says: 'why' in rotated ? rotated.why : '' }));
          ctx.tell({ state: rotated.state, ...('epoch' in rotated ? { epoch: rotated.epoch } : {}) });
          read.renew();
          return rotated.state === 'rotated-elsewhere' ? 'not-needed' : 'done';
        }
      };
      return [seat, upkeep.first, repair, upkeep.last];
    }
  } satisfies ActionDefinition);
}
