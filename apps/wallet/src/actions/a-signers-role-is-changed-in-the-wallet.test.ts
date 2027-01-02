import { readFileSync } from 'node:fs';

import { addressFor } from 'midnight-identity';
import { identityFromSecret, newSecret } from 'midnight-identity/keys/derivation';
import { NETWORK } from 'midnight-identity/network';
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import type { AccountHoldersRead } from 'midnight-identity/profile/records-key';
import type { ActIntent } from 'midnight-identity/profile/request';
import { checkShieldedAddress } from 'midnight-identity/wallet/address-shape';
import type { DirectorySeat } from 'vaults-core/midnight/seat-directory.js';
import { standIn } from 'vaults-web-shared/vault-operation.test-support.js';
import type { DirectoryHere } from 'vaults-web-shared/vault-page-doors.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { HeldKeyring } from '../keyring/held-keyring.js';
import EN from '../locales/en.json' with { type: 'json' };
import { ActionStopped } from './action-run-shapes.js';
import { askedAsTheRunnerAsks } from './asked-as-the-runner-asks.test-support.js';
import type { CompanyReach } from './company-reach.js';
import { type StepContext, StepRefused } from './definition.js';
import type * as Invite from './invite.js';
import type * as Finished from './removal-finished-here.js';
import type * as Removal from './remove-signer.js';
import type { RemovalWithin } from './remove-signer.js';
import { stepOverItsCall } from './step-views.test-support.js';

/* Which act runs is read from the chain and the directory, and refused before either runs; the person is asked once, with
 * what the removal does. Both acts are stood in for here: each has its own tests. */
const t = vi.hoisted(() => ({
  ran: [] as { act: string; fields: Record<string, string>; token?: string }[],
  notFinished: null as Error | null,
  finishedAs: 'done' as 'done' | 'not-finished',
  carries: false
}));
vi.mock('./remove-signer.js', async (real) => ({
  ...(await real<typeof Removal>()),
  removeSignerAction: (_reach: unknown, within?: RemovalWithin) => ({
    check: async () => null,
    steps: (i: ActIntent) => [
      {
        title: { key: 'act.remove-signer.step.seat' },
        run: async (ctx: StepContext) => {
          await ctx.confirm([...within!.lines(), { key: 'act.remove-signer.confirm.removing' }]);
          await within!.confirmed(ctx);
        }
      },
      {
        title: { key: 'act.remove-signer.step.raise' },
        run: async () => {
          t.ran.push({ act: 'remove-signer', fields: { ...i.fields } });
        }
      },
      {
        title: { key: 'act.remove-signer.step.carry' },
        run: async (ctx: StepContext) => {
          if (t.carries) ctx.tell({ state: 'carried-out' });
          return 'needs-approvals';
        }
      }
    ]
  })
}));
vi.mock('./invite.js', async (real) => ({
  ...(await real<typeof Invite>()),
  inviteAction: (_reach: unknown, own?: { token: string }) => ({
    check: async () => null,
    steps: (i: ActIntent) => [
      {
        title: { key: 'act.invite.step.invite' },
        run: async () => {
          t.ran.push({ act: 'invite', fields: { ...i.fields }, ...(own === undefined ? {} : { token: own.token }) });
        }
      }
    ]
  })
}));
vi.mock('./removal-finished-here.js', async (real) => ({
  ...(await real<typeof Finished>()),
  finishTheRemoval: async (_ctx: unknown, _read: unknown, _reach: unknown, leaf: string) => {
    t.ran.push({ act: 'finish', fields: { leaf } });
    if (t.notFinished !== null) throw t.notFinished;
    return t.finishedAs;
  }
}));
const { changeRoleAction, dropRoleChangeAction } = await import('./change-role.js');

