/** A vault's spending policy, and the approvals any policy change needs, as kinds of the one approval. A policy's terms are
 * this wallet's own reading of the record the proposal commits to, never the page's, and exactly those are approved. */
import type { ActIntent } from 'midnight-identity/profile/request';
import {
  type Asset,
  type AssetId,
  type AssetRegistry,
  assets as theAssets,
  formatAmount
} from 'vaults-core/core/assets.js';
import { HEX64 } from 'vaults-core/core/crypto.js';
import { NOTHING_SENT } from 'vaults-core/core/nothing-was-sent.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import type { GovernedOutcome } from 'vaults-web-shared/company-change-on-device.js';
import { nothingWasSentBy, withCompanyKeys } from 'vaults-web-shared/governed-call-on-device.js';
import { ApprovalNotOwed, WithdrawnWhileSent } from 'vaults-web-shared/proposal-approved-on-device.js';
import { openTheRoundHere } from 'vaults-web-shared/round-opened-here.js';
import { seatsUnderARaisedRemovalHere } from 'vaults-web-shared/seats-leaving-here.js';
import {
  approveSpendingPolicyOnDevice,
  type PolicyGovernanceDoors,
  PolicyNotOpenedHere,
  type PolicyRead,
  policyReadHere,
  type PolicySteps,
  setPolicyBarOnDevice
} from 'vaults-web-shared/spending-policy-here.js';
import type { VaultInfoRead } from 'vaults-web-shared/vault-info-here.js';

import { fieldOf } from '../chain/fields-read-off-unknown-values.js';
import { governanceDoorsFor } from './company-doors-of-the-step.js';
import { type CompanyReach } from './company-reach.js';
import { codeOfError, type ShownLine, type StepContext, StepRefused, type Words } from './definition.js';
import { type Handed } from './hand-over-in-the-wallet.js';
import { policyBarSet, policySet } from './holders-moved-here.js';
import { policiesInTheWallet } from './policy-doors-in-the-wallet.js';
import { type ApprovalStop, type CarryOut, carryStep, type ProposalKind, type RoundHere } from './proposal-kinds.js';
import { ActionStopped } from './run.js';
import { vaultCalled, vaultNamedLine, vaultNameHere } from './vault-named.js';

/** What approving a policy or its bar needs beyond the company: how to wait between reads of the chain. */
export interface PolicyKindsReach {
  readonly pause: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly waitMs?: number;
  readonly everyMs?: number;
  /** The currencies this wallet knows, which a policy's amounts are shown in; the product's own unless given. */
  readonly assets?: AssetRegistry;
}

/** Where a policy or a bar stands once this wallet's approval is counted. */
export const POLICY_STATE = { waiting: 'waiting-for-approvals', atItsBar: 'ready-to-carry' } as const;

const why = (key: string, values?: Readonly<Record<string, string | number>>): Words => ({
  key: `act.approve-policy.why.${key}`,
  ...(values === undefined ? {} : { values })
});
const KIND_WHY: Readonly<Record<string, string>> = { closed: 'carried-out', counted: 'already-counted' };
const kindWhy = (stop: ApprovalStop | string, values?: Readonly<Record<string, string | number>>): Words =>
  why(KIND_WHY[stop] ?? stop, values);
const said = messageOf;
const WHOLE = /^[1-9][0-9]{0,8}$/u;
const DIGITS = /^[0-9]{1,39}$/u;
/* The latest moment a date can name, in milliseconds. */
const MOST_MS = 8_640_000_000_000_000n;
const DAY = 86_400n;

/**
 * A moment named in seconds, as the wallet shows a date and time elsewhere, with its year, in UTC and saying so: a
 * policy's period starts at a moment on the chain, the same everywhere, so it is never shown in the device's own zone.
 */
const momentOf = (seconds: string): string =>
  new Date(Number(seconds) * 1000).toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
    timeZoneName: 'short'
  });

/** A period's length in days, to two places, from its seconds. */
const daysOf = (seconds: string): string => {
  const hundredths = (BigInt(seconds) * 100n) / DAY;
  const whole = (hundredths / 100n).toString();
  const rest = (hundredths % 100n).toString().padStart(2, '0');
  return rest === '00' ? whole : `${whole}.${rest}`;
};

/** The lines naming the vault a policy is for, by the name the company's records hold, and its currency. */
export const policyVaultShown = (token: string, named: VaultInfoRead): Words[] => [
  vaultNamedLine(named),
  { key: 'act.approve-policy.shown.policy', values: { token } }
];

/**
 * The lines a policy's terms are shown in, in the currency's own units, or a refusal when they cannot be shown: other
 * than four bands, a number that is not whole, or a first period no date can name.
 */
