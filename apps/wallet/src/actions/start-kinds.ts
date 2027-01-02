/**
 * A new vault's adoption and its secret, as two kinds of proposal. Each is opened from the company's records, compared
 * with the proposal this wallet makes itself, and carried out once the chain counts enough approvals.
 */
import { readVaultAddress } from 'midnight-identity/profile/company-label';
import type { ActIntent } from 'midnight-identity/profile/request';
import type { Hex } from 'vaults-core/core/crypto.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { nothingWasSentBy } from 'vaults-web-shared/governed-call-on-device.js';
import { ApprovalNotOwed } from 'vaults-web-shared/proposal-approved-on-device.js';
import { refuseARunALeaverRaisedHere } from 'vaults-web-shared/seats-leaving-here.js';
import { type CreateVaultDoors } from 'vaults-web-shared/vault-doors.js';
import {
  approveStartRoundHere,
  carryStartRoundHere,
  finishedSecretRunHere,
  type StartRoundKind,
  type StartRoundNamed,
  startRoundOpenedHere,
  StartRoundRefused
} from 'vaults-web-shared/vault-start-round.js';
import { SAID, START_STOP, VaultStartOwed } from 'vaults-web-shared/vault-start-stops.js';

import { approversHere, runsOutrunHere } from './approvers-here.js';
import { governanceDoorsFor } from './company-doors-of-the-step.js';
import { type CompanyChain, type CompanyReach } from './company-reach.js';
import { seatsShownFor, vaultDoorsFor } from './create-vault.js';
import { codeOfError, type ShownLine, type StepContext, StepRefused, type Words } from './definition.js';
import { type Handed, handOverMarked } from './hand-over-in-the-wallet.js';
import { adopted } from './holders-moved-here.js';
import { oneOffNeeded } from './one-off-payment.js';
import { type ApprovalStop, type CarryOut, carryStep, type ProposalKind } from './proposal-kinds.js';
import { ActionStopped } from './run.js';
import { vaultCalled } from './vault-named.js';

/** What approving a round of a vault's start needs beyond the company: its indexer, and how to wait. */
export interface StartKindsReach {
  readonly chain: () => CompanyChain;
  readonly pause: (ms: number, signal: AbortSignal) => Promise<void>;
  /** The indexer the wallet reads a vault at, for who holds it; absent, a round of a vault's start is refused. */
  readonly indexerHttp?: string;
}

/** Where a round of a vault's start stands once this wallet's approval is counted. */
export const START_STATE = { waiting: 'waiting-for-approvals', atItsBar: 'ready-to-carry' } as const;

const why = (key: string, values?: Readonly<Record<string, string | number>>): Words => ({
  key: `act.approve-start.why.${key}`,
  ...(values === undefined ? {} : { values })
});
const KIND_WHY: Readonly<Record<string, string>> = { closed: 'carried-out', counted: 'already-counted' };
const kindWhy = (stop: ApprovalStop | string, values?: Readonly<Record<string, string | number>>): Words =>
  why(KIND_WHY[stop] ?? stop, values);
const vaultOf = (intent: ActIntent): Hex | null => {
  const v = readVaultAddress(intent.fields['vault']);
  return v === null ? null : (String(v).toLowerCase() as Hex);
};

/** Ends the step in this kind's words: the shared code's refusal, or a stop after something was handed over. */
const stoppedAs = (e: unknown, handed: Handed, notSent: string): never => {
  if (e instanceof StepRefused || e instanceof ActionStopped) throw e;
  const stoppedAt = e instanceof StartRoundRefused || e instanceof VaultStartOwed ? e.stoppedAt : undefined;
  if (stoppedAt === START_STOP.adoptionStale) throw new StepRefused(why('outrun'), stoppedAt);
  const says = e instanceof VaultStartOwed ? e.why : messageOf(e);
  throw new StepRefused(
    why(!handed.over || nothingWasSentBy(e) ? notSent : 'may-be-sent', { says }),
    stoppedAt ?? codeOfError(e)
  );
};

/**
 * One proposal of a vault's start: `adoption` needs the company's approvals, `first-secret` the vault's. Neither is
 * carried out once the removal of a signer has outrun it on the chain.
 */