const REMOVAL_DOES = ['retirement', 'other-changes', 'open-runs', 'checks', 'vault-secrets'].map(
  (k) => `act.remove-signer.shown.${k}`
);
const WORDS: Readonly<Record<string, string>> = EN;
const LABEL = drawCompanyLabel();
const ACCOUNT = 'c0'.repeat(32);
const LEAF = 'a4'.repeat(32);
const OTHER = 'a1'.repeat(32);
const addressOf = (n: number): string =>
  addressFor(identityFromSecret(new Uint8Array(32).fill(n)).moneyAt(0).zswap, NETWORK).bech32;
const DEES = addressOf(4);
const coinOf = (address: string): string => String(checkShieldedAddress(address, NETWORK).coinPublicKey).toLowerCase();

/* The company as this wallet reads it: the seats the chain holds, the directory's entry for the seat, and the coin key the roster records for it. */
let company: {
  held: string[];
  role: DirectorySeat['role'];
  retired: DirectorySeat['retired'];
  coin: string | undefined;
  approvals?: number;
  rights?: DirectorySeat['rights'];
  entry?: boolean;
  adopted?: string[];
};
type Doors = Parameters<typeof changeRoleAction>[0];
const reachOf = () => ({
  accountId: 'acc_1',
  label: LABEL,
  account: ACCOUNT,
  companyKeys: {},
  roster: async () =>
    standIn<Awaited<ReturnType<CompanyReach['roster']>>>({
      id: 'acc_1',
      name: 'Acme',
      notBelieved: [],
      signers: [
        {
          id: 's4',
          name: 'Dee',
          status: 'active',
          leafCommitment: LEAF,
          ...(company.coin === undefined ? {} : { coinPublicKey: company.coin })
        }
      ]
    }),
  holders: async () =>
    standIn<AccountHoldersRead>({
      seats: company.held,
      committee: [],
      approvals: company.approvals ?? 1,
      seatBar: 1,
      policyBar: null,
      vaultThresholds: [],
      adoptedVaults: company.adopted ?? [],
      account: ACCOUNT
    }),
  judges: {
    directoryHereFor: () => async () =>
      standIn<DirectoryHere>({
        dir: {
          seats: [
            { seat: OTHER, role: 'admin', retired: null },
            ...(company.entry === false
              ? []
              : [
                  {
                    seat: LEAF,
                    role: company.role,
                    retired: company.retired,
                    ...(company.rights === undefined ? {} : { rights: company.rights })
                  }
                ])
          ]
        }
      })
  }
});
const reach = () =>
  standIn<Doors>({
    chain: () => standIn<ReturnType<Doors['chain']>>({}),
    builder: () => standIn<ReturnType<Doors['builder']>>({}),
    pause: async () => undefined,
    now: () => 0,
    commitments: async () => standIn<Awaited<ReturnType<Doors['commitments']>>>({}),
    reachFor: async () => standIn<CompanyReach>(reachOf()),
    afterCarried: async () => standIn<Awaited<ReturnType<NonNullable<Doors['afterCarried']>>>>({})
  });
const intentOf = (role: string, address = DEES): ActIntent =>
  standIn<ActIntent>({
    name: 'change-role',
    fields: { record: 'acc_1', company: LABEL, account: ACCOUNT, leaf: LEAF, role, address, personName: 'Dee' }
  });