export const termsShown = (t: PolicyRead['opening']['terms'], asset: Asset): Words[] => {
  const numbers = [
    t.periodLimit,
    t.periodStart,
    t.periodLength,
    ...t.bands.flatMap((b) => [b.ceiling, b.approvals])
  ].map(String);
  if (t.bands.length !== 4 || !numbers.every((x) => DIGITS.test(x)) || BigInt(t.periodStart) * 1000n > MOST_MS) {
    throw new StepRefused(why('cannot-show'));
  }
  const limit = formatAmount(BigInt(t.periodLimit), asset);
  return [
    ...t.bands.map((b, i): Words => ({
      key: 'act.approve-policy.shown.band',
      values: {
        n: i + 1,
        ceiling: formatAmount(BigInt(b.ceiling), asset),
        symbol: asset.symbol,
        approvals: String(b.approvals)
      }
    })),
    {
      key: 'act.approve-policy.shown.limit',
      values: {
        limit,
        symbol: asset.symbol,
        name: asset.name,
        start: momentOf(String(t.periodStart)),
        days: daysOf(String(t.periodLength))
      }
    },
    /* Said beside the limit: carrying the change out starts the running period's total again, whatever was paid in it. */
    { key: 'act.approve-policy.shown.period-starts-again', values: { limit, symbol: asset.symbol } },
    { key: 'act.approve-policy.shown.confirm-period-starts-again' },
    {
      key: 'act.approve-policy.shown.raises-the-seat-bar',
      values: { approvals: String(Math.max(...t.bands.map((b) => Number(b.approvals)))) }
    }
  ];
};

/** The lines this wallet shows of the policy it read, for the person to confirm: the vault and currency, then its terms. */
const readShown = (read: PolicyRead, asset: Asset, named: VaultInfoRead): Words[] => [
  ...policyVaultShown(asset.symbol, named),
  ...termsShown(read.opening.terms, asset)
];

/** Whether what a round carries is a policy this wallet read: only the first step here ever writes it. */
const isPolicyRead = (read: unknown): read is PolicyRead =>
  typeof fieldOf(read, 'asset') === 'string' && typeof fieldOf(read, 'chainId') === 'string';

/** What the first step read of a policy, as the approval and the carrying out are handed it; refused when nothing was read. */
const policyReadOf = (round: RoundHere): PolicyRead => {
  const { read } = round;
  if (!isPolicyRead(read) || read.chainId !== round.chainId) throw new StepRefused(why('not-read'));
  return read;
};

/** The doors the shared code takes a policy change through: every change's, with the spending policies read, filed only with
 * `files`, and the seats under a raised removal, refused when they cannot be read in full. */
export const policyDoorsFor = (
  r: CompanyReach,
  reach: Pick<PolicyKindsReach, 'pause' | 'waitMs' | 'everyMs'>,
  ctx: StepContext,
  handed: Handed,
  o: { readonly files?: true } = {}
): PolicyGovernanceDoors => {
  const doors = governanceDoorsFor(r, (ms) => reach.pause(ms, ctx.signal), handed, {
    ...(reach.waitMs === undefined ? {} : { waitMs: reach.waitMs }),
    ...(reach.everyMs === undefined ? {} : { everyMs: reach.everyMs })
  });
  return {
    ...doors,
    records: { ...doors.records!, spendingPolicies: policiesInTheWallet(r, o) },
    builder: r.builder,
    leaving: () => seatsUnderARaisedRemovalHere(doors, r.companyKeys, true)
  };
};

/** A refusal of the shared code's, or one that stopped after something was handed over to be sent, in this kind's words. */
const stoppedAs = (e: unknown, handed: Handed, notSent: string): never => {
  if (
    e instanceof StepRefused ||
    e instanceof ActionStopped ||
    e instanceof ApprovalNotOwed ||
    e instanceof WithdrawnWhileSent
  )
    throw e;
  if (e instanceof PolicyNotOpenedHere) throw new StepRefused(why('refused', { says: said(e) }), codeOfError(e));
  throw new StepRefused(
    why(!handed.over || nothingWasSentBy(e) ? notSent : 'may-be-sent', { says: said(e) }),
    codeOfError(e)
  );
};

/** The carrying out at the bar: the shared code, asked only to carry out, answers done or nothing was sent. */
const carriedOr = (out: GovernedOutcome): void => {
  if (out.state !== 'done') {
    throw Object.assign(
      new Error(
        "the company's records do not show this proposal at the approvals it needs yet, so it was not carried out."
      ),
      { nothingWasSent: true }
    );
  }
};

