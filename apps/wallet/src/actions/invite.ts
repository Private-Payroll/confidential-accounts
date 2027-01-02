import { NETWORK } from 'midnight-identity/network';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import { signDirectoryEntry } from 'midnight-identity/profile/records-key';
import type { ActIntent } from 'midnight-identity/profile/request';
import { type AssetId, type AssetRegistry, assets as theAssets } from 'vaults-core/core/assets.js';
import { fromHex, type Hex, signingPublicKeyOf } from 'vaults-core/core/crypto.js';
import {
  EMPLOYEE_CLASSIFICATIONS,
  invitationIdOf,
  invitationLink,
  invitationThresholdRefusal,
  newInvitationToken
} from 'vaults-core/core/invitation.js';
import { isSignerRole, type SignerRole } from 'vaults-core/core/roles.js';
import {
  invitedSeatRightsOf,
  NO_VAULT_COUNTED,
  RIGHTS_VAULT_PLACES,
  scopeOfRole,
  vaultsOfferedRefusal
} from 'vaults-core/core/seat-rights.js';
import { refusalSaid, type SeatRights, seatThresholdRefusal } from 'vaults-core/core/vault-approvers.js';
import type { VendorTerms } from 'vaults-core/core/vendor-record.js';
import type { NetworkName } from 'vaults-core/midnight/network.js';
import { InvitationNotBound } from 'vaults-web-shared/company-change-on-device.js';
import { nothingWasSentBy, withCompanyKeys } from 'vaults-web-shared/governed-call-on-device.js';
import {
  filedRecordEnteredHere,
  firstAskRefusal,
  INVITATION_UNDER_THIS_LINK_CLOSED,
  openTheFiledOffer
} from 'vaults-web-shared/invitation-asked-again.js';
import { inviteHere } from 'vaults-web-shared/invitation-on-device.js';
import {
  InvitationNotMade,
  InvitationRefused,
  type InviteOptions,
  type InviteSpecs,
  type InvitingCompany,
  type InvitingSeat,
  type KeptSeatInvitation,
  SeatMayNotInvite
} from 'vaults-web-shared/invitation-refusals.js';
import { InvitationRaisedNotFiled } from 'vaults-web-shared/invitation-signer-filed.js';
import {
  keptSeatInvitationForAddress,
  withoutSeatInvitationsKept,
  withSeatInvitationKept
} from 'vaults-web-shared/kept-seat-invitations.js';
import { FiledNotEntered } from 'vaults-web-shared/record-entered-here.js';
import type { CompanyWrites } from 'vaults-web-shared/records-source.js';
import { signerByAddressDoorsOf } from 'vaults-web-shared/seat-invited-on-device.js';
import type { Answered } from 'vaults-web-shared/service-asks.js';
import { signedClaimRefusal } from 'vaults-web-shared/signed-claim-refusal.js';
import { seatHereIn } from 'vaults-web-shared/vault-notes-here.js';
import type { VaultBuilderClient } from 'vaults-web-shared/vault-worker-client.js';
import { readVendorsWithKeys } from 'vaults-web-shared/vendors-on-device.js';

import { fieldOf } from '../chain/fields-read-off-unknown-values.js';
import { watchFor } from '../keyring/nothing-secret-crosses.js';
import { approversHere, runsOutrunHere } from './approvers-here.js';
import { chainTimeOf } from './chain-time.js';
import { enteredFor, governanceDoorsFor, listsOfTheStep } from './company-doors-of-the-step.js';
import { type CompanyChain, type CompanyReach, companyReachFor, keptReach, writesOfTheStep } from './company-reach.js';
import {
  type ActionDefinition,
  type ActionStep,
  type ShownLine,
  type StepContext,
  StepRefused,
  type Words
} from './definition.js';
import { type Handed } from './hand-over-in-the-wallet.js';
import { holdsTheCoinKeyOf } from './own-coin-key.js';
import { ActionStopped } from './run.js';
import { UPKEEP_CHECK, upkeepShown, upkeepSteps } from './upkeep.js';
import { anchorDirectoryDoorIn } from './upkeep-anchor-doors.js';

