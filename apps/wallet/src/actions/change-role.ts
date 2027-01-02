/**
 * Changes a signer's role in two presses of the same wallet. The first removes the seat. Once that is carried out, the
 * second invites the person by address at the new role, on the vaults the seat held. The chain says which is next.
 */
import { NETWORK } from 'midnight-identity/network';
import type { ActIntent } from 'midnight-identity/profile/request';
import { checkShieldedAddress } from 'midnight-identity/wallet/address-shape';
import type { Hex } from 'vaults-core/core/crypto.js';
import { newInvitationToken } from 'vaults-core/core/invitation.js';
import { isSignerRole } from 'vaults-core/core/roles.js';
import type { SeatRights } from 'vaults-core/core/vault-approvers.js';
import { refusalSaid, removalThresholdRefusal } from 'vaults-core/core/vault-approvers.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { HEX64 } from 'vaults-core/midnight/directory-change-shape.js';
import type { NetworkName } from 'vaults-core/midnight/network.js';
import type { DirectorySeat } from 'vaults-core/midnight/seat-directory.js';
import { roleChangeKeyOf, withRoleChangeDone, withRoleChangeKept } from 'vaults-web-shared/keyring-blob.js';
import {
  addressTieOf,
  keptRoleChangeRefusal,
  roleAskedRefusal,
  roleChangeStageOf
} from 'vaults-web-shared/role-change-on-device.js';

import { watchFor } from '../keyring/nothing-secret-crosses.js';
import { type CompanyReach, companyReachFor, keptReach } from './company-reach.js';
import {
  type ActionDefinition,
  type ActionStep,
  codeOfError,
  type ShownLine,
  type StepContext,
  StepRefused,
  type Words
} from './definition.js';
import type { Handed } from './hand-over-in-the-wallet.js';
import { inviteAction, type InviteReach, vaultsNotAdopted } from './invite.js';
import { finishTheRemoval } from './removal-finished-here.js';
import {
  type RemovalWithin,
  REMOVE_SIGNER_STATE,
  removeSignerAction,
  type RemoveSignerReach
} from './remove-signer.js';
import { rosterForARemovalHere } from './roster-for-a-removal.js';
import { ActionStopped } from './run.js';

/** What changing a role reaches: what the removal and the invitation each reach. */
export type ChangeRoleReach = RemoveSignerReach & InviteReach;

const why = (key: string, values?: Readonly<Record<string, string | number>>): Words => ({
  key: `act.change-role.why.${key}`,
  ...(values === undefined ? {} : { values })
});

/** What the page asked: the company, the seat, the new role, the address of the wallet that holds the seat, and the person's name. */
interface Asked {
  readonly record: string;
  readonly company: string;
  readonly account: string;
  readonly leaf: string;
  readonly role: string;
  readonly address: string;
  readonly name: string;
}

/** The page's ask, with every field the removal and the invitation are given, or why it is not a change of role. */
const askedOf = (intent: ActIntent): Asked | Words => {
  const f = intent.fields;
  const { record, company, account } = f;
  if (record === undefined || company === undefined || account === undefined) return why('not-a-company');
  const leaf = (f['leaf'] ?? '').toLowerCase();
  const address = (f['address'] ?? '').trim();
  const name = (f['personName'] ?? '').trim();
  if (!HEX64.test(leaf) || address === '' || name === '') return why('not-a-change-of-role');
  return { record, company, account, leaf, role: f['role'] ?? '', address, name };
};

/** The coin key of the address given, or why it is not an address on this network. */
const coinOf = (address: string, network: NetworkName): string | Words => {
  try {
    return String(checkShieldedAddress(address, network).coinPublicKey).toLowerCase();
  } catch {
    return why('not-an-address');
  }
};

/**
 * The removal's own intent, keeping the approvals in force: a change of role asks for no other number of approvals.
 * `becomes` names the removal as the first half of a change to that role, for the signers who approve it.
 */
const removalIntent = (intent: ActIntent, a: Asked): ActIntent => ({
  ...intent,
  name: 'remove-signer',
  fields: { record: a.record, company: a.company, account: a.account, leaf: a.leaf, threshold: '0', becomes: a.role }
});

/** The invitation's own intent: a signer invited by address at the new role, on `vaults`, or on every vault when none are given. */
const invitationIntent = (intent: ActIntent, a: Asked, vaults?: readonly string[]): ActIntent => ({
  ...intent,
  name: 'invite',
  fields: {
    record: a.record,
    company: a.company,
    account: a.account,
    kind: 'signer',
    role: a.role,
    address: a.address,
    personName: a.name,
    ...(vaults === undefined ? {} : { vaults: vaults.join(',') })
  }
});

