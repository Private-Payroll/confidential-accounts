/** A change of who holds a company's contracts, sent from a super admin's own wallet: read, checked, built and paid for
 * here, by somebody who need hold no seat of the company. */
import { base64 } from '@scure/base';
import type { AccountAddress } from 'midnight-identity/profile/company-label';
import { readAccountAddress, readCompanyLabel } from 'midnight-identity/profile/company-label';
import type { ActIntent } from 'midnight-identity/profile/request';
import { HEX64 } from 'vaults-core/core/crypto.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import type { committeeChangeWith } from 'vaults-core/midnight/committee-change-proven.js';
import { authorityWithItsShape } from 'vaults-core/midnight/contract-authority-read.js';
import { type ProposalFile, proposalFileRefusal, signatureListRefusal } from 'vaults-web-shared/proposal-file.js';
import { fieldsOf, takenOrThrown } from 'vaults-web-shared/service-asks.js';
import type { SuperAdminWorker } from 'vaults-web-shared/super-admin-asks.js';
import {
  type SuperAdminChangeSent,
  superAdminChangeSent,
  type SuperAdminChangeShown,
  type SuperAdminSendDoors
} from 'vaults-web-shared/super-admin-change-sent.js';
import {
  CHANGE_STOP,
  SUPER_ADMINS_STATE,
  SuperAdminChangeStopped
} from 'vaults-web-shared/super-admin-change-stops.js';
import { isKeptChange, keptChangeFile } from 'vaults-web-shared/super-admins-on-the-service.js';

import type { LabelOnAccount } from '../chain/view-doors.js';
import { pinnedFor } from './company-pin.js';
import type { CompanyChain } from './company-reach.js';
import { type ActionDefinition, type StepContext, type StepEnd, StepRefused, type Words } from './definition.js';
import { feesShownAs, handOverOfAStep } from './hand-over-in-the-wallet.js';

/** What the action reads and sends with, each part this wallet's own. */
export interface ChangeSuperAdminsReach {
  readonly chain: () => Pick<CompanyChain, 'indexer' | 'ownWallet' | 'ownServiceSend'>;
  /** Who holds each contract, and the ledger's part, at this wallet's own indexer. */
  readonly superAdmins: () => SuperAdminWorker | undefined;
  /** The label the account carries on the chain. */
  readonly labelOn: (account: AccountAddress) => Promise<LabelOnAccount>;
  /** Builds one contract's update from the signatures its holders made, and proves it. */
  readonly build: ReturnType<typeof committeeChangeWith>;
  readonly now: () => number;
  readonly pause: (ms: number, signal: AbortSignal) => Promise<void>;
  /** How often, and for how long, the chain is watched for an update sent. */
  readonly watch?: { readonly everyMs?: number; readonly withinMs?: number };
}

const why = (key: string, values?: Readonly<Record<string, string | number>>): Words => ({
  key: `act.change-super-admins.why.${key}`,
  ...(values === undefined ? {} : { values })
});
const keySaid = (k: { readonly value: string }): string => `${k.value.slice(0, 12)}…${k.value.slice(-8)}`;

const isSignatureList = (v: unknown): v is NonNullable<ProposalFile['signatures']> =>
  Array.isArray(v) && signatureListRefusal(v) === null;

/**
 * The change and its signatures as our service returned them. Nothing here is trusted yet: every part is checked
 * against the chain.
 */
async function keptWithUs(
  ctx: StepContext,
  record: string,
  account: AccountAddress,
  change: string | undefined
): Promise<{ readonly change: ProposalFile | null; readonly signatures: NonNullable<ProposalFile['signatures']> }> {
  let answer: Readonly<Record<string, unknown>> | null;
  try {
    if (ctx.superAdmins === undefined) throw new Error('this window reaches no service');
    answer = fieldsOf(takenOrThrown(await ctx.superAdmins.kept(record)));
  } catch (e) {
    throw new StepRefused(why('signatures-unread', { says: messageOf(e).replace(/\.$/u, '') }));
  }
  const given: unknown = answer?.['signatures'];
  if (!isSignatureList(given))
    throw new StepRefused(why('signatures-unread', { says: 'its answer could not be read' }));
  if (change === undefined) return { change: null, signatures: given };
  const changes: unknown = answer?.['changes'];
  const kept = Array.isArray(changes) ? changes.filter(isKeptChange).find((c) => c.chainId === change) : undefined;
  const file = kept === undefined ? null : keptChangeFile(kept, account);
  if (file === null || proposalFileRefusal(file) !== null) throw new StepRefused(why('no-change'));
  return { change: file, signatures: given };
}

/** What the person reads and says yes to before anybody is asked to pay. */
const shownLines = (c: SuperAdminChangeShown): readonly Words[] => {
  const line = (key: string, values: Readonly<Record<string, string | number>>): Words => ({
    key: `act.change-super-admins.confirm.${key}`,
    values
  });
  return [
    line('after', { keys: c.keys, threshold: c.threshold }),
    ...(c.joins.length === 0 ? [] : [line('joins', { keys: c.joins.map(keySaid).join(', ') })]),
    ...(c.leaves.length === 0 ? [] : [line('leaves', { keys: c.leaves.map(keySaid).join(', ') })]),
    line('contracts', { contracts: c.sending.join(', ') }),
    ...(c.notHeld.length === 0 ? [] : [line('others-hold', { vaults: c.notHeld.join(', ') })])
  ];
};

