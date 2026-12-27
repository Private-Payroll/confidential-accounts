import type * as ActIntentsModule from 'midnight-identity/profile/act-intents';
import type { ActEnded, ActingChannel, CalledOver, StepAt } from 'midnight-identity/profile/channel';
import type { ManifestEntry } from 'vaults-core/midnight/record-manifest.js';
import { holdersAdopting } from 'vaults-core/testing/account-holders-adopting.js';
import { bodyField, bodyList } from 'vaults-core/testing/answer-body.js';
import { standIn } from 'vaults-web-shared/vault-operation.test-support.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ACCOUNT, anActingChannel, anActRequest, endedInto, HELD } from './a-company-reach.test-support.js';
import { type ActionDefinition, type ActionStep, type StepContext, StepRefused } from './definition.js';
import { adopted } from './holders-moved-here.js';
import { runAction } from './run.js';
import { viewOverHolders } from './step-views.test-support.js';

vi.mock('midnight-identity/profile/act-intents', async (importOriginal) => {
  const actual = await importOriginal<typeof ActIntentsModule>();
  return {
    ...actual,
    ACT_INTENTS: Object.freeze({
      'one-off-payment': {
        fields: { company: 'record' },
        calls: [
          { method: 'GET', path: '/api/accounts/:company' },
          { method: 'GET', path: '/api/accounts/:company/directory' },
          { method: 'POST', path: '/api/accounts/:company/manifest/newest', reads: true },
          { method: 'POST', path: '/api/accounts/:company/vaults' },
          { method: 'POST', path: '/api/accounts/:company/manifest/entries' },
          { method: 'POST', path: '/api/invites/:invitation/accept-signer' }
        ]
      }
    })
  };
});

/**
 * A step sends only while the company is as its view read it: every send passes one gate that reads the company again,
 * and a change by another signer sends nothing and stops the action.
 */

const START = 1_755_000_000_000;
const VAULT = 'ab'.repeat(32);
const request = anActRequest({ name: 'one-off-payment', fields: { company: 'acc_1' } }, START + 20 * 60_000);

/** The company on the chain, as this test moves it, and every call the page was handed or this wallet sent. */
const aCompany = () => {
  const chain = {
    ...holdersAdopting([VAULT]),
    seats: ['aa'],
    committee: [{ tag: 'schnorr', value: '11' }]
  };
  const posted: string[] = [];
  const ended: ActEnded[] = [];
  const feeNotPaid = { on: false };
  const startTaken = { on: false };
  /* The indexer showing the chain only after `waits` more waits of the check: then the seats become `to`. */
  const lag: { waits: number; to: string[] | null } = { waits: 0, to: null };
  const pause = async (): Promise<void> => {
    lag.waits -= 1;
    if (lag.waits === 0 && lag.to !== null) chain.seats = lag.to;
  };
  const answer = (path: string, body?: string): CalledOver => {
    if (path.endsWith('/directory')) return { of: 'answered', status: 200, body: { filings: [] } };
    if (path.endsWith('/manifest/newest'))
      return {
        of: 'answered',
        status: 200,
        body: { versions: bodyList(JSON.parse(body!), 'records').map(() => 0) }
      };
    if (path.endsWith('/start/account') && !startTaken.on)
      return { of: 'answered', status: 502, body: { nothingWasSent: true, error: 'the service is not available' } };
    if ((path.endsWith('/handover') || path.endsWith('/seat')) && feeNotPaid.on)
      return {
        of: 'answered',
        status: 422,
        body: { nothingWasSent: true, code: 'fee-not-paid', error: 'the fee payer could not pay' }
      };
    return { of: 'answered', status: 200, body: {} };
  };
  const channel = anActingChannel({
    call: async (_at: StepAt, method: string, path: string, body?: string) => {
      posted.push(`${method} ${path}`);
      return answer(path, body);
    },
    answer: endedInto(ended)
  });
  const viewOf = (ctx: StepContext) =>
    viewOverHolders(ctx, 'acc_1', {
      holders: async () => ({
        ...chain,
        seats: [...chain.seats],
        adoptedVaults: [...chain.adoptedVaults],
        account: ACCOUNT
      }),
      pause
    });
  return { chain, posted, ended, channel, viewOf, feeNotPaid, startTaken, lag };
};