/**
 * The vaults a seat held, from its rights in the company's directory. Undefined means every vault. Null means this
 * device holds no entry or no rights for the seat, which must never be read as every vault.
 */
const vaultsHeldBy = (seat: Pick<DirectorySeat, 'rights'> | undefined): readonly string[] | undefined | null => {
  const rights: SeatRights | undefined = seat?.rights;
  if (rights === undefined) return null;
  return rights.every === true || rights.everyVault ? undefined : rights.onVaults.map((v) => v.toLowerCase());
};

/** What the second press acts on: the kept token and the vaults the seat held. */
interface InviteDecided {
  readonly token: Hex;
  readonly vaults: readonly string[] | undefined;
}

/** The act a role change runs next: the seat's removal, or the person's invitation at the new role. */
type Stage = 'remove' | 'invite';

/**
 * The next act. A removal carries what the person confirms and what follows their yes. An invitation carries its token
 * and vaults, and whether the removal must be finished first.
 */
type NextAct =
  | { readonly stage: 'remove'; readonly change: RemovalWithin }
  | { readonly stage: 'invite'; readonly unfinished: boolean; readonly invite: InviteDecided };

/** What the removal does beyond the seat, shown before the change and confirmed before the removal is raised. */
const REMOVAL_DOES: readonly Words[] = [
  { key: 'act.remove-signer.shown.retirement' },
  { key: 'act.remove-signer.shown.other-changes' },
  { key: 'act.remove-signer.shown.open-runs' },
  { key: 'act.remove-signer.shown.checks' },
  { key: 'act.remove-signer.shown.vault-secrets' }
];

/**
 * Decides the next act, or refuses. The window may ask only once in an act, so the removal's own step asks about both
 * acts together. A seat whose vaults this device cannot name is never removed.
 */
async function nextActHere(
  ctx: StepContext,
  r: CompanyReach,
  intent: ActIntent,
  a: Asked,
  reach: ChangeRoleReach
): Promise<NextAct> {
  const [here, held] = await Promise.all([
    r.judges.directoryHereFor(r.accountId, r.label, r.account, r.companyKeys, r.roster)(),
    r.holders()
  ]);
  const at = roleChangeStageOf(here.dir.seats, held.seats, a.leaf);
  /* When the chain carried the removal out but nobody finished it, this press finishes it and then invites. */
  const unfinished = at === 'finish-removal';
  const stage = unfinished ? 'invite' : at;
  ctx.tell({ stage });
  if (stage === 'removal-under-way') throw new StepRefused(why('removal-under-way', { leaf: a.leaf }));
  const seat = here.dir.seats.find((x) => x.seat.toLowerCase() === a.leaf);
  const refused = roleAskedRefusal(a.role, stage === 'remove' ? seat?.role : undefined);
  if (refused !== null) throw new StepRefused(why('refused', { says: `${refusalSaid(refused)}.` }));
  const role = a.role;
  /* roleAskedRefusal refuses every role that is not a signer's, so this only narrows the type. */
  if (!isSignerRole(role)) throw new StepRefused(why('not-a-change-of-role'));
  const coin = coinOf(a.address, reach.network ?? (NETWORK as NetworkName));
  if (typeof coin !== 'string') throw new StepRefused(coin);
  if (ctx.keyring === null) throw new StepRefused(why('no-saved-keys'));
  const vaults = vaultsHeldBy(seat);
  if (vaults === null) throw new StepRefused(why('rights-unread', { leaf: a.leaf }));
  const retired = vaultsNotAdopted(held.adoptedVaults, vaults);
  if (retired.length > 0) {
    throw new StepRefused(
      why(stage === 'invite' ? 'vaults-retired' : 'vaults-retired-first', { leaf: a.leaf, vaults: retired.join(', ') })
    );
  }
  if (stage === 'invite') {
    const savedKeys = ctx.keyring.open().read();
    const token = savedKeys.roleChangesKept?.[roleChangeKeyOf(r.accountId, a.leaf)]?.token ?? null;
    const kept = keptRoleChangeRefusal(savedKeys, r.accountId, a.leaf, coin, role);
    if (kept !== null || token === null) throw new StepRefused(why(kept ?? 'not-started-here', { leaf: a.leaf }));
    await ctx.confirm([
      { key: 'act.change-role.confirm.invite', values: { leaf: a.leaf, role, name: a.name, address: a.address } },
      vaults === undefined
        ? { key: 'act.change-role.confirm.every-vault' }
        : { key: 'act.change-role.confirm.vaults', values: { vaults: vaults.join(', ') } },
      ...(unfinished
        ? [
            { key: 'act.remove-signer.confirm.finishing', values: { leaf: a.leaf } },
            { key: 'act.remove-signer.shown.vault-secrets' }
          ]
        : [])
    ]);
    const no = await inviteAction(reach, { token }).check(invitationIntent(intent, a, vaults), ctx.held);
    if (no !== null) throw new StepRefused(no);
    return { stage, unfinished, invite: { token, vaults } };
  }
  const fewer = removalThresholdRefusal(
    { seats: held.seats, approvals: held.approvals, policyBar: held.policyBar },
    a.leaf as Hex,
    0
  );
  if (fewer !== null) throw new StepRefused(why('fewer-approvals-first'));
  const roster = await rosterForARemovalHere(r, a.leaf);
  const tie = addressTieOf(
    roster.signers.find((x) => String(x.leafCommitment ?? '').toLowerCase() === a.leaf)?.coinPublicKey,
    coin
  );
  if (tie !== 'tied' && tie !== 'untied') throw new StepRefused(why('refused', { says: `${refusalSaid(tie)}.` }));
  const no = await removeSignerAction(reach).check(removalIntent(intent, a), ctx.held);
  if (no !== null) throw new StepRefused(no);
  const lines: readonly Words[] = [
    { key: 'act.change-role.confirm.remove', values: { leaf: a.leaf, role, name: a.name, address: a.address } },
    ...(tie === 'untied' ? [{ key: 'act.change-role.confirm.address-untied', values: { address: a.address } }] : []),
    ...REMOVAL_DOES
  ];
  const confirmed = async (asking: StepContext): Promise<void> => {
    if (asking.keyring === null) throw new StepRefused(why('no-saved-keys'));
    /* The link's token is made here and kept in the saved keys alone: the page never holds it. */
    const token = newInvitationToken();
    watchFor(token);
    await asking.keyring.keep((k) => withRoleChangeKept(k, r.accountId, a.leaf, coin, role, token));
  };
  return { stage: 'remove', change: { lines: () => lines, confirmed } };
}

