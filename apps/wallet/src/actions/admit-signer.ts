import type { ActIntent } from 'midnight-identity/profile/request';

import { FiledNotEntered } from '../../../../packages/web-shared/src/record-entered-here.js';
import { admitSignerHere } from '../../../../packages/web-shared/src/roster-filed-here.js';
import { rosterHere } from '../../../../packages/web-shared/src/roster-here.js';
import { SeatNotReadOnTheChain } from '../../../../packages/web-shared/src/seat-not-read-on-the-chain.js';
import { WaitingIdTaken } from '../../../../packages/web-shared/src/seat-request-here.js';
import type { VaultBuilderClient } from '../../../../packages/web-shared/src/vault-worker-client.js';
import type { Hex } from '../../../../src/core/crypto.js';
import { SeatKeyNotFromTheInvitee } from '../../../../src/core/seat-invite-proof.js';
import { messageOf } from '../../../../src/core/what-was-thrown.js';
import {
  type CompanyChain,
  type CompanyReach,
  companyReachFor,
  governanceDoorsFor,
  keptReach
} from './company-reach.js';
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

/* Finishing adding a signer who took their seat by address: checked against the seat the chain shows their invitation's
   proposal took, filed into the roster and given the company's key; a chain not read stops it to be pressed again. */

/** What the admit action reads the company with: the wallet's own chain and builder, and the account's commitments. */
export interface AdmitSignerReach {
  readonly chain: () => CompanyChain;
  readonly builder: () => VaultBuilderClient;
  readonly pause: (ms: number, signal: AbortSignal) => Promise<void>;
  /** The account's commitments, which make an address's commitment from its coin key and a salt. */
  readonly commitments: () => Promise<{ inviteAddressOf(coinPublicKey: Hex, salt: Hex): Hex }>;
  /** Stands in for the wallet's own read of the company, in tests. */
  readonly reachFor?: (ctx: StepContext) => Promise<CompanyReach>;
}

/** Where the admission got to, as the action tells the page. */
export const ADMIT_STATE = { admitted: 'admitted', alreadyAdmitted: 'already-admitted' } as const;

const why = (key: string, values?: Readonly<Record<string, string | number>>): Words => ({
  key: `act.admit-signer.why.${key}`,
  ...(values === undefined ? {} : { values })
});

/** The action that admits, with this wallet's seat, a signer whose own wallet took their seat by address. */
export function admitSignerAction(reach: AdmitSignerReach): ActionDefinition {
  return Object.freeze({
    headline: 'act.admit-signer.headline',
    shown: async (intent: ActIntent): Promise<readonly ShownLine[]> => [
      { key: 'act.admit-signer.shown.name', values: { name: intent.fields['personName'] ?? '' }, from: 'page' },
      { key: 'act.admit-signer.shown.checks', from: 'action' },
      { key: 'act.admit-signer.shown.admit', from: 'action' },
      ...upkeepShown(),
      { key: 'act.admit-signer.shown.nothing-else', from: 'action' }
    ],
    checks: [
      { key: 'act.admit-signer.check.seat' },
      { key: 'act.admit-signer.check.chain' },
      { key: 'act.admit-signer.check.one-seat' },
      UPKEEP_CHECK
    ],
    check: async (intent) =>
      ['record', 'signer', 'personName'].some((k) => (intent.fields[k] ?? '') === '') ? why('not-a-signer') : null,
    steps: (intent) => {
      const read = keptReach(
        reach.reachFor ?? ((c: StepContext) => companyReachFor(c, reach.chain(), reach.builder(), (k) => why(k)))
      );
      const seat: ActionStep = {
        title: { key: 'act.admit-signer.step.seat' },
        run: async (ctx) => {
          await read.at(ctx);
        }
      };
      const upkeep = upkeepSteps({ reach: read.at, renew: read.renew }, {});
      const admit: ActionStep = {
        title: { key: 'act.admit-signer.step.admit' },
        run: async (ctx) => {
          const r = await read.at(ctx);
          const signerId = intent.fields['signer']!;
          const commitments = await reach.commitments();
          const { roster } = governanceDoorsFor(r, (ms) => reach.pause(ms, ctx.signal));
          try {
            /* Taken up again after filing, the roster read here enters this seat's filing again if lost, so nothing is filed
               twice; only an entry with the waiting request's own seat counts (another seat under the id is refused). */
            const here = await rosterHere(roster);
            const waiting = here.opened.signers.find((s) => s.id === signerId && s.status === 'pending');
            if (
              here.account.signers.some(
                (s) =>
                  s.id === signerId &&
                  s.status === 'active' &&
                  (waiting === undefined ||
                    (s.leafCommitment ?? '').toLowerCase() === (waiting.leafCommitment ?? '').toLowerCase())
              )
            ) {
              read.renew();
              ctx.tell({ state: ADMIT_STATE.alreadyAdmitted });
              return;
            }
            await admitSignerHere(
              { ...roster, commitments },
              { signerId, readOut: '', name: intent.fields['personName']! }
            );
          } catch (e) {
            if (e instanceof StepRefused || e instanceof ActionStopped) throw e;
            const code = codeOfError(e);
            if (e instanceof WaitingIdTaken) throw new StepRefused(why('id-taken'), code);
            if (e instanceof SeatNotReadOnTheChain) throw new StepRefused(why('chain-unread'), code);
            if (e instanceof SeatKeyNotFromTheInvitee)
              throw new StepRefused(why('not-the-invited', { says: messageOf(e) }), code);
            if (e instanceof FiledNotEntered)
              throw new StepRefused(why('filed-not-entered', { says: messageOf(e) }), code);
            throw new StepRefused(why('not-admitted', { says: messageOf(e) }), code);
          }
          read.renew();
          ctx.tell({ state: ADMIT_STATE.admitted });
        }
      };
      return [upkeep.first, seat, admit, upkeep.last];
    }
  } satisfies ActionDefinition);
}