/** One vault's spending policy for one currency: read with the seat's keys in the first step, confirmed as read, and
 * approved and carried out only while the proposal still sets those terms, at the seat bar. */
export function spendingPolicyKind(reach: PolicyKindsReach): ProposalKind {
  const registry = reach.assets ?? theAssets;
  const vaultOf = (intent: ActIntent): string => (intent.fields['vault'] ?? '').toLowerCase();
  const onDevice = (
    ctx: StepContext,
    r: CompanyReach,
    intent: ActIntent,
    handed: Handed,
    round: RoundHere,
    steps: PolicySteps & { readonly approveOnly: string }
  ) => {
    const read = policyReadOf(round);
    return approveSpendingPolicyOnDevice(
      policyDoorsFor(r, reach, ctx, handed),
      withCompanyKeys(
        {
          proposal: intent.fields['proposal']!,
          vault: vaultOf(intent),
          asset: read.asset,
          terms: read.opening.terms,
          ...steps
        },
        r.companyKeys
      )
    );
  };
  const carryOut: CarryOut = async (ctx, r, intent, round, handed) => {
    carriedOr(await onDevice(ctx, r, intent, handed, round, { approveOnly: round.chainId, carryOnly: true }));
  };
  const kind: ProposalKind = {
    fields: ['vault'],
    changesTheCompany: true,
    readsFirst: true,
    shown: async (intent): Promise<readonly ShownLine[]> => [
      { key: 'act.approve-policy.shown.proposal', values: { proposal: intent.fields['proposal'] ?? '' }, from: 'page' },
      vaultCalled(intent),
      { key: 'act.approve-policy.shown.policy-vault', from: 'page' },
      { key: 'act.approve-policy.shown.read-here', from: 'action' },
      { key: 'act.approve-policy.shown.checks', from: 'action' },
      { key: 'act.approve-policy.shown.approve', from: 'action' }
    ],
    check: (intent) => {
      if (!HEX64.test(intent.fields['vault'] ?? '')) return why('not-a-policy');
      const token = intent.fields['token'];
      return token !== undefined && registry.find(token as AssetId) === null ? why('not-a-known-currency') : null;
    },
    opened: async (ctx, r, intent) => {
      const token = intent.fields['token'];
      const among = token === undefined ? registry.all().map((a) => a.code) : [token as AssetId];
      let read: PolicyRead;
      try {
        read = await policyReadHere(
          policyDoorsFor(r, reach, ctx, { over: false }),
          withCompanyKeys(
            {
              proposal: intent.fields['proposal']!,
              vault: vaultOf(intent),
              among
            },
            r.companyKeys
          )
        );
      } catch (e) {
        if (e instanceof StepRefused || e instanceof ActionStopped) throw e;
        throw new StepRefused(why('not-approved', { says: said(e) }), codeOfError(e));
      }
      const asset = registry.find(read.asset);
      if (asset === null) throw new StepRefused(why('not-a-known-currency'));
      const chainId = read.chainId.toLowerCase();
      return {
        id: intent.fields['proposal']!,
        chainId,
        read: { ...read, chainId },
        confirm: readShown(read, asset, await vaultNameHere(r, vaultOf(intent)))
      };
    },
    needed: (round, held) => Math.max(round.needed ?? 0, held.seatBar),
    approve: async (ctx, r, intent, round, handed) => {
      try {
        await onDevice(ctx, r, intent, handed, round, { approveOnly: round.chainId, stopBeforeCarry: true });
      } catch (e) {
        stoppedAs(e, handed, 'not-approved');
      }
    },
    stateAt: (atItsBar) => (atItsBar ? POLICY_STATE.atItsBar : POLICY_STATE.waiting),
    carry: (here, read, intent) => [
      carryStep(kind, intent, read, here, { key: 'act.approve-policy.step.carry' }, carryOut)
    ],
    carries: (_intent, round) => ({
      kind: 'spending-policy',
      move: policySet(Math.max(...policyReadOf(round).opening.terms.bands.map((b) => Number(b.approvals))))
    }),
    why: kindWhy
  };
  return kind;
}

/** Why a bar is refused before anything is built, from the seats the chain holds now: the contract's own bounds. */
const barRefusal = (bar: number, seats: number): string | null =>
  bar > seats
    ? `a change to a spending policy cannot need more approvals than the ${seats} signers the company has seated. Withdraw this proposal, ` +
      'or seat more signers first.'
    : null;

/**
 * A bar handed to the shared code, refused first while it is more than the seats the chain holds, and checked against
 * the seats again before every send: raised, approved or carried out as `steps` say.
 */