/* The saved keys of the wallet pressing: what press 1 keeps, press 2 reads. */
type Saved = Parameters<Parameters<NonNullable<StepContext['keyring']>['keep']>[0]>[0];
let saved: Saved = { accounts: {} };
const keptToken = (): string => Object.values(saved.roleChangesKept ?? {})[0]!.token;
const runOf = async (i: ActIntent, answer: () => void = () => undefined) => {
  const told: Record<string, unknown>[] = [];
  const shown: string[] = [];
  const confirmed: (readonly { key: string }[])[] = [];
  const ctx = standIn<StepContext>({
    intent: i,
    show: (w: { key: string }) => {
      shown.push(w.key);
    },
    held: { identity: identityFromSecret(newSecret()), account: 0 },
    signal: new AbortController().signal,
    tell: (x: Record<string, unknown>) => {
      told.push(x);
    },
    /* The runner's own rule: one question in an act, before anything is handed over. */
    confirm: askedAsTheRunnerAsks(i, async (lines) => {
      confirmed.push(lines);
      answer();
    }).confirm,
    keyring: {
      open: () => standIn<HeldKeyring>({ read: () => saved }),
      keep: async (f: (k: Saved) => Saved) => {
        saved = f(saved);
      }
    }
  });
  const action = changeRoleAction(reach());
  expect(await action.check(i, ctx.held)).toBeNull();
  const ends: unknown[] = [];
  for (const step of action.steps(i)) ends.push((await step.run(ctx)) ?? 'done');
  return { told, ends, shown, confirmed: confirmed.flat().map((l) => l.key) };
};
const refusalOf = async (p: Promise<unknown>): Promise<{ key: string; says: string }> => {
  const e = await p.then(
    () => null,
    (x: unknown) => x
  );
  if (!(e instanceof StepRefused)) throw new Error('the act was not refused by a step', { cause: e });
  return { key: e.words.key, says: String(e.words.values?.['says'] ?? '') };
};

beforeEach(() => {
  t.ran.length = 0;
  t.notFinished = null;
  t.finishedAs = 'done';
  t.carries = false;
  saved = { accounts: {} };
  company = { held: [OTHER, LEAF], role: 'admin', retired: null, coin: coinOf(DEES), rights: { every: true } };
});