/** How it ended, in the window and to the page: a plain done only when every contract of the company changed. */
function toldAtTheEnd(ctx: StepContext, done: SuperAdminChangeSent): StepEnd {
  const { changed, left, notHeld } = done;
  const state =
    left.length > 0
      ? SUPER_ADMINS_STATE.left
      : notHeld.length > 0
        ? SUPER_ADMINS_STATE.othersHold
        : SUPER_ADMINS_STATE.changed;
  ctx.tell({ state, changed, left: left.length, notHeld: notHeld.length });
  if (left.length > 0) ctx.show({ key: 'act.change-super-admins.end.left', values: { contracts: left.join(', ') } });
  if (notHeld.length > 0)
    ctx.show({ key: 'act.change-super-admins.end.others-hold', values: { vaults: notHeld.join(', ') } });
  if (left.length + notHeld.length === 0) ctx.show({ key: 'act.change-super-admins.end.changed' });
  if (left.length > 0) return 'needs-approvals';
  return notHeld.length > 0 ? 'not-finished' : 'done';
}

const doorsFor = (ctx: StepContext, reach: ChangeSuperAdminsReach, record: string): SuperAdminSendDoors => {
  const chain = reach.chain();
  const reads = reach.superAdmins();
  if (reads === undefined) throw new StepRefused(why('not-built-with-reads'));
  return {
    chain: reads.reads(chain.indexer),
    ledger: reads.ledger,
    watch: { ...reach.watch, sleep: (ms) => reach.pause(ms, ctx.signal) },
    handOver: handOverOfAStep(ctx, { company: record, chain }),
    build: async ({ authority, address, to, signatures }) => {
      const { proven } = await reach.build({
        read: { state: 'read', address, authority: authorityWithItsShape(authority) },
        to: { committee: [...to.committee], threshold: to.threshold },
        signatures,
        label: address
      });
      return proven === null ? null : base64.encode(proven);
    },
    shown: async (change) => ctx.confirm(shownLines(change))
  };
};

/** The account is the company's own only when it carries the company's label on the chain, as this wallet reads it. */
async function refuseAnotherAccount(
  reach: ChangeSuperAdminsReach,
  account: AccountAddress,
  label: string
): Promise<void> {
  const read = await reach.labelOn(account);
  if (read.of === 'unreadable') throw new StepRefused(why('unread', { contract: "the company's account" }));
  if (read.of !== 'carries' || read.label !== label) throw new StepRefused(why('another-account'));
}

export function changeSuperAdminsAction(reach: ChangeSuperAdminsReach): ActionDefinition {
  const run = async (ctx: StepContext): Promise<StepEnd> => {
    const { record, company, account: named, change } = ctx.intent.fields;
    const label = readCompanyLabel(company);
    const account = readAccountAddress(named);
    if (label === null || account === null || record === undefined) throw new StepRefused(why('not-a-company'));
    /* A super admin need hold no pin; where this wallet keeps one, a look-alike under the same public label is refused. */
    const pin = pinnedFor(ctx, label);
    if (pin.of === 'pinned' && pin.account !== account) throw new StepRefused(why('pinned-elsewhere'));
    await refuseAnotherAccount(reach, account, label);
    const kept = await keptWithUs(ctx, record, account, change?.toLowerCase());
    try {
      return toldAtTheEnd(
        ctx,
        await superAdminChangeSent(doorsFor(ctx, reach, record), { company: label, account, ...kept })
      );
    } catch (e) {
      if (e instanceof SuperAdminChangeStopped) throw new StepRefused(why(e.why, e.values), e.why);
      throw e;
    }
  };
  return Object.freeze<ActionDefinition>({
    headline: 'act.change-super-admins.headline',
    shown: async (intent: ActIntent) => [
      {
        key: 'act.change-super-admins.shown.company',
        values: { label: intent.fields['company'] ?? '' },
        from: 'page' as const
      },
      {
        key: `act.change-super-admins.shown.${intent.fields['change'] === undefined ? 'follow' : 'change'}`,
        from: 'action' as const
      },
      { key: feesShownAs('act.change-super-admins.shown.fees'), from: 'action' as const },
      { key: 'act.change-super-admins.shown.nothing-else', from: 'action' as const }
    ],
    checks: [
      { key: 'act.change-super-admins.check.company' },
      { key: 'act.change-super-admins.check.signatures' },
      { key: 'act.change-super-admins.check.contracts' }
    ],
    check: async (intent: ActIntent) => {
      const { record, company, account, change } = intent.fields;
      if (record === undefined || readCompanyLabel(company) === null || readAccountAddress(account) === null)
        return why('not-a-company');
      return change === undefined || HEX64.test(change.toLowerCase())
        ? null
        : why(CHANGE_STOP.notThisChange, { says: 'it is not named by its identity' });
    },
    steps: () => [{ title: { key: 'act.change-super-admins.step.send' }, run }]
  });
}