// Invites an employee, a vendor or a signer from this wallet's seat; a signer only by a private address, kept in the
// saved keys before the proposal to seat it is raised. Nothing secret comes back to the page.

/** What the invite action reads the company with: the wallet's own chain and builder, its clock and its waits. */
export interface InviteReach {
  readonly chain: () => CompanyChain;
  readonly builder: () => VaultBuilderClient;
  readonly now: () => number;
  readonly pause: (ms: number, signal: AbortSignal) => Promise<void>;
  /** The account's commitments, which make an address's commitment and the rights of every vault. */
  readonly commitments: () => Promise<{ inviteAddressOf(coinPublicKey: Hex, salt: Hex): Hex; allVaults(): Hex }>;
  /** Stands in for the wallet's own read of the company, in tests. */
  readonly reachFor?: (ctx: StepContext) => Promise<CompanyReach>;
  readonly network?: NetworkName;
  readonly assets?: AssetRegistry;
  readonly waitMs?: number;
  readonly everyMs?: number;
}

/** Where the invitation got to, as the action tells the page. */
export const INVITE_STATE = {
  kept: 'kept',
  filed: 'filed',
  alreadyFiled: 'already-filed',
  raisedNotFiled: 'raised-not-filed'
} as const;

const why = (key: string, values?: Readonly<Record<string, string | number>>): Words => ({
  key: `act.invite.why.${key}`,
  ...(values === undefined ? {} : { values })
});
const said = (e: unknown): string => String(fieldOf(e, 'message') ?? e);
const HEX64 = /^[0-9a-f]{64}$/u;

type SignerAsked = InviteSpecs['signer'] & { readonly address: string; readonly role: SignerRole };

type Asked =
  | { readonly kind: 'employee'; readonly spec: InviteSpecs['employee'] }
  | { readonly kind: 'vendor'; readonly spec: InviteSpecs['vendor'] }
  | { readonly kind: 'signer'; readonly spec: SignerAsked };

/**
 * The vaults the page invites a signer on: undefined for every vault, or up to four addresses separated by commas, none
 * named twice. Any other list is refused, so it is never read as other rights.
 */
const vaultsAskedOf = (listed: string | undefined): readonly Hex[] | Words | undefined => {
  if (listed === undefined) return undefined;
  const vaults = listed.split(',').map((v) => v.trim().toLowerCase());
  if (
    vaults.length > RIGHTS_VAULT_PLACES ||
    vaults.some((v) => !HEX64.test(v)) ||
    new Set(vaults).size !== vaults.length
  )
    return why('not-vaults');
  return vaults as Hex[];
};

/** An employee's invitation, read field by field, or why it is not one. */
function employeeAskedOf(
  f: ActIntent['fields'],
  name: string,
  email: string | null,
  opt: (k: string) => string | undefined,
  registry: AssetRegistry
): Asked | Words {
  const asset = f['asset'];
  if (asset === undefined || !HEX64.test(asset) || registry.find(asset as AssetId) === null) return why('not-an-asset');
  if (f['amount'] === undefined || BigInt(f['amount']) <= 0n) return why('no-pay');
  const classification = EMPLOYEE_CLASSIFICATIONS.find((c) => c === f['classification']);
  if (classification === undefined) return why('no-classification');
  if (opt('startDate') === undefined) return why('no-start');
  return {
    kind: 'employee',
    spec: {
      name,
      email,
      title: f['title'] ?? '',
      asset: asset as AssetId,
      baseAmount: BigInt(f['amount']),
      startDate: f['startDate']!,
      classification,
      ...(opt('endDate') === undefined ? {} : { endDate: opt('endDate')! }),
      ...(opt('address') === undefined ? {} : { address: opt('address')! })
    }
  };
}

