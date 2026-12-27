/** The fee payer as a service, driven over loopback by the client the web process uses, over a stand-in wallet. */
import type { Server } from 'node:http';

import { saysNothingWasSent } from 'vaults-core/core/nothing-was-sent.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { sponsorWalletStandIn } from 'vaults-core/midnight/fee-payer-stand-ins.test-support.js';
import type { FeePayer } from 'vaults-core/midnight/ledger.js';
import { type SponsorWallet, WalletFeeSponsor } from 'vaults-core/midnight/sponsor.js';
import type { SponsoredFee } from 'vaults-core/midnight/sponsored-fees.js';
import { afterEach, describe, expect, it } from 'vitest';

import { RemoteFeeSponsor } from './client.js';
import {
  feePayerApp,
  LONGEST_DEADLINE_MS,
  refusalForFeeRequest,
  secretMatches,
  type TransactionCodec
} from './service.js';

const SECRET = 'not-a-secret: a test literal of enough length';

/** Both ends run in this process, so a transaction crosses as a handle to the same object and keeps its identity. */
const handles = (): TransactionCodec => {
  const byId = new Map<string, unknown>();
  const ids = new Map<unknown, string>();
  return {
    read: (bytes) => {
      const id = Buffer.from(bytes).toString();
      if (!byId.has(id)) throw new Error(`no transaction ${id}`);
      return byId.get(id);
    },
    write: (tx) => {
      let id = ids.get(tx);
      if (!id) {
        id = `tx-${ids.size + 1}`;
        ids.set(tx, id);
        byId.set(id, tx);
      }
      return new Uint8Array(Buffer.from(id));
    }
  };
};

interface Call {
  method: string;
  args: unknown[];
}

const wallet = (calls: Call[], over: object = {}): SponsorWallet =>
  sponsorWalletStandIn({
    handleOf: (tx: unknown) => tx,
    ledgerTransactionOf: (tx: unknown) => tx,
    estimateFee: () => Promise.resolve(10n),
    balanceFinalizedTransaction: (tx: unknown) => {
      calls.push({ method: 'balance', args: [tx] });
      return Promise.resolve({ recipe: tx });
    },
    finalizeRecipe: (r: { recipe: unknown }) =>
      Promise.resolve({ paid: r.recipe, intents: new Map([[1, { dustActions: { spends: [{ vFee: 10n }] } }]]) }),
    revert: (b: unknown) => {
      calls.push({ method: 'revert', args: [b] });
      return Promise.resolve();
    },
    paidFee: () => Promise.resolve(9n),
    balances: () => Promise.resolve({ dust: 123n, night: 45n }),
    lifecycle: () => Promise.resolve([]),
    ...over
  });

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

interface Rig {
  client: RemoteFeeSponsor;
  base: string;
  calls: Call[];
  records: SponsoredFee[];
  payers: FeePayer[];
  codec: TransactionCodec;
  /** Runs every deadline still scheduled, as the clock would. */
  fire: () => void;
}

const rig = async (over: object = {}, ceiling = 100n, clock: { at: number | null } = { at: null }): Promise<Rig> => {
  const calls: Call[] = [];
  const records: SponsoredFee[] = [];
  const payers: FeePayer[] = [];
  const codec = handles();
  const timers: (() => void)[] = [];
  const w = wallet(calls, over);
  const app = feePayerApp({
    newPayer: () => {
      const p = new WalletFeeSponsor(w, { perTransaction: ceiling }, undefined, { record: (e) => records.push(e) });
      payers.push(p);
      return p;
    },
    codec,
    secret: SECRET,
    now: () => clock.at ?? Date.now(),
    schedule: (_ms, run) => {
      timers.push(run);
      return () => {
        const i = timers.indexOf(run);
        if (i >= 0) timers.splice(i, 1);
      };
    }
  });
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  servers.push(server);
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('the service did not listen on a port');
  const base = `http://127.0.0.1:${address.port}/`;
  return {
    client: new RemoteFeeSponsor(new URL(base), SECRET, codec),
    base,
    calls,
    records,
    payers,
    codec,
    fire: () => {
      for (const t of timers.splice(0)) t();
    }
  };
};

const soon = () => new Date(Date.now() + 60_000);