function startKind(reach: StartKindsReach, round: StartRoundKind): ProposalKind {
  const named = (intent: ActIntent): StartRoundNamed => ({
    vault: vaultOf(intent)!,
    round,
    proposal: intent.fields['proposal']!
  });
  /*
   * What the vault's start reads and sends through, with every send marked as handed over and the approvers counted as
   * for any change to the company.
   */
  const doorsFor = (ctx: StepContext, r: CompanyReach, handed: Handed): CreateVaultDoors => {
    if (reach.indexerHttp === undefined)
      throw new StepRefused(
        why('not-approved', {
          says: 'This wallet does not know the indexer it reads a vault at, so nothing was approved. Nothing was sent.'
        })
      );
    const d = vaultDoorsFor(ctx, r, { pause: reach.pause, indexerHttp: reach.indexerHttp });
    return {
      ...d,
      handOver: handOverMarked(d.handOver, handed),
      approvers: () => approversHere(r, () => runsOutrunHere(r))
    };
  };
  /* A proposal whose raiser was already being removed when they filed it is neither approved nor carried out. */
  const leaverChecked = async (ctx: StepContext, r: CompanyReach, intent: ActIntent): Promise<void> => {
    try {
      await refuseARunALeaverRaisedHere(
        governanceDoorsFor(r, (ms) => reach.pause(ms, ctx.signal)).records!,
        r.accountId,
        r.companyKeys,
        intent.fields['proposal']!
      );
    } catch (e) {
      if (e instanceof ActionStopped) throw e;
      throw new StepRefused(why('not-approved', { says: messageOf(e) }), codeOfError(e));
    }
  };
  const notWrittenDown = (ctx: StepContext, says: string | null): void => {
    if (says !== null) ctx.tell({ said: SAID.proposalNotWrittenDown });
  };
  const carryOut: CarryOut = async (ctx, r, intent, _round, handed) => {
    await leaverChecked(ctx, r, intent);
    let out: Awaited<ReturnType<typeof carryStartRoundHere>>;
    try {
      out = await carryStartRoundHere(doorsFor(ctx, r, handed), named(intent));
    } catch (e) {
      return stoppedAs(e, handed, 'not-carried');
    }
    notWrittenDown(ctx, out.said);
    return out.state === 'waiting' ? { state: START_STATE.waiting } : undefined;
  };
  const kind: ProposalKind = {
    fields: ['vault'],
    changesTheCompany: round === 'adoption',
    shown: async (intent): Promise<readonly ShownLine[]> => {
      if (round === 'adoption') {
        return [
          vaultCalled(intent),
          { key: 'act.approve-start.shown.adopt', from: 'page' },
          { key: 'act.approve-start.shown.checks-adopt', from: 'action' },
          { key: 'act.approve-start.shown.approve', from: 'action' }
        ];
      }
      const seated = await seatsShownFor(reach, intent);
      const readers = intent.fields['readers'];
      return [
        vaultCalled(intent),
        { key: 'act.approve-start.shown.secret', from: 'page' },
        seated === null
          ? { key: 'act.approve-start.shown.sealed-to-unread', from: 'action' }
          : { key: 'act.approve-start.shown.sealed-to', values: { seats: seated }, from: 'wallet' },
        ...(readers === undefined || readers === ''
          ? []
          : [{ key: 'act.approve-start.shown.readers', values: { names: readers }, from: 'page' as const }]),
        { key: 'act.approve-start.shown.checks-secret', from: 'action' },
        { key: 'act.approve-start.shown.carry-secret', from: 'action' },
        { key: 'act.approve-start.shown.approve', from: 'action' }
      ];
    },
    check: (intent) => (vaultOf(intent) === null ? why('not-a-vault') : null),
    opened: async (ctx, r, intent) => {
      const handed: Handed = { over: false };
      try {
        const found = await startRoundOpenedHere(doorsFor(ctx, r, handed), named(intent));
        notWrittenDown(ctx, found.said);
        return { id: intent.fields['proposal']!, chainId: found.chainId };
      } catch (e) {
        return stoppedAs(e, handed, 'not-approved');
      }
    },
    needed:
      round === 'adoption'
        ? (onChain, held) => Math.max(onChain.needed ?? 0, held.approvals)
        : (onChain, held, intent) => oneOffNeeded(onChain, held, vaultOf(intent) ?? ''),
    approve: async (ctx, r, intent, _round, handed) => {
      await leaverChecked(ctx, r, intent);
      let done: Awaited<ReturnType<typeof approveStartRoundHere>>;
      try {
        done = await approveStartRoundHere(doorsFor(ctx, r, handed), named(intent));
      } catch (e) {
        return stoppedAs(e, handed, 'not-approved');
      }
      if (done !== 'approved') throw new ApprovalNotOwed(done === 'counted' ? 'counted' : 'carried-out');
    },
    stateAt: (atItsBar) => (atItsBar ? START_STATE.atItsBar : START_STATE.waiting),
    ...(round === 'adoption'
      ? {}
      : {
          /*
           * The chain already set the secret, and some sealed copies are still owed. They are written now, and the
           * proposal is recorded as done.
           */
          afterClosed: async (ctx: StepContext, r: CompanyReach, intent: ActIntent): Promise<string | null> => {
            const handed: Handed = { over: false };
            let out: Awaited<ReturnType<typeof finishedSecretRunHere>>;
            try {
              out = await finishedSecretRunHere(doorsFor(ctx, r, handed), named(intent));
            } catch (e) {
              return stoppedAs(e, handed, 'not-carried');
            }
            if (out === null) return null;
            notWrittenDown(ctx, out.said);
            return out.state;
          }
        }),
    carry: (here, read, intent) => [
      carryStep(kind, intent, read, here, { key: 'act.approve-start.step.carry' }, carryOut)
    ],
    ...(round === 'adoption'
      ? { carries: (intent: ActIntent) => ({ kind: 'adopt-vault' as const, move: adopted(vaultOf(intent)!) }) }
      : {}),
    why: kindWhy
  };
  return kind;
}

/** A new vault's adoption, approved and carried out. */
export const adoptVaultKind = (reach: StartKindsReach): ProposalKind => startKind(reach, 'adoption');

/**
 * A vault's secret, its first or a later one, approved and carried out: set on the chain, with a copy written for every
 * signer.
 */
export const vaultSecretKind = (reach: StartKindsReach): ProposalKind => startKind(reach, 'first-secret');