// The invitation the page asked for, read field by field, or why it is not one; the dates, the address and the terms
// are checked again where the invitation is made.
function askedOf(intent: ActIntent, network: NetworkName, registry: AssetRegistry): Asked | Words {
  const f = intent.fields;
  const name = f['personName'] ?? '';
  if (name.trim() === '') return why('no-name');
  const opt = (k: string): string | undefined => (f[k] === undefined || f[k] === '' ? undefined : f[k]);
  const email = opt('email') ?? null;
  switch (f['kind']) {
    case 'employee': {
      return employeeAskedOf(f, name, email, opt, registry);
    }
    case 'vendor': {
      let terms: VendorTerms;
      if (f['terms'] === 'one-off') terms = { kind: 'one-off' };
      else if (f['terms'] === 'monthly') {
        const asset = f['termsAsset'];
        if (asset === undefined || !HEX64.test(asset) || registry.find(asset as AssetId) === null)
          return why('not-an-asset');
        if (f['termsAmount'] === undefined || BigInt(f['termsAmount']) <= 0n) return why('no-pay');
        terms = { kind: 'monthly', asset: asset as AssetId, amount: BigInt(f['termsAmount']) };
      } else return why('no-terms');
      if (opt('startDate') === undefined) return why('no-start');
      return {
        kind: 'vendor',
        spec: {
          name,
          email,
          startDate: f['startDate']!,
          terms,
          network,
          ...(opt('endDate') === undefined ? {} : { endDate: opt('endDate')! }),
          ...(opt('address') === undefined ? {} : { address: opt('address')! })
        }
      };
    }
    case 'signer': {
      const role = f['role'];
      if (!isSignerRole(role)) return why('no-role');
      const address = opt('address');
      if (address === undefined) return why('signer-by-address');
      const vaults = vaultsAskedOf(opt('vaults'));
      if (vaults !== undefined && 'key' in vaults) return vaults;
      /* A scope the page names must be exactly the rights the role gives on the vaults named, or on every vault. */
      if (opt('scope') !== undefined && f['scope']!.toLowerCase() !== scopeOfRole(role, vaults))
        return why('wider-scope');
      /* "0", like none, keeps the threshold in force; anything else is the approvals needed once the seat is taken. */
      const threshold = opt('threshold') === '0' ? undefined : opt('threshold');
      if (threshold !== undefined && invitationThresholdRefusal(threshold) !== null) return why('not-a-threshold');
      return {
        kind: 'signer',
        spec: {
          name,
          role,
          person: 'by-address',
          address: address.trim(),
          ...(vaults === undefined ? {} : { vaults }),
          ...(threshold === undefined ? {} : { threshold })
        }
      };
    }
    case 'super-admin':
      return why('super-admin');
    default:
      return why('not-a-kind');
  }
}

/**
 * This wallet's seat in the form an invitation needs, with the inviter record the invitee's wallet checks.
 * @throws StepRefused, in the calling action's `words`, when the saved keys keep no opening for the seat
 */
export async function invitingSeatOf(
  ctx: StepContext,
  r: CompanyReach,
  words: (key: string) => Words = why
): Promise<InvitingSeat> {
  if (r.seat.opening === undefined) throw new StepRefused(words('no-opening'));
  const directory = r.judges.directoryHereFor(r.accountId, r.label, r.account, r.companyKeys, r.roster);
  const held = await seatHereIn(directory, r.seat.signingSecret);
  const signingKey = signingPublicKeyOf(r.seat.signingSecret).toLowerCase();
  return {
    signingSecret: r.seat.signingSecret,
    entered: enteredFor(r),
    ...(held === null
      ? {}
      : {
          held: {
            role: held.role,
            retired: held.retired !== null && held.retired !== undefined,
            rights: held.rights ?? NO_VAULT_COUNTED
          }
        }),
    committeeKey: committeeKeyFor(ctx.held.identity, r.label) as { tag: string; value: string },
    statement: signDirectoryEntry(ctx.held.identity, r.label, r.account, fromHex(r.companyKey), signingKey, r.leaf),
    opening: r.seat.opening
  };
}

/**
 * Which of `vaults` the company's account has not adopted. None when `vaults` is undefined, which means every vault.
 */
export const vaultsNotAdopted = (
  adopted: readonly string[],
  vaults: readonly string[] | undefined
): readonly string[] => {
  if (vaults === undefined) return [];
  const held = new Set(adopted.map((v) => String(v).toLowerCase()));
  return vaults.filter((v) => !held.has(v.toLowerCase()));
};

