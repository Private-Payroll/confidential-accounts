import type { ActIntent } from 'midnight-identity/profile/request';
import type { Hex } from 'vaults-core/core/crypto.js';
import { newInvitationToken } from 'vaults-core/core/invitation.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { withCompanyKeys } from 'vaults-web-shared/governed-call-on-device.js';
import { reissueInvitationHere } from 'vaults-web-shared/invitation-on-device.js';
import {
  InvitationNotMade,
  InvitationRefused,
  type InvitingCompany,
  SeatMayNotInvite
} from 'vaults-web-shared/invitation-refusals.js';
import type { VaultBuilderClient } from 'vaults-web-shared/vault-worker-client.js';

import { watchFor } from '../keyring/nothing-secret-crosses.js';
import { type CompanyChain, type CompanyReach, companyReachFor, keptReach, writesOfTheStep } from './company-reach.js';
import {
  type ActionDefinition,
  type ActionStep,
  codeOfError,
  type ShownLine,
  type StepContext,
  StepRefused,
  type Words
} from './definition.js';
import { invitingSeatOf } from './invite.js';
import { proposalsAndSeatsOf } from './proposals-and-seats-read.js';
import { ActionStopped } from './run.js';
import { UPKEEP_CHECK, upkeepShown, upkeepSteps } from './upkeep.js';

/** Sending a seated signer's invitation again when their inviter left: the same terms signed by this seat, under a
 * link only this window shows. It gives no new seat; refused before signing when this seat may not invite. */

/** What the re-issue reads the company with: the wallet's own chain and builder. */
export interface ReissueInvitationReach {
  readonly chain: () => CompanyChain;
  readonly builder: () => VaultBuilderClient;
  /** Stands in for the wallet's own read of the company, in tests. */
  readonly reachFor?: (ctx: StepContext) => Promise<CompanyReach>;
}

/** Where the re-issue got to, as the action tells the page. */
export const REISSUE_STATE = { reissued: 'reissued' } as const;

const HEX64 = /^[0-9a-f]{64}$/u;
const why = (key: string, values?: Readonly<Record<string, string | number>>): Words => ({
  key: `act.reissue-invitation.why.${key}`,
  ...(values === undefined ? {} : { values })
});
const said = messageOf;

/** The action that signs again, with this wallet's seat, the invitation a seated person was proposed under. */
export function reissueInvitationAction(reach: ReissueInvitationReach): ActionDefinition {
  return Object.freeze({
    headline: 'act.reissue-invitation.headline',
    shown: async (intent: ActIntent): Promise<readonly ShownLine[]> => [
      { key: 'act.reissue-invitation.shown.name', values: { name: intent.fields['personName'] ?? '' }, from: 'page' },
      { key: 'act.reissue-invitation.shown.same', from: 'action' },
      { key: 'act.reissue-invitation.shown.link', from: 'action' },
      ...upkeepShown(),
      { key: 'act.reissue-invitation.shown.nothing-else', from: 'action' }
    ],
    checks: [
      { key: 'act.reissue-invitation.check.seat' },
      { key: 'act.reissue-invitation.check.invitation' },
      UPKEEP_CHECK
    ],
    check: async (intent) =>
      ['record', 'personName'].some((k) => (intent.fields[k] ?? '') === '') || !HEX64.test(intent.fields['leaf'] ?? '')
        ? why('not-a-seat')
        : null,
    steps: (intent) => {
      const read = keptReach(
        reach.reachFor ?? ((c: StepContext) => companyReachFor(c, reach.chain(), reach.builder(), (k) => why(k)))
      );
      const seat: ActionStep = {
        title: { key: 'act.reissue-invitation.step.seat' },
        run: async (ctx) => {
          await read.at(ctx);
        }
      };
      const upkeep = upkeepSteps({ reach: read.at, renew: read.renew }, {});
      const reissue: ActionStep = {
        title: { key: 'act.reissue-invitation.step.reissue' },
        run: async (ctx) => {
          const r = await read.at(ctx);
          const inviting = await invitingSeatOf(ctx, r, (k) => why(k));
          const { proposals, onTheChain } = await proposalsAndSeatsOf(r, why);
          const company: InvitingCompany = withCompanyKeys(
            {
              id: r.accountId,
              name: (await r.roster()).name,
              label: r.label,
              account: r.account,
              keyEpoch: r.companyKeys.epoch
            },
            r.companyKeys
          );
          const token = newInvitationToken();
          watchFor(token);
          let link: string;
          let name: string;
          try {
            ({ link, name } = await reissueInvitationHere(
              company,
              inviting,
              {
                leaf: intent.fields['leaf']!.toLowerCase() as Hex,
                proposals,
                onTheChain
              },
              ctx.asker.origin,
              writesOfTheStep(r),
              { token }
            ));
          } catch (e) {
            if (e instanceof StepRefused || e instanceof ActionStopped) throw e;
            if (e instanceof SeatMayNotInvite || e instanceof InvitationNotMade)
              throw new StepRefused(why('not-made', { says: said(e) }), codeOfError(e));
            if (e instanceof InvitationRefused)
              throw new StepRefused(why('refused', { says: said(e) }), codeOfError(e));
            throw new StepRefused(why('not-made', { says: said(e) }), codeOfError(e));
          }
          ctx.tell({ state: REISSUE_STATE.reissued });
          ctx.show({ key: 'act.reissue-invitation.over.link', values: { name, link } });
        }
      };
      return [upkeep.first, seat, reissue, upkeep.last];
    }
  } satisfies ActionDefinition);
}