/**
 * Wraps a step so it runs only when its act is the one decided on. Otherwise a removal step ends as not needed, because
 * the removal is already done, and an invitation step as not run, because it waits for the second press.
 */
const atStage = (
  stage: Stage,
  decided: () => Stage | null,
  step: ActionStep,
  current: () => ActionStep = () => step
): ActionStep => ({
  title: step.title,
  run: async (ctx) => {
    if (decided() === stage) return current().run(ctx);
    return stage === 'invite' ? 'not-run' : 'not-needed';
  }
});

/** A step of the removal that, as it tells the removal carried out, says that a second press sends the invitation. */
const sayingToPressAgain = (step: ActionStep): ActionStep => ({
  title: step.title,
  run: (ctx) =>
    step.run({
      ...ctx,
      tell: (outcome) => {
        if (outcome['state'] === REMOVE_SIGNER_STATE.carried) ctx.show({ key: 'act.change-role.end.press-again' });
        ctx.tell(outcome);
      }
    })
});

/**
 * Changes a signer's role, as the Roles page asks: removes the seat while the chain holds it, then invites the person.
 * It lists the steps of both acts, and only those of the act decided on run.
 */
export function changeRoleAction(reach: ChangeRoleReach): ActionDefinition {
  return Object.freeze({
    headline: 'act.change-role.headline',
    shown: async (intent: ActIntent): Promise<readonly ShownLine[]> => [
      { key: 'act.change-role.shown.seat', values: { leaf: intent.fields['leaf'] ?? '' }, from: 'page' },
      { key: 'act.change-role.shown.role', values: { role: intent.fields['role'] ?? '' }, from: 'page' },
      {
        key: 'act.change-role.shown.address',
        values: { address: intent.fields['address'] ?? '', name: intent.fields['personName'] ?? '' },
        from: 'page'
      },
      { key: 'act.change-role.shown.two-acts', from: 'action' },
      ...REMOVAL_DOES.map((w): ShownLine => ({ ...w, from: 'action' })),
      { key: 'act.change-role.shown.nothing-else', from: 'action' }
    ],
    checks: [
      { key: 'act.change-role.check.stage' },
      { key: 'act.change-role.check.role' },
      { key: 'act.change-role.check.address' }
    ],
    check: async (intent: ActIntent) => {
      const a = askedOf(intent);
      return 'key' in a ? a : null;
    },
    steps: (intent: ActIntent): readonly ActionStep[] => {
      const read = keptReach(
        reach.reachFor ?? ((c: StepContext) => companyReachFor(c, reach.chain(), reach.builder(), (k) => why(k)))
      );
      const a = askedOf(intent);
      let stage: Stage | null = null;
      let change: RemovalWithin | null = null;
      const within: RemovalWithin = {
        lines: () => change?.lines() ?? [],
        confirmed: async (ctx) => change?.confirmed(ctx)
      };
      let accountId = '';
      let unfinished = false;
      /* The invitation's steps, made again once the second press knows the token and vaults it invites under. */
      let inviting: readonly ActionStep[] = 'key' in a ? [] : inviteAction(reach).steps(invitationIntent(intent, a));
      const decide: ActionStep = {
        title: { key: 'act.change-role.step.decide' },
        run: async (ctx) => {
          if ('key' in a) throw new StepRefused(a);
          const r = await read.at(ctx);
          const next = await nextActHere(ctx, r, intent, a, reach);
          stage = next.stage;
          if (next.stage === 'remove') change = next.change;
          else {
            unfinished = next.unfinished;
            inviting = inviteAction(reach, { token: next.invite.token }).steps(
              invitationIntent(intent, a, next.invite.vaults)
            );
          }
          accountId = r.accountId;
        }
      };
      if ('key' in a) return [decide];
      const decided = (): Stage | null => stage;
      const finish: ActionStep = {
        title: { key: 'act.change-role.step.finish' },
        run: async (ctx) => {
          if (!unfinished) return 'not-needed';
          const handed: Handed = { over: false };
          try {
            return await finishTheRemoval(ctx, read, reach, a.leaf as Hex, handed);
          } catch (e) {
            if (e instanceof StepRefused || e instanceof ActionStopped) throw e;
            throw new StepRefused(why('removal-not-finished', { says: messageOf(e) }), codeOfError(e));
          }
        }
      };
      const done: ActionStep = {
        title: { key: 'act.change-role.step.done' },
        run: async (ctx) => {
          if (stage !== 'invite') return 'not-run';
          if (ctx.keyring !== null) await ctx.keyring.keep((k) => withRoleChangeDone(k, accountId, a.leaf));
          return 'done';
        }
      };
      return [
        decide,
        ...removeSignerAction(reach, within)
          .steps(removalIntent(intent, a))
          .map((s) => atStage('remove', decided, sayingToPressAgain(s))),
        finish,
        ...inviting.map((s, i) => atStage('invite', decided, s, () => inviting[i] ?? s)),
        done
      ];
    }
  } satisfies ActionDefinition);
}