/**
 * Refuses a seat on a vault that the company's account on the chain does not hold, as this wallet reads it: the seat
 * could never act there.
 */
const refuseVaultsNotAdopted = async (r: CompanyReach, vaults: readonly Hex[] | undefined): Promise<void> => {
  const missing = vaultsNotAdopted((await r.holders()).adoptedVaults, vaults);
  if (missing.length > 0) throw new StepRefused(why('vault-not-adopted', { vaults: missing.join(', ') }));
};

/**
 * Refuses, before anything is kept, signed or raised, a threshold the chain would refuse with the new seat counted, or
 * one that would leave a vault with fewer signers who may approve its runs than they need.
 */
export const refuseASeatThresholdInTheWallet = async (
  r: CompanyReach,
  rights: SeatRights,
  threshold: number
): Promise<void> => {
  const [roster, held] = await Promise.all([approversHere(r, () => runsOutrunHere(r)), r.holders()]);
  const no = seatThresholdRefusal(
    roster,
    { seats: held.seats.length },
    { kind: 'seatAndThreshold', rights, threshold }
  );
  if (no !== null) throw new StepRefused(why('threshold-refused', { says: refusalSaid(no) }));
};

// Tells the page how many approvals the seat's proposal has and needs, read from the chain. It tells nothing when they
// cannot be read, so the page never shows a number nobody read.
const tellTheBar = async (ctx: StepContext, r: CompanyReach, offered: unknown): Promise<void> => {
  const proposal = fieldOf(fieldOf(fieldOf(offered, 'invited'), 'terms'), 'proposal');
  if (typeof proposal !== 'string') return;
  const chainId = proposal.toLowerCase();
  try {
    const round = (
      await r.builder.roundsOnChain({ account: r.account, indexer: r.chain.indexer, chainIds: [chainId] })
    )[chainId];
    if (round === undefined || (round.held !== 'open' && round.held !== 'cleared')) return;
    const held = await r.holders();
    ctx.tell({ approvals: round.approvals, needed: Math.max(round.needed ?? 0, held.approvals, held.seatBar) });
  } catch {
    /*
     * The invitation exists and its proposal is raised, so a failed read of its approvals is never reported as a
     * refusal.
     */
  }
};

// Pressing again under a token already used must ask for the same thing as the first press. That is checked before
// anything is signed, against the offer kept in the saved keys and the offer filed under the token.
const notTheFirstAsk = (no: string): StepRefused =>
  new StepRefused(why('not-made', { says: said(new InvitationNotMade(no)) }));
const notEntered = (e: FiledNotEntered): StepRefused => new StepRefused(why('filed-not-entered', { says: e.why }));

/**
 * Handles a press under a token whose offer is already filed. It goes on only if it asks for the same thing as the
 * first press.
 */
async function filedAlreadyGoesOn(
  ctx: StepContext,
  r: CompanyReach,
  asked: Asked,
  token: Hex,
  kept: KeptSeatInvitation | undefined,
  filedAlready: Answered,
  linkShown: () => void
): Promise<void> {
  const opened = openTheFiledOffer(
    fieldOf(filedAlready.body, 'offer'),
    token,
    r.accountId,
    asked.kind,
    asked.spec,
    kept === undefined ? {} : { kept }
  );
  if ('refused' in opened) throw notTheFirstAsk(opened.refused);
  /* If the first press filed an employee's or a vendor's record but did not enter it, it is entered now. */
  if (asked.kind !== 'signer') {
    let no: string | null;
    try {
      no = await filedRecordEnteredHere(
        withCompanyKeys({ id: r.accountId }, r.companyKeys),
        asked.kind,
        opened.filed,
        asked.spec,
        { signingSecret: r.seat.signingSecret, entered: enteredFor(r) },
        {
          records: (recordsAsked) => r.stepView.current().records(recordsAsked),
          newest: (names) => r.stepView.current().newest(names)
        }
      );
    } catch (e) {
      if (e instanceof FiledNotEntered) throw notEntered(e);
      throw e;
    }
    if (no !== null) throw notTheFirstAsk(no);
  }
  ctx.tell({ state: INVITE_STATE.alreadyFiled });
  linkShown();
  if (asked.kind === 'signer') await tellTheBar(ctx, r, opened.filed.offer.for);
}