const go = (channel: ActingChannel, steps: readonly ActionStep[], confirm?: () => Promise<boolean>) =>
  runAction({
    definition: {
      headline: 'ask.act.headline',
      shown: async () => [],
      checks: [],
      check: async () => null,
      steps: () => steps
    } as ActionDefinition,
    request,
    channel,
    held: HELD,
    stop: new AbortController().signal,
    now: () => Date.now(),
    ...(confirm === undefined ? {} : { confirm })
  });
const stepThat = (run: (c: StepContext) => Promise<void>): ActionStep => ({ title: { key: 'ask.act.headline' }, run });
const RECORDED = 'POST /api/accounts/acc_1/vaults';
/** A vault recorded, as a step writes it through its view. */
const A_VAULT_MADE = { to: 'vault-made' as const, vault: VAULT };
const PAID_IN = 'paid into the vault';
/* A call this wallet sends itself, which the runner checks at its gate. */
const SENT = 'sent by the wallet';
const sends = (ctx: StepContext, posted: string[]) =>
  ctx.sendStraight(async (door) => {
    door.handedOver();
    posted.push(SENT);
  });
/* A call this wallet hands over itself, moving who holds the company once the step says it does. */
const SEATING = { circuit: 'seatInvited', contract: 'cd0' };
const sentStraight = (ctx: StepContext, call: { readonly circuit: string; readonly contract: string }) =>
  ctx.sendStraight(
    async (door) => {
      door.handedOver();
    },
    [],
    [call]
  );

/* Money this wallet puts into the vault itself: the runner's gate is told where it goes. */
const paysIn = (ctx: StepContext, posted: string[]) =>
  ctx.sendStraight(
    async (door) => {
      door.handedOver();
      posted.push(PAID_IN);
    },
    [{ vault: VAULT }]
  );