export const policyBarOnDevice = async (
  reach: Pick<PolicyKindsReach, 'pause' | 'waitMs' | 'everyMs'>,
  ctx: StepContext,
  r: CompanyReach,
  bar: number,
  handed: Handed,
  steps: PolicySteps
): Promise<GovernedOutcome> => {
  const seated = async (): Promise<number> => (await r.holders()).seats.length;
  const no = barRefusal(bar, await seated());
  if (no !== null) throw new StepRefused(why('refused', { says: `${no}${NOTHING_SENT}` }));
  return setPolicyBarOnDevice(
    policyDoorsFor(r, reach, ctx, handed),
    withCompanyKeys(
      {
        newBar: bar,
        seated: await seated(),
        ...steps,
        before: async () => {
          const again = barRefusal(bar, await seated());
          if (again !== null) throw new PolicyNotOpenedHere(again);
        }
      },
      r.companyKeys
    )
  );
};

/** The approvals any change to a spending policy needs: refused unless the proposal sets the number shown, and while that
 * is more than the seats the chain holds. Judged at the seat bar. */
export function policyBarKind(reach: PolicyKindsReach): ProposalKind {
  const barOf = (intent: ActIntent): number => {
    const f = intent.fields['bar'] ?? '';
    if (!WHOLE.test(f)) throw new StepRefused(why('not-a-bar'));
    return Number(f);
  };
  const onDevice = (
    ctx: StepContext,
    r: CompanyReach,
    intent: ActIntent,
    handed: Handed,
    steps: PolicySteps & { readonly approveOnly: string }
  ) => policyBarOnDevice(reach, ctx, r, barOf(intent), handed, steps);
  const carryOut: CarryOut = async (ctx, r, intent, round, handed) => {
    carriedOr(await onDevice(ctx, r, intent, handed, { approveOnly: round.chainId, carryOnly: true }));
  };
  const kind: ProposalKind = {
    fields: ['bar'],
    changesTheCompany: true,
    shown: async (intent): Promise<readonly ShownLine[]> => [
      { key: 'act.approve-policy.shown.proposal', values: { proposal: intent.fields['proposal'] ?? '' }, from: 'page' },
      { key: 'act.approve-policy.shown.bar', values: { bar: intent.fields['bar'] ?? '' }, from: 'page' },
      /* The bar is every signer's choice to make, and the window warns of what it costs (one lost key). */
      { key: 'act.approve-policy.shown.bar-every-signer', values: { bar: intent.fields['bar'] ?? '' }, from: 'action' },
      { key: 'act.approve-policy.shown.bar-below-a-band', from: 'action' },
      { key: 'act.approve-policy.shown.checks-bar', from: 'action' },
      { key: 'act.approve-policy.shown.approve', from: 'action' }
    ],
    check: (intent) => (WHOLE.test(intent.fields['bar'] ?? '') ? null : why('not-a-bar')),
    opened: async (ctx, r, intent) => {
      const bar = barOf(intent);
      const doors = policyDoorsFor(r, reach, ctx, { over: false });
      let governance: Awaited<ReturnType<typeof openTheRoundHere>>['governance'];
      let chainId: string;
      try {
        const opened = await openTheRoundHere(
          doors.service,
          r.accountId,
          intent.fields['proposal']!,
          r.companyKeys,
          false,
          doors.records,
          doors.leaves,
          false,
          'set-policy-bar'
        );
        governance = opened.governance;
        chainId = opened.chainId;
      } catch (e) {
        if (e instanceof ActionStopped) throw e;
        throw new StepRefused(why('not-approved', { says: said(e) }), codeOfError(e));
      }
      if (governance?.kind !== 'policy-bar' || String(governance.bar) !== String(bar))
        throw new StepRefused(why('not-as-shown'));
      return { id: intent.fields['proposal']!, chainId };
    },
    needed: (round, held) => Math.max(round.needed ?? 0, held.seatBar),
    approve: async (ctx, r, intent, round, handed) => {
      try {
        await onDevice(ctx, r, intent, handed, { approveOnly: round.chainId, stopBeforeCarry: true });
      } catch (e) {
        stoppedAs(e, handed, 'not-approved');
      }
    },
    stateAt: (atItsBar) => (atItsBar ? POLICY_STATE.atItsBar : POLICY_STATE.waiting),
    carry: (here, read, intent) => [
      carryStep(kind, intent, read, here, { key: 'act.approve-policy.step.carry' }, carryOut)
    ],
    carries: (intent) => ({ kind: 'policy-bar', move: policyBarSet(barOf(intent)) }),
    why: kindWhy
  };
  return kind;
}