/**
 * The action that invites an employee, a vendor or a signer from this wallet's seat on the company.
 * @param own a token this wallet already made for a signer's invitation, which it goes on under; a page never gives one
 */
export function inviteAction(reach: InviteReach, own?: { readonly token: Hex }): ActionDefinition {
  const network = reach.network ?? (NETWORK as NetworkName);
  const registry = reach.assets ?? theAssets;
  return Object.freeze({
    headline: 'act.invite.headline',
    shown: async (intent: ActIntent): Promise<readonly ShownLine[]> => {
      const f = intent.fields;
      const page = (key: string, values: Readonly<Record<string, string>>): ShownLine => ({
        key: `act.invite.shown.${key}`,
        values,
        from: 'page'
      });
      const kind = f['kind'] ?? '';
      const details: ShownLine[] = [
        page('kind', { kind }),
        page('name', { name: f['personName'] ?? '' }),
        ...(['email', 'title', 'startDate', 'endDate', 'classification', 'address', 'role', 'terms'] as const)
          .filter((k) => f[k] !== undefined && f[k] !== '')
          .map((k) => page(k, { [k]: f[k]! })),
        ...(f['amount'] === undefined ? [] : [page('amount', { amount: f['amount'], asset: f['asset'] ?? '' })]),
        ...(f['termsAmount'] === undefined
          ? []
          : [page('terms-amount', { amount: f['termsAmount'], asset: f['termsAsset'] ?? '' })])
      ];
      const threshold =
        f['threshold'] === undefined || f['threshold'] === '' || f['threshold'] === '0' ? null : f['threshold'];
      const vaults = f['vaults'] === undefined || f['vaults'] === '' ? null : f['vaults'];
      const signer: ShownLine[] =
        kind !== 'signer'
          ? []
          : [
              ...(vaults === null ? [] : [page('vaults', { vaults })]),
              ...(f['scope'] !== undefined
                ? [page('scope', { scope: f['scope'] })]
                : vaults === null
                  ? [{ key: 'act.invite.shown.every-vault', from: 'action' as const }]
                  : []),
              ...(threshold === null ? [] : [page('threshold', { threshold })]),
              { key: 'act.invite.shown.signer-checks', from: 'action' },
              { key: 'act.invite.shown.kept', from: 'action' },
              { key: 'act.invite.shown.raise', from: 'action' }
            ];
      return [
        ...details,
        ...signer,
        { key: 'act.invite.shown.sealed', from: 'action' },
        ...upkeepShown(),
        { key: 'act.invite.shown.nothing-else', from: 'action' }
      ];
    },
    checks: [
      { key: 'act.invite.check.seat' },
      { key: 'act.invite.check.sealed' },
      { key: 'act.invite.check.signer' },
      UPKEEP_CHECK
    ],
    check: async (intent) => {
      if (intent.fields['record'] === undefined) return why('not-a-company');
      const paid = intent.fields['kind'] === 'employee' || intent.fields['kind'] === 'vendor';
      if (paid && !HEX64.test(intent.fields['token'] ?? '')) return why('not-a-token');
      const asked = askedOf(intent, network, registry);
      return 'key' in asked ? asked : null;
    },
    steps: (intent) => {
      const read = keptReach(
        reach.reachFor ?? ((c: StepContext) => companyReachFor(c, reach.chain(), reach.builder(), (k) => why(k)))
      );
      const seat: ActionStep = {
        title: { key: 'act.invite.step.seat' },
        run: async (ctx) => {
          await read.at(ctx);
        }
      };
      const upkeep = upkeepSteps({ reach: read.at, renew: read.renew }, {});
      const invite: ActionStep = {
        title: { key: intent.fields['kind'] === 'signer' ? 'act.invite.step.invite-signer' : 'act.invite.step.invite' },
        run: async (ctx) => {
          const r = await read.at(ctx);
          const asked = askedOf(intent, network, registry);
          if ('key' in asked) throw new StepRefused(asked);
          if (ctx.keyring === null) throw new StepRefused(why('no-saved-keys'));
          const writes = writesOfTheStep(r);
          const vendors = () =>
            readVendorsWithKeys({ id: r.accountId, label: r.label }, r.companyKeys, {
              view: listsOfTheStep(r),
              directory: r.judges.directoryHereFor(r.accountId, r.label, r.account, r.companyKeys, r.roster),
              network,
              claimRefusal: signedClaimRefusal
            });
          const given = asked.kind === 'signer' ? (own?.token ?? null) : (intent.fields['token']!.toLowerCase() as Hex);
          const found = await keptInvitationFor(ctx, r, reach.now(), asked, given);
          if ('refused' in found) throw notTheFirstAsk(found.refused);
          const { kept, token } = found;
          watchFor(token);
          const id = invitationIdOf(token);
          const linkShown = (): void => {
            if (asked.kind === 'signer')
              ctx.show({
                key: 'act.invite.over.link',
                values: { name: asked.spec.name, link: invitationLink(ctx.asker.origin, token) }
              });
          };
          if (kept !== undefined) {
            const no = firstAskRefusal(kept.offer.offer.for, asked.kind, asked.spec);
            if (no !== null) throw notTheFirstAsk(no);
          }
          const filedAlready = await ctx.invitations.offer(id);
          if (filedAlready.status === 200) {
            await filedAlreadyGoesOn(ctx, r, asked, token, kept, filedAlready, linkShown);
            return;
          }
          if (filedAlready.status === 410) throw notTheFirstAsk(INVITATION_UNDER_THIS_LINK_CLOSED);
          if (filedAlready.status !== 404)
            throw new StepRefused(why('offer-not-read', { status: filedAlready.status }));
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
          const inviting = await invitingSeatOf(ctx, r);
          const handed: Handed = { over: false };
          try {
            if (asked.kind === 'employee') {
              await inviteHere(company, inviting, 'employee', asked.spec, ctx.asker.origin, writes, undefined, {
                token
              });
            } else if (asked.kind === 'vendor') {
              await inviteHere(
                company,
                inviting,
                'vendor',
                asked.spec,
                ctx.asker.origin,
                writes,
                { vendors },
                { token }
              );
            } else {
              await inviteASigner(ctx, r, reach, company, inviting, asked.spec, token, writes, handed);
            }
          } catch (e) {
            if (e instanceof StepRefused || e instanceof ActionStopped) throw e;
            if (e instanceof FiledNotEntered) throw notEntered(e);
            if (e instanceof InvitationRaisedNotFiled) {
              ctx.tell({ state: INVITE_STATE.raisedNotFiled });
              throw new StepRefused(why('raised-not-filed', { says: said(e) }));
            }
            if (e instanceof InvitationNotMade || e instanceof SeatMayNotInvite || e instanceof InvitationNotBound) {
              throw new StepRefused(why(handed.over ? 'may-be-sent' : 'not-made', { says: said(e) }));
            }
            if (e instanceof InvitationRefused) throw new StepRefused(why('not-filed', { says: said(e) }));
            throw new StepRefused(
              why(!handed.over || nothingWasSentBy(e) ? 'not-made' : 'may-be-sent', { says: said(e) })
            );
          }
          ctx.tell({ state: INVITE_STATE.filed });
          linkShown();
          if (asked.kind === 'signer')
            await tellTheBar(ctx, r, ctx.keyring.open().read().seatInvitationsKept?.[id]?.offer.offer.for);
        }
      };
      return [upkeep.first, seat, invite, upkeep.last];
    }
  } satisfies ActionDefinition);
}