beforeEach(() => {
  vi.useFakeTimers({ now: START });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a send into a vault goes only while the company's account adopts it", () => {
  it('hands over no transaction one of whose calls deposits into a vault another of its calls retires', async () => {
    const c = aCompany();
    const sent: string[] = [];
    await go(c.channel, [
      stepThat(async (ctx) => {
        await c.viewOf(ctx).current().holders();
        ctx.movesWhoHolds([{ circuit: 'vaultGovernance', contract: 'cd0' }], (h) => ({
          ...h,
          adoptedVaults: h.adoptedVaults.filter((v) => v !== VAULT)
        }));
        await ctx.sendStraight(
          async (door) => {
            door.handedOver();
            sent.push('sent by the wallet');
          },
          [{ vault: VAULT }],
          [{ circuit: 'vaultGovernance', contract: 'Cd0' }]
        );
      })
    ]);
    /* RED WHEN: a deposit is checked only against the account as read, so public money goes into a vault the same transaction retires. */
    expect(sent).toEqual([]);
    expect(c.ended[0]).toMatchObject({ ended: 'stopped', refused: 'act.reach.why.vault-not-adopted' });
  });

  it('checks every vault a transaction deposits into, not its first alone', async () => {
    const c = aCompany();
    const sent: string[] = [];
    await go(c.channel, [
      stepThat(async (ctx) => {
        await c.viewOf(ctx).current().holders();
        await ctx.sendStraight(
          async (door) => {
            door.handedOver();
            sent.push('sent by the wallet');
          },
          [{ vault: VAULT }, { vault: 'cd'.repeat(32) }]
        );
      })
    ]);
    /* RED WHEN: the gate checks one deposit of a transaction of several. */
    expect(sent).toEqual([]);
    expect(c.ended[0]).toMatchObject({ ended: 'stopped', refused: 'act.reach.why.vault-not-adopted' });
  });

  it('hands the vault over after reading the company again in its turn, when nothing moved', async () => {
    const c = aCompany();
    await go(c.channel, [
      stepThat(async (ctx) => {
        const view = c.viewOf(ctx).current();
        await view.holders();
        await view.write([A_VAULT_MADE]);
      })
    ]);
    /* RED WHEN: the send leaves without the company read again just before it, or is checked twice for one send. */
    expect(c.posted.filter((p) => p.endsWith('/directory'))).toHaveLength(2);
    expect(c.posted.at(-2)).toBe('POST /api/accounts/acc_1/manifest/newest');
    expect(c.posted.at(-1)).toBe(RECORDED);
    expect(c.ended[0]).toMatchObject({ ended: 'done' });
  });

  it('sends nothing into a vault the company let go of since the step read it, and says so', async () => {
    const c = aCompany();
    await go(c.channel, [
      stepThat(async (ctx) => {
        const view = c.viewOf(ctx).current();
        await view.holders();
        c.chain.adoptedVaults = [];
        await paysIn(ctx, c.posted).catch(() => undefined);
      })
    ]);
    /* RED WHEN: money goes into a vault the company's account no longer adopts, since the deposit's contract does not check it. */
    expect(c.posted).not.toContain(PAID_IN);
    expect(c.ended[0]).toMatchObject({
      ended: 'stopped',
      why: 'check-failed',
      refused: 'act.reach.why.company-changed'
    });
  });

  it('sends nothing into a vault the company never adopted, though nothing moved since the step read it', async () => {
    const c = aCompany();
    c.chain.adoptedVaults = ['cd'.repeat(32)];
    await go(c.channel, [
      stepThat(async (ctx) => {
        const view = c.viewOf(ctx).current();
        await view.holders();
        await paysIn(ctx, c.posted).catch(() => undefined);
      })
    ]);
    /* RED WHEN: the vault a deposit goes into is not checked against the vaults the account adopts now. */
    expect(c.posted).not.toContain(PAID_IN);
    expect(c.ended[0]).toMatchObject({
      ended: 'stopped',
      why: 'check-failed',
      refused: 'act.reach.why.vault-not-adopted'
    });
  });

  it('sends nothing into a vault from a step that opened a view and read nothing of the company through it', async () => {
    const c = aCompany();
    c.chain.adoptedVaults = ['cd'.repeat(32)];
    await go(c.channel, [
      stepThat(async (ctx) => {
        c.viewOf(ctx).current();
        await paysIn(ctx, c.posted).catch(() => undefined);
      })
    ]);
    /* RED WHEN: a step that read nothing of the company before sends money into a vault unchecked. */
    expect(c.posted).not.toContain(PAID_IN);
    expect(c.ended[0]).toMatchObject({ ended: 'stopped', refused: 'act.reach.why.vault-not-adopted' });
  });
});

describe('a change by another signer stops the step before anything is sent', () => {
  it('sends nothing once a seat moved, and stops even when the step caught the refusal and carried on', async () => {
    const c = aCompany();
    let caught: unknown = null;
    await go(c.channel, [
      stepThat(async (ctx) => {
        await c.viewOf(ctx).current().holders();
        c.chain.seats = ['aa', 'bb'];
        await sends(ctx, c.posted).catch((e: unknown) => {
          caught = e;
        });
        await sends(ctx, c.posted).catch(() => undefined);
      })
    ]);
    /* RED WHEN: a transaction is handed over after another signer changed who holds the company. */
    expect(bodyField(caught, 'nothingWasSent')).toBe(true);
    /* RED WHEN: a step that swallows the refusal carries on, or the action ends saying anything but that a signer joined or left. */
    expect(c.posted.filter((p) => p === SENT)).toEqual([]);
    expect(c.ended[0]).toMatchObject({
      ended: 'stopped',
      why: 'check-failed',
      refused: 'act.reach.why.signers-changed'
    });
  });

  it('stops the action when a write through the view found the change, whatever the step did with it', async () => {
    const c = aCompany();
    await go(c.channel, [
      stepThat(async (ctx) => {
        const view = c.viewOf(ctx).current();
        await view.holders();
        c.chain.approvals = 2;
        await view.stillAsRead().catch(() => undefined);
      })
    ]);
    /* RED WHEN: a step that caught the change its view found ends as done. */
    expect(c.ended[0]).toMatchObject({
      ended: 'stopped',
      why: 'check-failed',
      refused: 'act.reach.why.company-changed'
    });
  });
});