describe('the fee payer service', () => {
  /* RED WHEN: the service hands back another transaction than the one it paid for, or two companies share one record. */
  it('hands each transaction back with its fee, under a fee payer and a company of its own', async () => {
    const r = await rig();
    r.client.payingFor('acc_one');
    expect(await r.client.addFeeToHandBack({ n: 1 }, soon())).toMatchObject({ finalised: { paid: { n: 1 } } });
    r.client.payingFor('acc_two');
    expect(await r.client.addFeeToHandBack({ n: 2 }, soon())).toMatchObject({ finalised: { paid: { n: 2 } } });
    expect(r.payers).toHaveLength(2);
    expect(r.payers[0]).not.toBe(r.payers[1]);
  });

  /* RED WHEN: a caller can have the fee payer send a transaction, or let go of a fee that can still land. */
  it("sends nothing and lets go of nothing on anybody's word", async () => {
    const r = await rig();
    r.client.payingFor('acc_one');
    await r.client.addFeeToHandBack({ n: 1 }, soon());
    for (const path of ['submit', 'release']) {
      const headers = { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' };
      const res = await fetch(`${r.base}${path}`, { method: 'POST', headers, body: '{}' });
      expect(res.status, path).toBe(404);
    }
    expect(r.calls.map((c) => c.method)).toEqual(['balance']);
  });

  /* RED WHEN: the secret check in front of every route is removed. */
  it('answers nothing without the secret, and says nothing about why', async () => {
    const r = await rig();
    for (const auth of [undefined, 'Bearer wrong', `Basic ${SECRET}`, `Bearez ${SECRET}`, SECRET]) {
      const res = await fetch(`${r.base}fee`, { method: 'POST', headers: auth ? { authorization: auth } : {} });
      expect(res.status, String(auth)).toBe(401);
      expect(await res.text()).toBe('');
    }
  });

  /* RED WHEN: the length guard on the secret is removed. */
  it('is not served with a short secret', () => {
    expect(() =>
      feePayerApp({
        newPayer: () => {
          throw new Error('unused');
        },
        codec: handles(),
        secret: 'short'
      })
    ).toThrow(/shorter than 32/);
  });

  /* RED WHEN: `balancing` is not set across the await, so two requests racing both book. */
  it('and a request that arrives while the first is still balancing is refused too', async () => {
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const r = await rig({
      balanceFinalizedTransaction: async (tx: unknown) => {
        await gate;
        return { recipe: tx };
      }
    });
    r.client.payingFor('acc_one');
    const first = r.client.addFeeToHandBack({ n: 1 }, soon());
    await new Promise((resolve) => setTimeout(resolve, 50));
    const other = new RemoteFeeSponsor(new URL(r.base), SECRET, r.codec);
    other.payingFor('acc_two');
    const second: unknown = await Promise.race([
      other.addFeeToHandBack({ n: 2 }, soon()).catch((e: unknown) => e),
      new Promise((resolve) => setTimeout(() => resolve('still waiting behind the first'), 500))
    ]);
    finish();
    await first;
    expect(second).toBeInstanceOf(Error);
    expect(messageOf(second)).toMatch(/already paying for another transaction/);
  });

  /*
   * RED WHEN: a booking whose release at the deadline failed is never tried
   * again, so it holds the wallet until the process restarts.
   */
  it('a booking whose deadline release failed is let go before the next one is made', async () => {
    let refuse = true;
    const clock = { at: null as number | null };
    const r = await rig(
      {
        revert: async (b: unknown) => {
          r.calls.push({ method: 'revert', args: [b] });
          if (refuse) throw new Error('the vendor refused');
        }
      },
      100n,
      clock
    );
    r.client.payingFor('acc_one');
    const deadline = soon();
    await r.client.addFeeToHandBack({ n: 1 }, deadline);
    r.fire();
    await new Promise((resolve) => setTimeout(resolve, 20));
    refuse = false;
    clock.at = deadline.getTime() + 1;
    r.client.payingFor('acc_two');
    const next: unknown = await r.client
      .addFeeToHandBack({ n: 2 }, new Date(clock.at + 60_000))
      .catch((e: unknown) => e);
    expect(next, 'a booking past its deadline still held the wallet').not.toBeInstanceOf(Error);
    expect(r.calls.filter((c) => c.method === 'revert')).toHaveLength(2);
  });

  /* RED WHEN: a refusal from the fee payer loses its mark on the way to the caller. */
  it("a ceiling refusal reaches the caller as nothing sent, in the fee payer's words", async () => {
    const r = await rig({ estimateFee: async () => 500n }, 100n);
    r.client.payingFor('acc_one');
    const refused: unknown = await r.client.addFeeToHandBack({ n: 1 }, soon()).catch((e: unknown) => e);
    expect(messageOf(refused)).toMatch(/expected to cost 500 SPECKs/);
    expect(saysNothingWasSent(refused)).toBe(true);
    expect(r.calls.some((c) => c.method === 'balance')).toBe(false);
  });

  /* A wallet whose view can say whether the chain shows a transaction; what this fee payer finishes carries a hash,
   * so the chain can be asked about it after someone else submitted it. */
  const chainView = (chain: { shows: Set<string>; applied: bigint; tip: bigint; time?: number }) => ({
    finalizeRecipe: async (r: { recipe: { n: number } }) => ({
      paid: r.recipe,
      transactionHash: () => `hash-${r.recipe.n}`,
      intents: new Map([[1, { dustActions: { spends: [{ vFee: 10n }] } }]])
    }),
    view: {
      applied: () => chain.applied,
      tip: async () => chain.tip,
      shows: async (h: string) => chain.shows.has(h),
      numbers: () => 'n',
      note: () => undefined,
      lastAccepted: null as string | null,
      chainTime: async () => chain.time ?? 0
    }
  });

  /* RED WHEN: the deadline releases a booking whose transaction the chain shows, marking spent DUST free. */
  it('at its deadline, a booking the chain shows landed is dropped and never released', async () => {
    const chain = { shows: new Set<string>(['hash-1']), applied: 5n, tip: 5n };
    const r = await rig(chainView(chain));
    r.client.payingFor('acc_one');
    await r.client.addFeeToHandBack({ n: 1 }, soon());
    r.fire();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(
      r.calls.some((c) => c.method === 'revert'),
      'DUST the chain shows spent was released at the deadline'
    ).toBe(false);
  });

  /* RED WHEN: a booking is released at its deadline while the chain read is behind, so a transaction that landed in
   * the blocks not yet read has its DUST marked free. */
  it('at its deadline, a booking is released only once a chain read up to date does not show it', async () => {
    const chain = { shows: new Set<string>(), applied: 5n, tip: 5n, time: Date.now() + 120_000 };
    const r = await rig(chainView(chain));
    r.client.payingFor('acc_one');
    const { finalised: paid } = await r.client.addFeeToHandBack({ n: 1 }, soon());
    chain.tip = 6n;
    r.fire();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(
      r.calls.some((c) => c.method === 'revert'),
      'released while the chain read was behind'
    ).toBe(false);
    chain.applied = 6n;
    r.fire();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(r.calls.filter((c) => c.method === 'revert').map((c) => c.args[0])).toEqual([paid]);
  });

  /*
   * RED WHEN: a booking is released by the server's clock while the newest finalized block is still before the
   * transaction's deadline, so a transaction still in the pool can land on DUST booked again.
   */
  it('a booking is released only once the newest finalized block is past its deadline, never by the clock alone', async () => {
    const deadline = soon();
    const chain = { shows: new Set<string>(), applied: 5n, tip: 5n, time: deadline.getTime() - 1 };
    const r = await rig(chainView(chain));
    r.client.payingFor('acc_one');
    const { finalised: paid } = await r.client.addFeeToHandBack({ n: 1 }, deadline);
    r.fire();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(
      r.calls.some((c) => c.method === 'revert'),
      'released while the chain had not reached the deadline'
    ).toBe(false);
    chain.time = deadline.getTime() + 1;
    r.fire();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(r.calls.filter((c) => c.method === 'revert').map((c) => c.args[0])).toEqual([paid]);
  });

  it('handed-back bookings are bounded by neither their number nor their company, and settle by the chain alone', async () => {
    const r = await rig(chainView({ shows: new Set(), applied: 5n, tip: 5n }));
    r.client.payingFor('acc_one');
    /* RED WHEN: a company's second signer, or a ninth person, is refused a fee the wallet has DUST for. */
    for (let n = 1; n <= 9; n += 1)
      expect(await r.client.addFeeToHandBack({ n }, soon()).catch((e: unknown) => e), String(n)).not.toBeInstanceOf(
        Error
      );
    expect(r.calls.some((c) => c.method === 'revert')).toBe(false);
  });

  it('a service that cannot pay now, or does not answer, is told apart from one that refuses the transaction', async () => {
    const r = await rig();
    const ask = async (answer: () => Promise<Response>) => {
      const client = new RemoteFeeSponsor(new URL(r.base), SECRET, r.codec, answer);
      client.payingFor('acc_one');
      return client.addFeeToHandBack({ n: 1 }, soon()).catch((e: unknown) => e);
    };
    /* RED WHEN: a busy service is told as a refusal, or the time it expects to pay again is lost. */
    const busy = await ask(async () => Response.json({ error: 'busy', until: 7 }, { status: 503 }));
    expect(busy).toMatchObject({ code: 'fee-not-paid', message: 'busy', until: 7 });
    expect(await ask(async () => Promise.reject(new Error('no route')))).toMatchObject({ code: 'fee-not-paid' });
    const refused = await ask(async () => Response.json({ error: 'over the ceiling' }, { status: 422 }));
    expect(refused).toMatchObject({ nothingWasSent: true, message: 'over the ceiling' });
    expect(refused).not.toHaveProperty('code');
  });

  /* RED WHEN: a fee added and handed back is spent when the transaction lands elsewhere and is missing from the record. */
  it('a fee handed back is in the sponsored-fee record once its transaction lands, once', async () => {
    const chain = { shows: new Set<string>(), applied: 5n, tip: 5n };
    const r = await rig(chainView(chain));
    r.client.payingFor('acc_one');
    await r.client.addFeeToHandBack({ n: 1 }, soon());
    chain.shows.add('hash-1');
    r.fire();
    await new Promise((resolve) => setTimeout(resolve, 20));
    r.fire();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(r.records).toEqual([
      expect.objectContaining({ company: 'acc_one', estimated: 10n, actual: 9n, ref: 'hash-1' })
    ]);
  });
});

describe('the rules a fee request is held to', () => {
  const now = Date.parse('2026-09-16T00:00:00Z');
  const ok = { company: 'acc', tx: 'dHg=', ttl: new Date(now + 60_000).toISOString() };

  /* RED WHEN: any one of these checks is removed. */
  it('refuses what it should, and nothing else', () => {
    expect(refusalForFeeRequest(ok, now)).toBeNull();
    expect(String(refusalForFeeRequest({ ...ok, company: '' }, now))).toMatch(/which company/);
    expect(String(refusalForFeeRequest({ ...ok, company: 'x'.repeat(201) }, now))).toMatch(/which company/);
    expect(String(refusalForFeeRequest({ ...ok, tx: undefined }, now))).toMatch(/no transaction/);
    expect(String(refusalForFeeRequest({ ...ok, tx: '' }, now))).toMatch(/no transaction/);
    expect(String(refusalForFeeRequest({ ...ok, ttl: 'soon' }, now))).toMatch(/no deadline/);
    expect(String(refusalForFeeRequest({ ...ok, ttl: new Date(now).toISOString() }, now))).toMatch(/already passed/);
    expect(
      String(refusalForFeeRequest({ ...ok, ttl: new Date(now + LONGEST_DEADLINE_MS + 1).toISOString() }, now))
    ).toMatch(/more than 30 minutes away/);
    expect(refusalForFeeRequest({ ...ok, ttl: new Date(now + LONGEST_DEADLINE_MS).toISOString() }, now)).toBeNull();
    expect(String(refusalForFeeRequest(undefined, now))).toMatch(/which company/);
  });

  /* RED WHEN: the comparison answers true for a wrong or missing secret. */
  it('matches the secret and nothing else', () => {
    expect(secretMatches(SECRET, SECRET)).toBe(true);
    expect(secretMatches(`${SECRET}x`, SECRET)).toBe(false);
    expect(secretMatches('', SECRET)).toBe(false);
    expect(secretMatches(undefined, SECRET)).toBe(false);
  });
});