/**
 * Finds the invitation a press goes on with, and its token. A signer's press takes up one still open for the same
 * company and address, so it never starts a second. Otherwise it uses the token given, or a new one.
 */
async function keptInvitationFor(
  ctx: StepContext,
  r: CompanyReach,
  now: number,
  asked: Asked,
  given: Hex | null
): Promise<{ readonly kept: KeptSeatInvitation | undefined; readonly token: Hex } | { readonly refused: string }> {
  const keyring = ctx.keyring!;
  const byToken = given === null ? undefined : keyring.open().read().seatInvitationsKept?.[invitationIdOf(given)];
  if (asked.kind !== 'signer') return { kept: byToken, token: given ?? newInvitationToken() };
  if (given !== null && byToken !== undefined) return { kept: byToken, token: given };
  const stillOpen = async (x: KeptSeatInvitation): Promise<boolean> => {
    const answer = await ctx.invitations.offer(x.id);
    if (answer.status === 410) return false;
    if (answer.status !== 200 && answer.status !== 404)
      throw new StepRefused(why('offer-not-read', { status: answer.status }));
    const forWhom = x.offer.offer.for;
    const proposal = forWhom.kind === 'signer' ? String(forWhom.invited.terms.proposal ?? '').toLowerCase() : '';
    if (proposal === '') return true;
    try {
      const round = (
        await r.builder.roundsOnChain({ account: r.account, indexer: r.chain.indexer, chainIds: [proposal] })
      )[proposal];
      return round?.held !== 'closed';
    } catch (e) {
      throw new StepRefused(
        why('not-made', {
          says: `the chain could not be read for the proposal kept for this address (${said(e)}): press again`
        })
      );
    }
  };
  const found = await keptSeatInvitationForAddress(
    keyring.open().read(),
    r.accountId,
    asked.spec.address,
    now,
    stillOpen
  );
  if (found.passedOver.length > 0) await keyring.keep((k) => withoutSeatInvitationsKept(k, found.passedOver));
  if (found.refused !== null) return { refused: found.refused };
  if (found.kept === null) return { kept: undefined, token: given ?? newInvitationToken() };
  return { kept: found.kept, token: found.kept.token };
}