describe('a send the step says moves who holds the company moves what the step read by exactly that', () => {
  const movedThenAccepted = (c: ReturnType<typeof aCompany>, sent: typeof SEATING, after: readonly string[]) =>
    stepThat(async (ctx) => {
      await c.viewOf(ctx).current().holders();
      ctx.movesWhoHolds([SEATING], (h) => ({ ...h, seats: [...h.seats, 'bb'] }));
      await sentStraight(ctx, sent);
      c.chain.seats = [...after];
      await sends(ctx, c.posted);
    });

  it('sends the next call once the chain moved as declared, and stops it when it moved by anything more', async () => {
    for (const after of [['aa', 'bb'], ['aa', 'bb', 'cc'], ['aa']]) {
      const c = aCompany();
      await go(c.channel, [movedThenAccepted(c, SEATING, after)]);
      const asDeclared = after.length === 2;
      /* RED WHEN: the step's own declared move is taken for another signer's change, or a change beyond it, or none, goes unchecked. */
      expect(
        c.posted.filter((p) => p === SENT),
        after.join()
      ).toHaveLength(asDeclared ? 1 : 0);
      expect(c.ended[0], after.join()).toMatchObject(
        asDeclared ? { ended: 'done' } : { ended: 'stopped', refused: 'act.reach.why.company-changed-after-sending' }
      );
    }
  });

  it('waits for an indexer that shows its own declared move late, and sends the next call once it shows it', async () => {
    const c = aCompany();
    c.lag.waits = 3;
    c.lag.to = ['aa', 'bb'];
    await go(c.channel, [movedThenAccepted(c, SEATING, ['aa'])]);
    /* RED WHEN: an indexer behind the step's own confirmed send stops the step as if another signer changed the company. */
    expect(c.posted.filter((p) => p === SENT)).toHaveLength(1);
    expect(c.ended[0]).toMatchObject({ ended: 'done' });
  });

  it('moves nothing for a send by another call than the one the step declared', async () => {
    const c = aCompany();
    await go(c.channel, [movedThenAccepted(c, { ...SEATING, circuit: 'setThreshold' }, ['aa', 'bb'])]);
    /* RED WHEN: a move declared for one send is applied to another, so a seat another signer added passes the check. */
    expect(c.posted.filter((p) => p === SENT)).toHaveLength(0);
    expect(c.ended[0]).toMatchObject({ ended: 'stopped', refused: 'act.reach.why.company-changed-after-sending' });
  });
});