describe("A SIGNER'S ROLE IS CHANGED BY THE SEAT'S REMOVAL, THEN AN INVITATION BY ADDRESS AT THE NEW ROLE", () => {
  it("while the chain holds the seat, a demotion raises the seat's removal, keeping the approvals in force, once the person confirms it with what the removal does on the chain", async () => {
    const { told, confirmed } = await runOf(intentOf('approver'));
    /* RED WHEN: a role change raises anything but the seat's removal while the chain holds the seat. */
    expect(t.ran).toEqual([
      {
        act: 'remove-signer',
        fields: { record: 'acc_1', company: LABEL, account: ACCOUNT, leaf: LEAF, threshold: '0', becomes: 'approver' }
      }
    ]);
    expect(told).toContainEqual({ stage: 'remove' });
    /* RED WHEN: the person is not shown, before the removal is raised, all it does: the retirement, other changes and open runs, the checks, and every vault's secret change that holds deposits. */
    expect(confirmed).toEqual([
      'act.change-role.confirm.remove',
      ...REMOVAL_DOES,
      'act.remove-signer.confirm.removing'
    ]);
    /* The kept change, which the second press is held to. */
    expect(Object.keys(saved.roleChangesKept ?? {})).toHaveLength(1);
  });

  it('a change the person says no to raises nothing and keeps nothing', async () => {
    const no = runOf(intentOf('approver'), () => {
      throw new Error('the person pressed Stop');
    });
    await expect(no).rejects.toBeInstanceOf(ActionStopped);
    /* RED WHEN: the change is kept before the one question is answered, so a change nobody agreed to waits in the saved keys. */
    expect([t.ran, saved.roleChangesKept]).toEqual([[], undefined]);
  });

  it('once the chain no longer holds the seat, a demotion invites the person by the address given at the new role', async () => {
    await runOf(intentOf('approver'));
    const made = keptToken();
    t.ran.length = 0;
    company = { ...company, held: [OTHER], retired: true };
    const { told, confirmed } = await runOf(intentOf('approver'));
    /* RED WHEN: the second step removes the seat again, or invites at another role, address or name than asked. */
    expect(t.ran).toEqual([
      {
        act: 'invite',
        fields: {
          record: 'acc_1',
          company: LABEL,
          account: ACCOUNT,
          kind: 'signer',
          role: 'approver',
          address: DEES,
          personName: 'Dee'
        },
        token: made
      }
    ]);
    expect(told).toContainEqual({ stage: 'invite' });
    expect(confirmed).toEqual(['act.change-role.confirm.invite', 'act.change-role.confirm.every-vault']);
    /* RED WHEN: once the invitation is filed, what the first press kept stays in the saved keys for good. */
    expect(saved.roleChangesKept).toEqual({});
  });

  it('a removal the chain carried out and nobody finished is finished whole before the person is invited', async () => {
    await runOf(intentOf('approver'));
    t.ran.length = 0;
    company = { ...company, held: [OTHER], retired: null };
    t.finishedAs = 'not-finished';
    const { confirmed, ends } = await runOf(intentOf('approver'));
    /* RED WHEN: the step that finished the removal is ticked as done while a vault still needs a new secret. */
    expect(ends).toContain('not-finished');
    /* RED WHEN: the person is invited while the directory still holds their former seat, so no device believes the new one. */
    expect(t.ran.map((x) => [x.act, x.fields['leaf'] ?? x.fields['role']])).toEqual([
      ['finish', LEAF],
      ['invite', 'approver']
    ]);
    /* RED WHEN: what the press finishes, the vault secrets among it, is not shown before it is done. */
    expect(confirmed).toContain('act.remove-signer.confirm.finishing');
    expect(confirmed).toContain('act.remove-signer.shown.vault-secrets');
  });

  it('a removal that cannot be finished yet invites nobody and keeps the change to press again', async () => {
    await runOf(intentOf('approver'));
    t.ran.length = 0;
    company = { ...company, held: [OTHER], retired: null };
    t.notFinished = new Error('the retirement was not anchored.');
    /* RED WHEN: an unfinished removal lets the invitation go out all the same. */
    expect((await refusalOf(runOf(intentOf('approver')))).key).toBe('act.change-role.why.removal-not-finished');
    expect(t.ran.map((x) => x.act)).toEqual(['finish']);
    expect(Object.keys(saved.roleChangesKept ?? {})).toHaveLength(1);
  });

  it('a first press that carried the removal says to press again to invite, though a new secret still waits for approvals', async () => {
    const AGAIN = 'act.change-role.end.press-again';
    /* RED WHEN: a removal still short of its approvals is told as carried out. */
    expect((await runOf(intentOf('approver'))).shown).not.toContain(AGAIN);
    t.carries = true;
    const { shown, ends } = await runOf(intentOf('approver'));
    /* RED WHEN: nobody is told that the seat is gone and that a second press sends the invitation. */
    expect(shown).toContain(AGAIN);
    expect(ends).toContain('needs-approvals');
  });

  it('an approver promoted to admin is removed at the first press and invited as an admin at the second', async () => {
    company = { ...company, role: 'approver' };
    await runOf(intentOf('admin'));
    company = { ...company, held: [OTHER], retired: true };
    await runOf(intentOf('admin'));
    /* RED WHEN: the second press refuses a promotion to admin as the role the removed seat already held, leaving the person with no seat. */
    expect(t.ran.map((x) => [x.act, x.fields['role'] ?? x.fields['leaf']])).toEqual([
      ['remove-signer', LEAF],
      ['invite', 'admin']
    ]);
  });

  it('the second press invites only the address and role the first press confirmed, from the wallet that pressed it', async () => {
    await runOf(intentOf('approver'));
    t.ran.length = 0;
    company = { ...company, held: [OTHER], retired: true };
    /* RED WHEN: a page sends another person's address, or another role, at the second press and it is invited. */
    expect((await refusalOf(runOf(intentOf('approver', addressOf(9))))).key).toBe('act.change-role.why.not-as-started');
    expect((await refusalOf(runOf(intentOf('initiator')))).key).toBe('act.change-role.why.not-as-started');
    /* RED WHEN: a wallet that confirmed no removal for the seat invites on the page's word alone. */
    saved = { accounts: {} };
    expect((await refusalOf(runOf(intentOf('approver')))).key).toBe('act.change-role.why.not-started-here');
    expect(t.ran).toEqual([]);
  });

  it("the first press makes the link's token in the wallet and keeps it, never telling the page, and the second press invites under it", async () => {
    const { told } = await runOf(intentOf('approver'));
    const made = keptToken();
    /* RED WHEN: the first press keeps no token of the wallet's own, or tells the page the token, which opens the seat's offer. */
    expect(made).toMatch(/^[0-9a-f]{64}$/u);
    expect(JSON.stringify(told)).not.toContain(made);
    t.ran.length = 0;
    company = { ...company, held: [OTHER], retired: true };
    const second = await runOf(intentOf('approver'));
    /* RED WHEN: the second press invites under any token but the one the first press kept, or the page is told it then. */
    expect(t.ran.map((x) => [x.act, x.token])).toEqual([['invite', made]]);
    /* RED WHEN: at the second press the removal behind it is listed as not run, or the invitation as anything but done. */
    expect(second.ends).toEqual(['done', 'not-needed', 'not-needed', 'not-needed', 'not-needed', 'done', 'done']);
    expect(second.shown).toEqual([]);
    expect(JSON.stringify(second.told)).not.toContain(made);
  });

  it("the person is invited again on the vaults the removed seat held, as the company's directory records them", async () => {
    const [v1, v2] = ['0a'.repeat(32), '0b'.repeat(32)];
    company = { ...company, rights: { mayApprove: true, everyVault: false, onVaults: [v1, v2] }, adopted: [v1, v2] };
    await runOf(intentOf('approver'));
    t.ran.length = 0;
    company = { ...company, held: [OTHER], retired: true };
    const { confirmed } = await runOf(intentOf('approver'));
    /* RED WHEN: a seat that held some vaults is invited again on every vault, so a role change widens what it may approve. */
    expect(t.ran[0]!.fields['vaults']).toBe(`${v1},${v2}`);
    expect(confirmed).toEqual(['act.change-role.confirm.invite', 'act.change-role.confirm.vaults']);
  });

  it('a seat that acts on a vault the company retired is not removed, since it could not be invited again on the same vaults, and the refusal says what clears it', async () => {
    const [v1, v2] = ['0a'.repeat(32), '0b'.repeat(32)];
    company = { ...company, rights: { mayApprove: true, everyVault: false, onVaults: [v1, v2] }, adopted: [v1] };
    /* RED WHEN: the seat is removed first and only then refused its invitation, so the person who was to keep a seat loses it. */
    const refused = await refusalOf(runOf(intentOf('approver')));
    expect(refused.key).toBe('act.change-role.why.vaults-retired-first');
    expect([t.ran, saved.roleChangesKept]).toEqual([[], undefined]);
    expect(WORDS['act.change-role.why.vaults-retired-first']).toMatch(
      /Adopt the retired vault again.*then press again; or .*Invite/u
    );
  });

  it('a vault retired between the removal and the invitation is named, with what clears it, and nothing is sent', async () => {
    const [v1, v2] = ['0a'.repeat(32), '0b'.repeat(32)];
    company = { ...company, rights: { mayApprove: true, everyVault: false, onVaults: [v1, v2] }, adopted: [v1, v2] };
    await runOf(intentOf('approver'));
    t.ran.length = 0;
    company = { ...company, held: [OTHER], retired: true, adopted: [v1] };
    /* RED WHEN: the invitation is refused in words that send the person to name vaults, which this act does not let them do. */
    const refused = await refusalOf(runOf(intentOf('approver')));
    expect(refused.key).toBe('act.change-role.why.vaults-retired');
    expect(t.ran).toEqual([]);
    expect(WORDS['act.change-role.why.vaults-retired']).toMatch(
      /Adopt the retired vault again.*then press again; or .*Invite/u
    );
  });

  it('a seat whose rights this device does not hold is not removed, since it could not be invited again on the same vaults', async () => {
    company = { ...company, rights: undefined };
    /* RED WHEN: a seat is removed whose vaults this device cannot name, so its invitation is then refused and the person loses the seat. */
    const refused = await refusalOf(runOf(intentOf('approver')));
    expect(refused.key).toBe('act.change-role.why.rights-unread');
    expect(t.ran).toEqual([]);
  });

  it('a removed seat whose rights this device does not hold is not invited again on every vault, and the person is sent to Invite', async () => {
    for (const unread of [{ rights: undefined }, { entry: false }]) {
      saved = { accounts: {} };
      company = { ...company, held: [OTHER, LEAF], retired: null, rights: { every: true }, entry: true };
      await runOf(intentOf('approver'));
      t.ran.length = 0;
      company = { ...company, held: [OTHER], retired: true, ...unread };
      /* RED WHEN: a seat whose rights this device cannot read is invited again on every vault, widening what it may approve. */
      const refused = await refusalOf(runOf(intentOf('approver')));
      expect(refused.key, JSON.stringify(unread)).toBe('act.change-role.why.rights-unread');
      expect(t.ran).toEqual([]);
    }
    expect(WORDS['act.change-role.why.rights-unread']).toMatch(/use Invite, naming the vaults/u);
  });

  it('a kept role change is dropped by its own act, and sends nothing', async () => {
    await runOf(intentOf('approver'));
    t.ran.length = 0;
    const drop = standIn<ActIntent>({
      name: 'drop-role-change',
      fields: { record: 'acc_1', company: LABEL, account: ACCOUNT, leaf: LEAF }
    });
    const told: Record<string, unknown>[] = [];
    const confirmed: string[] = [];
    const ctx = standIn<StepContext>(
      stepOverItsCall({
        intent: drop,
        tell: (x: Record<string, unknown>) => {
          told.push(x);
        },
        confirm: async (lines: readonly { key: string }[]) => {
          confirmed.push(...lines.map((l) => l.key));
        },
        call: async () => {
          throw new Error('dropping a kept role change calls nothing');
        },
        keyring: {
          open: () => standIn<HeldKeyring>({ read: () => saved }),
          keep: async (f: (k: Saved) => Saved) => {
            saved = f(saved);
          }
        }
      })
    );
    const action = dropRoleChangeAction();
    expect(await action.check(drop, ctx.held)).toBeNull();
    for (const step of action.steps(drop)) await step.run(ctx);
    /* RED WHEN: a role change abandoned before its invitation stays in the saved keys, or dropping it is not confirmed first. */
    expect(saved.roleChangesKept).toEqual({});
    expect(confirmed).toEqual(['act.drop-role-change.confirm.drop']);
    expect(told).toContainEqual({ state: 'dropped' });
    told.length = 0;
    for (const step of action.steps(drop)) await step.run(ctx);
    expect(told).toContainEqual({ state: 'not-kept' });
    expect(t.ran).toEqual([]);
  });

  it('REFUSES a removal that would leave fewer signers than the approvals in force, saying to remove the signer with fewer approvals first, then invite', async () => {
    company = { ...company, approvals: 2 };
    const refused = await refusalOf(runOf(intentOf('approver')));
    /* RED WHEN: the refusal tells the person to choose fewer approvals here, which this act cannot do. */
    expect(refused.key).toBe('act.change-role.why.fewer-approvals-first');
    expect(WORDS['act.change-role.why.fewer-approvals-first']).toMatch(
      /Remove a signer, choosing fewer approvals there, then invite them at the new role with Invite/u
    );
    expect(t.ran).toEqual([]);
  });

  it("a seat whose address the company's list of signers does not record is removed only after the person is told the address is not tied to it", async () => {
    company = { ...company, coin: undefined };
    const { confirmed } = await runOf(intentOf('initiator'));
    /* RED WHEN: an address the company's records cannot tie to the seat is taken without saying so. */
    expect(confirmed).toContain('act.change-role.confirm.address-untied');
    expect(t.ran.map((x) => x.act)).toEqual(['remove-signer']);
  });

  it("REFUSES, BEFORE ANYTHING RUNS: another wallet's address, a reader role, the role the seat holds, and a seat whose removal is under way", async () => {
    /* RED WHEN: another person's address is invited in place of the one removed. */
    expect(await refusalOf(runOf(intentOf('approver', addressOf(9))))).toMatchObject({
      key: 'act.change-role.why.refused',
      says: expect.stringMatching(/Give the address of the wallet that holds the seat/u)
    });
    /* RED WHEN: a signer's seat is changed into a reader's, which holds no seat on the chain. */
    expect(await refusalOf(runOf(intentOf('accountant')))).toMatchObject({
      says: expect.stringMatching(
        /^Limited and accountant people .*remove them first with Remove\. Read access is given on the Roles tab in Settings\.$/u
      )
    });
    /* RED WHEN: a seat is removed to be invited again at the role it already holds. */
    expect(await refusalOf(runOf(intentOf('admin')))).toMatchObject({
      says: expect.stringMatching(/already holds the role admin/u)
    });
    /* RED WHEN: a second removal is raised, or the person invited, while the seat's removal waits to be carried out. */
    company = { ...company, retired: true };
    expect((await refusalOf(runOf(intentOf('approver')))).key).toBe('act.change-role.why.removal-under-way');
    expect(t.ran).toEqual([]);
  });

  it('every step of the removal and of the invitation is a step of this act, run by the runner, and only the act decided on runs', async () => {
    const steps = changeRoleAction(reach()).steps(intentOf('approver'));
    /* RED WHEN: the act decided on runs inside one step of this act, out of reach of the runner's stop, deadline and step count. */
    expect(steps.map((x) => x.title.key)).toEqual([
      'act.change-role.step.decide',
      'act.remove-signer.step.seat',
      'act.remove-signer.step.raise',
      'act.remove-signer.step.carry',
      'act.change-role.step.finish',
      'act.invite.step.invite',
      'act.change-role.step.done'
    ]);
    /* RED WHEN: a step left for the second press is said as done or not needed, or the removal's own end is lost. */
    expect((await runOf(intentOf('approver'))).ends).toEqual([
      'done',
      'done',
      'done',
      'needs-approvals',
      'not-needed',
      'not-run',
      'not-run'
    ]);
    /* RED WHEN: the change's screen does not say, before the passkey, that the first step changes every vault's secret and holds deposits. */
    const shown = (await changeRoleAction(reach()).shown(intentOf('approver'))).map((l) => l.key);
    for (const k of REMOVAL_DOES) expect(shown).toContain(k);
    expect(WORDS['act.change-role.shown.two-acts']).toMatch(
      /deposits made from this product into a vault wait until its new secret is set/u
    );
  });

  it("every word the act says is in the wallet's language file", () => {
    const source = readFileSync(new URL('./change-role.ts', import.meta.url), 'utf8');
    const keys = [...source.matchAll(/'(act\.(?:change-role|remove-signer)\.[a-z.-]+)'/gu)].map((m) => m[1]!);
    const whys = [...source.matchAll(/why\('([a-z-]+)'/gu)].map((m) => `act.change-role.why.${m[1]!}`);
    const reachWords = [
      'not-a-company',
      'no-saved-keys',
      'no-seat',
      'seat-not-held',
      'not-on-chain',
      'roster-not-opened'
    ].map((w) => `act.change-role.why.${w}`);
    /* RED WHEN: the wallet says a word its language file does not hold. */
    for (const k of [...keys, ...whys, ...reachWords]) expect(WORDS[k], k).toBeTypeOf('string');
  });
});