/**
 * Invites a signer at the private address the page gave. It refuses an address this wallet holds, and rights wider than
 * this seat's. The invitation is kept in the saved keys before its proposal is raised.
 */
async function inviteASigner(
  ctx: StepContext,
  r: CompanyReach,
  reach: InviteReach,
  company: InvitingCompany,
  inviting: InvitingSeat,
  spec: SignerAsked,
  token: Hex,
  writes: CompanyWrites,
  handed: Handed
): Promise<void> {
  const network = reach.network ?? (NETWORK as NetworkName);
  if (holdsTheCoinKeyOf(ctx.held.identity, network, spec.address)) throw new StepRefused(why('own-address'));
  const commitments = await reach.commitments();
  /* Refused here before the invitation is kept or signed. The raise checks the same rule again (`invitationByAddressRefusal`). */
  if (vaultsOfferedRefusal(inviting.held?.rights ?? NO_VAULT_COUNTED, spec.vaults) !== null)
    throw new StepRefused(why('wider-scope'));
  await refuseVaultsNotAdopted(r, spec.vaults);
  if (spec.threshold !== undefined) {
    await refuseASeatThresholdInTheWallet(
      r,
      invitedSeatRightsOf(spec, scopeOfRole(spec.role, spec.vaults)),
      Number(spec.threshold)
    );
  }
  const keep = async (kept: KeptSeatInvitation): Promise<void> => {
    if (ctx.keyring === null) throw new StepRefused(why('no-saved-keys'));
    await ctx.keyring.keep((k) => withSeatInvitationKept(k, kept, reach.now()));
    ctx.tell({ state: INVITE_STATE.kept });
  };
  const doors = {
    ...governanceDoorsFor(r, (ms) => reach.pause(ms, ctx.signal), handed, {
      ...(reach.waitMs === undefined ? {} : { waitMs: reach.waitMs }),
      ...(reach.everyMs === undefined ? {} : { everyMs: reach.everyMs })
    }),
    anchorDirectory: anchorDirectoryDoorIn(r, handed)
  };
  const resume = ctx.keyring?.open().read().seatInvitationsKept?.[invitationIdOf(token)];
  const opts: InviteOptions = { token, ...(resume === undefined ? {} : { resume }) };
  await inviteHere(
    company,
    inviting,
    'signer',
    spec,
    ctx.asker.origin,
    writes,
    signerByAddressDoorsOf(doors, r.companyKeys, network, commitments, keep, chainTimeOf(r)),
    opts
  );
}