describe("a send the step's view writes itself is checked once, by the view, and held to the same rules", () => {
  it("sends from the person's own DUST after the service refused the view's write, checked against the reading before it", async () => {
    const c = aCompany();
    c.feeNotPaid.on = true;
    const sent: string[] = [];
    await go(c.channel, [
      stepThat(async (ctx) => {
        const opened = c.viewOf(ctx);
        await opened.current().holders();
        await opened
          .current()
          .write([A_VAULT_MADE])
          .catch(() => undefined);
        await ctx.sendStraight(
          async (door) => {
            await door.ready();
            door.handedOver();
            sent.push('sent by the wallet');
          },
          [{ vault: VAULT }]
        );
      })
    ]);
    /* RED WHEN: the own-DUST send after a refused write finds no view to check the vault against and is refused. */
    expect(sent).toEqual(['sent by the wallet']);
    expect(c.ended[0]).toMatchObject({ ended: 'done' });
  });
  it('checks a send around a refused write against the reading taken before it, and stops it when a seat moved', async () => {
    const c = aCompany();
    c.feeNotPaid.on = true;
    const sent: string[] = [];
    await go(c.channel, [
      stepThat(async (ctx) => {
        const opened = c.viewOf(ctx);
        await opened.current().holders();
        await opened
          .current()
          .write([A_VAULT_MADE])
          .catch(() => undefined);
        c.chain.seats = ['aa', 'bb'];
        await ctx
          .sendStraight(async (door) => {
            door.handedOver();
            sent.push('sent by the wallet');
          })
          .catch(() => undefined);
      })
    ]);
    /* RED WHEN: a send that goes around a failed write leaves on no check, so another signer's change since the step read the company is missed. */
    expect(sent).toEqual([]);
    expect(c.ended[0]).toMatchObject({ ended: 'stopped', refused: 'act.reach.why.company-changed-after-sending' });
  });
  it('gives a declared move only to its own send: not to another send first, nor after its own went nowhere', async () => {
    for (const first of ['another', 'refused'] as const) {
      const c = aCompany();
      await go(c.channel, [
        stepThat(async (ctx) => {
          await c.viewOf(ctx).current().holders();
          ctx.movesWhoHolds([SEATING], (h) => ({ ...h, seats: [...h.seats, 'bb'] }));
          if (first === 'another') await sentStraight(ctx, { ...SEATING, circuit: 'setThreshold' });
          else {
            /* Refused before it was handed over, then sent again by the step. */
            await ctx.sendStraight(async () => undefined, [], [SEATING]);
            await sentStraight(ctx, SEATING);
          }
          c.chain.seats = ['aa', 'bb'];
          await sends(ctx, c.posted).catch(() => undefined);
        })
      ]);
      /* RED WHEN: a move declared for one send is taken by another send, or outlives its own send that went nowhere, so another signer's seat passes. */
      expect(
        c.posted.filter((p) => p === SENT),
        first
      ).toEqual([]);
      expect(c.ended[0], first).toMatchObject({
        ended: 'stopped',
        refused: 'act.reach.why.company-changed-after-sending'
      });
    }
  });
  it('adopts a new vault and goes on without blaming another signer', async () => {
    const NEW = 'ef'.repeat(32);
    const c = aCompany();
    await go(c.channel, [
      stepThat(async (ctx) => {
        await c.viewOf(ctx).current().holders();
        const adopts = { circuit: 'adopt', contract: ACCOUNT };
        ctx.movesWhoHolds([adopts], adopted(NEW));
        await sentStraight(ctx, { ...adopts, contract: ACCOUNT.toUpperCase() });
        c.chain.adoptedVaults = [...c.chain.adoptedVaults, NEW];
        await sends(ctx, c.posted);
      })
    ]);
    /* RED WHEN: the wallet's own adopt does not take the move declared for it, so the adoption is read as another signer's change. */
    expect(c.posted.filter((p) => p === SENT)).toHaveLength(1);
    expect(c.ended[0]).toMatchObject({ ended: 'done' });
  });
  it('moves what the step read by a declared move the wallet sent straight to the chain', async () => {
    const c = aCompany();
    await go(c.channel, [
      stepThat(async (ctx) => {
        await c.viewOf(ctx).current().holders();
        ctx.movesWhoHolds([SEATING], (h) => ({
          ...h,
          seats: [...h.seats, 'bb']
        }));
        await ctx.sendStraight(
          async (door) => {
            door.handedOver();
          },
          [],
          [{ circuit: 'seatInvited', contract: 'Cd0' }]
        );
        c.chain.seats = ['aa', 'bb'];
        await sends(ctx, c.posted);
      })
    ]);
    /* RED WHEN: a declared move handed straight to the chain is taken for another signer's change. */
    expect(c.posted.filter((p) => p === SENT)).toHaveLength(1);
    expect(c.ended[0]).toMatchObject({ ended: 'done' });
  });
  it('moves what the step read by every move declared for the calls of one transaction, in order', async () => {
    const c = aCompany();
    await go(c.channel, [
      stepThat(async (ctx) => {
        await c.viewOf(ctx).current().holders();
        ctx.movesWhoHolds([{ circuit: 'seatInvited', contract: 'cd0' }], (h) => ({ ...h, seats: [...h.seats, 'bb'] }));
        ctx.movesWhoHolds([{ circuit: 'setThreshold', contract: 'cd0' }], (h) => ({
          ...h,
          threshold: h.threshold + 1
        }));
        await ctx.sendStraight(
          async (door) => {
            door.handedOver();
          },
          [],
          [
            { circuit: 'seatInvited', contract: 'Cd0' },
            { circuit: 'setThreshold', contract: 'Cd0' }
          ]
        );
        Object.assign(c.chain, { seats: ['aa', 'bb'], threshold: 2 });
        await sends(ctx, c.posted);
      })
    ]);
    /* RED WHEN: one transaction of two calls moves the reading by one of them, and the next send is stopped as another signer's change. */
    expect(c.posted.filter((p) => p === SENT)).toHaveLength(1);
    expect(c.ended[0]).toMatchObject({ ended: 'done' });
  });
});
describe('every send of a step is checked against what the step read, its own sends moving nothing', () => {
  it('stops a second send when a seat moved after the first, and says what was sent stands', async () => {
    for (const between of [false, true]) {
      const c = aCompany();
      await go(c.channel, [
        stepThat(async (ctx) => {
          const opened = c.viewOf(ctx);
          await opened.current().holders();
          await sends(ctx, c.posted);
          c.chain.seats = ['aa', 'bb'];
          if (between) await opened.current().holders();
          await sends(ctx, c.posted);
        })
      ]);
      /* RED WHEN: a second send in one step goes unchecked, or is checked against a reading taken after the first send. */
      expect(
        c.posted.filter((p) => p === SENT),
        String(between)
      ).toHaveLength(1);
      /* RED WHEN: a step that already handed a payment over ends saying nothing was sent, so a partly paid run reads as unpaid. */
      expect(c.ended[0], String(between)).toMatchObject({
        ended: 'stopped',
        why: 'check-failed',
        unconfirmed: 1,
        refused: 'act.reach.why.company-changed-after-sending'
      });
    }
  });

  it("keeps the step's own words for what it sent when the gate stops it after a send, and the gate's before any", async () => {
    for (const first of [true, false]) {
      const c = aCompany();
      await go(c.channel, [
        stepThat(async (ctx) => {
          await c.viewOf(ctx).current().holders();
          if (first) await sends(ctx, c.posted);
          c.chain.seats = ['aa', 'bb'];
          await sends(ctx, c.posted).catch(() => {
            throw new StepRefused({ key: 'act.pay-run.why.may-be-sent' });
          });
        })
      ]);
      /* RED WHEN: a run that paid a leg and was then stopped at the gate ends saying nothing was sent, so the page reads it as unpaid. */
      expect(c.ended[0], String(first)).toMatchObject({
        ended: 'stopped',
        refused: first ? 'act.pay-run.why.may-be-sent' : 'act.reach.why.signers-changed'
      });
    }
  });

  it('hands nothing over for a send that was to ask for the company to be read again and did not', async () => {
    const c = aCompany();
    await go(c.channel, [
      stepThat(async (ctx) => {
        await c.viewOf(ctx).current().holders();
        await ctx.sendStraight(
          async (door) => {
            door.handedOver();
          },
          [],
          [SEATING],
          'when-it-asks'
        );
      })
    ]);
    /* RED WHEN: a call leaves the wallet with the company never read again before it. */
    expect(c.ended[0]).toMatchObject({ ended: 'stopped', why: 'step-failed', unconfirmed: 0 });
  });

  it('sends a second time when nothing moved since the step read the company', async () => {
    const c = aCompany();
    await go(c.channel, [
      stepThat(async (ctx) => {
        await c.viewOf(ctx).current().holders();
        await sends(ctx, c.posted);
        await sends(ctx, c.posted);
      })
    ]);
    /* RED WHEN: the step's own send is taken for another signer's change, and its next send refused. */
    expect(c.posted.filter((p) => p === SENT)).toHaveLength(2);
    expect(c.ended[0]).toMatchObject({ ended: 'done' });
  });

  it("pays from the person's own DUST after the service took nothing, through the runner's door", async () => {
    const c = aCompany();
    c.feeNotPaid.on = true;
    const sent: string[] = [];
    await go(c.channel, [
      stepThat(async (ctx) => {
        const opened = c.viewOf(ctx);
        await opened.current().holders();
        await opened
          .current()
          .write([A_VAULT_MADE])
          .catch(() => undefined);
        await ctx.sendStraight(
          async (door) => {
            await door.ready();
            door.handedOver();
            sent.push('sent by the wallet');
          },
          [{ vault: VAULT }]
        );
      })
    ]);
    /* RED WHEN: a send the service took nothing of ends the step's read, so its own-DUST send is refused as a vault let go. */
    expect(sent).toEqual(['sent by the wallet']);
    expect(c.ended[0]).toMatchObject({ ended: 'done' });
  });

  it('ends every view a step opened when the step ends, so the next step reads the company itself', async () => {
    const c = aCompany();
    let first: ReturnType<ReturnType<typeof c.viewOf>['current']> | null = null;
    await go(c.channel, [
      stepThat(async (ctx) => {
        first = c.viewOf(ctx).current();
        await first.holders();
      }),
      stepThat(async () => {
        /* RED WHEN: a view read in one step still answers in the next. */
        expect(first!.ended).not.toBeNull();
      })
    ]);
    expect(c.ended[0]).toMatchObject({ ended: 'done' });
  });
});