/** What dropping a kept role change was asked for: the company and the seat whose kept change goes. */
const dropAskedOf = (intent: ActIntent): { readonly accountId: string; readonly leaf: string } | Words => {
  const { record } = intent.fields;
  const leaf = (intent.fields['leaf'] ?? '').toLowerCase();
  if (record === undefined || intent.fields['company'] === undefined || intent.fields['account'] === undefined)
    return why('not-a-company');
  return HEX64.test(leaf) ? { accountId: record, leaf } : why('not-a-seat');
};

/**
 * Takes the role change the first press kept for one seat out of the saved keys. It sends nothing: a removal already
 * raised stays raised. Tells `dropped`, or `not-kept` when there was none.
 */
export function dropRoleChangeAction(): ActionDefinition {
  return Object.freeze({
    headline: 'act.drop-role-change.headline',
    shown: async (intent: ActIntent): Promise<readonly ShownLine[]> => [
      { key: 'act.drop-role-change.shown.seat', values: { leaf: intent.fields['leaf'] ?? '' }, from: 'page' },
      { key: 'act.drop-role-change.shown.nothing-sent', from: 'action' }
    ],
    checks: [{ key: 'act.drop-role-change.check.kept' }],
    check: async (intent: ActIntent) => {
      const a = dropAskedOf(intent);
      return 'key' in a ? a : null;
    },
    steps: (intent: ActIntent): readonly ActionStep[] => [
      {
        title: { key: 'act.drop-role-change.step.drop' },
        run: async (ctx) => {
          const a = dropAskedOf(intent);
          if ('key' in a) throw new StepRefused(a);
          if (ctx.keyring === null) throw new StepRefused(why('no-saved-keys'));
          if (ctx.keyring.open().read().roleChangesKept?.[roleChangeKeyOf(a.accountId, a.leaf)] === undefined) {
            ctx.tell({ state: 'not-kept' });
            return 'not-needed';
          }
          await ctx.confirm([{ key: 'act.drop-role-change.confirm.drop', values: { leaf: a.leaf } }]);
          await ctx.keyring.keep((k) => withRoleChangeDone(k, a.accountId, a.leaf));
          ctx.tell({ state: 'dropped' });
          return 'done';
        }
      }
    ]
  } satisfies ActionDefinition);
}
