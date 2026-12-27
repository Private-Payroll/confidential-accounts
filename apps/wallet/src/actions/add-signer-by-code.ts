import type { ActIntent } from 'midnight-identity/profile/request';
import type { Hex } from 'vaults-core/core/crypto.js';
import { isSignerRole } from 'vaults-core/core/roles.js';
import type { SeatOpening } from 'vaults-core/core/seat-opening.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { withCompanyKeys } from 'vaults-web-shared/governed-call-on-device.js';
import { addSignerFromCodeHere, CodeNotTaken } from 'vaults-web-shared/invitation-by-code.js';
import {
  InvitationNotMade,
  InvitationRefused,
  type InvitingCompany,
  SeatMayNotInvite
} from 'vaults-web-shared/invitation-refusals.js';
import type { VaultBuilderClient } from 'vaults-web-shared/vault-worker-client.js';

import { type LeafReader, liveLeafReader } from '../chain/seat-leaf.js';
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
import { ActionStopped } from './run.js';
import { UPKEEP_CHECK, upkeepShown, upkeepSteps } from './upkeep.js';

/** Adding a signer, as admin only, from the code their own wallet made: this seat files their invitation and seat
 * request. A code is believed only when made for the wallet that signed it; refused if this seat may not invite. */

/** What the action reads the company with: the wallet's own chain and builder, and the account's commitments. */
export interface AddSignerByCodeReach {
  readonly chain: () => CompanyChain;
  readonly builder: () => VaultBuilderClient;
  /** The account's commitments, which make an address's commitment from its coin key and a salt. */
  readonly commitments: () => Promise<{ inviteAddressOf(coinPublicKey: Hex, salt: Hex): Hex }>;
  /** How a seat's opening is turned into its leaf; the account's own `signerLeaf` unless a test answers. */
  readonly leafOf?: LeafReader;
  /** Stands in for the wallet's own read of the company, in tests. */
  readonly reachFor?: (ctx: StepContext) => Promise<CompanyReach>;
}

/** Where the action got to, as it tells the page. */
export const ADD_BY_CODE_STATE = { filed: 'filed' } as const;

const why = (key: string, values?: Readonly<Record<string, string | number>>): Words => ({
  key: `act.add-signer-by-code.why.${key}`,
  ...(values === undefined ? {} : { values })
});
const said = messageOf;

const fieldsRefusal = (fields: Readonly<Record<string, string>>): Words | null => {
  if (['record', 'code', 'personName'].some((k) => (fields[k] ?? '').trim() === '')) return why('not-a-code');
  if (!isSignerRole(fields['role'])) return why('no-role');
  return null;
};

/** The action that files, with this wallet's seat, an invitation and a seat request from a person's own code. */
export function addSignerByCodeAction(reach: AddSignerByCodeReach): ActionDefinition {
  return Object.freeze({
    headline: 'act.add-signer-by-code.headline',
    shown: async (intent: ActIntent): Promise<readonly ShownLine[]> => [
      { key: 'act.add-signer-by-code.shown.name', values: { name: intent.fields['personName'] ?? '' }, from: 'page' },
      { key: 'act.add-signer-by-code.shown.role', values: { role: intent.fields['role'] ?? '' }, from: 'page' },
      { key: 'act.add-signer-by-code.shown.checks', from: 'action' },
      { key: 'act.add-signer-by-code.shown.next', from: 'action' },
      ...upkeepShown(),
      { key: 'act.add-signer-by-code.shown.nothing-else', from: 'action' }
    ],
    checks: [{ key: 'act.add-signer-by-code.check.seat' }, { key: 'act.add-signer-by-code.check.code' }, UPKEEP_CHECK],
    check: async (intent) => fieldsRefusal(intent.fields),
    steps: (intent) => {
      const read = keptReach(
        reach.reachFor ?? ((c: StepContext) => companyReachFor(c, reach.chain(), reach.builder(), (k) => why(k)))
      );
      const seat: ActionStep = {
        title: { key: 'act.add-signer-by-code.step.seat' },
        run: async (ctx) => {
          await read.at(ctx);
        }
      };
      const upkeep = upkeepSteps({ reach: read.at, renew: read.renew }, {});
      const add: ActionStep = {
        title: { key: 'act.add-signer-by-code.step.add' },
        run: async (ctx) => {
          const refused = fieldsRefusal(intent.fields);
          if (refused !== null) throw new StepRefused(refused);
          const role = intent.fields['role'];
          if (!isSignerRole(role)) throw new StepRefused(why('no-role'));
          const r = await read.at(ctx);
          const inviting = await invitingSeatOf(ctx, r, (k) => why(k));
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
          const commitments = await reach.commitments();
          const leafOf = reach.leafOf ?? liveLeafReader;
          const leaves = (openings: readonly SeatOpening[]) =>
            Promise.all(
              openings.map((o) =>
                leafOf(o).then(
                  (l) => l.toLowerCase(),
                  () => {
                    /* A leaf not read is no leaf: the code is then refused as not shown to be made for its wallet. */
                    return null;
                  }
                )
              )
            );
          let added: { readonly id: string; readonly fingerprint: string };
          try {
            added = await addSignerFromCodeHere(
              company,
              inviting,
              intent.fields['code']!.trim(),
              {
                name: intent.fields['personName']!,
                role
              },
              { writes: writesOfTheStep(r), invitations: ctx.invitations },
              leaves,
              (c, salt) => commitments.inviteAddressOf(c, salt)
            );
          } catch (e) {
            if (e instanceof StepRefused || e instanceof ActionStopped) throw e;
            if (e instanceof CodeNotTaken) throw new StepRefused(why('not-taken', { says: said(e) }), codeOfError(e));
            if (e instanceof SeatMayNotInvite || e instanceof InvitationNotMade)
              throw new StepRefused(why('not-made', { says: said(e) }), codeOfError(e));
            if (e instanceof InvitationRefused)
              throw new StepRefused(why('refused', { says: said(e) }), codeOfError(e));
            throw new StepRefused(why('not-made', { says: said(e) }), codeOfError(e));
          }
          read.renew();
          ctx.tell({ state: ADD_BY_CODE_STATE.filed, signer: added.id });
          ctx.show({
            key: 'act.add-signer-by-code.over.fingerprint',
            values: { name: intent.fields['personName']!, fingerprint: added.fingerprint }
          });
        }
      };
      return [upkeep.first, seat, add, upkeep.last];
    }
  } satisfies ActionDefinition);
}