describe('the one question of an action comes before anything it writes', () => {
  type Written = ReturnType<ReturnType<typeof aCompany>['viewOf']>;
  const askedAfter = async (write: (view: ReturnType<Written['current']>) => Promise<unknown>) => {
    const c = aCompany();
    let asked = 0;
    await go(
      c.channel,
      [
        stepThat(async (ctx) => {
          await write(c.viewOf(ctx).current());
          await ctx.confirm([{ key: 'ask.act.headline' }]);
        })
      ],
      async () => {
        asked += 1;
        return true;
      }
    );
    return {
      asked,
      posted: c.posted.filter((p) => p.endsWith('/entries') || p === RECORDED),
      ended: c.ended[0]?.ended
    };
  };

  it('is still asked after a lost entry of an earlier filing was put in, and not after any other write', async () => {
    const lost = standIn<ManifestEntry>({ store: 'company', kind: 'person', id: 'emp_a', version: 2 });
    /* RED WHEN: an entry put in on the way to the question ends the action without a word. */
    expect(await askedAfter((v) => v.manifest.enter('acc_1', [lost]))).toEqual({
      asked: 1,
      posted: ['POST /api/accounts/acc_1/manifest/entries'],
      ended: 'done'
    });
    /* RED WHEN: anything else is written before the person was asked. */
    expect(await askedAfter((v) => v.write([A_VAULT_MADE]))).toEqual({
      asked: 0,
      posted: [RECORDED],
      ended: 'stopped'
    });
  });
});
