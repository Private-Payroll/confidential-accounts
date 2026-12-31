/** A wallet's bring-up: which steps it takes, in which order, and which wallet it hands back or refuses. */
import { NETWORK } from 'midnight-identity/network';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** The networks whose saved DUST was set aside, and whether the next move fails. */
const setAside: string[] = [];
let setAsideFails = false;
const installs: { how: string; options?: unknown }[] = [];
let installHow: 'restored' | 'fresh' | 'unbuilt' | 'refused' = 'fresh';
/** The reason a 'refused' carries, which is what the gate switches on. */
let installReason: 'not-a-floor' | 'disagrees' | 'not-applied' | 'unreadable' | undefined;
/** Where the strict DUST wait ends, and what it was asked to read. */
let atTip: { ok: true; applied: bigint; tip: bigint } | { ok: false; why: string } = { ok: true, applied: 5n, tip: 5n };
let tipAskedOf: string[] = [];

/** Every call, in order, so a missing or misordered step is visible. */
let trace: string[] = [];
/** The builds whose first DUST read never ends. */
let neverReads: number[] = [];
let builds = 0;
/** What each built wallet's DUST wallet tells of a spend it found late. */
let lateSpends: AbortController[] = [];

vi.mock('./indexer-answers.js', () => ({
  networkHeightAt: async (url: string) => {
    tipAskedOf.push(url);
    return 5n;
  }
}));

vi.mock('./dust-wallet.js', () => ({
  buildWalletWithDust: async (...args: unknown[]) => {
    installs.push({ how: installHow, options: args[5] });
    if (installHow === 'unbuilt')
      throw new Error('the wallet configuration carries no history store, so no wallet was built');
    const found = new AbortController();
    lateSpends.push(found);
    const payerDust = {
      foundLate: found.signal,
      lastFeeEnds: null,
      noFeeBefore: null,
      chainShowsSpent: () => Promise.resolve(false)
    };
    return {
      wallet: aBuiltWallet(),
      payerDust,
      installed: { how: installHow, detail: 'stub', ...(installReason ? { reason: installReason } : {}) },
      forkV9: 2000000n
    };
  },
  facadeAtLedger9: async (_facade: unknown, forkV9: bigint) => {
    trace.push(`ledger 9 at ${forkV9}`);
  },
  registrationSidesSynced: async (facade: { waitForSyncedState(): Promise<unknown> }, forkV9: bigint) => {
    trace.push(`sides at ${forkV9}`);
    if (neverReads.includes(builds - 1)) return new Promise(() => undefined);
    return facade.waitForSyncedState();
  },
  setSavedDustAside: (_root: string, network: string) => {
    setAside.push(network);
    trace.push('set aside');
    if (setAsideFails) throw new Error('the file did not move');
    return 'dust.state.set-aside';
  },
  dustIndexerHttpOf: () => 'https://indexer.example/graphql',
  describeDustView: (a: bigint | null, t: bigint | null) => `dust applied ${a} of ${t}`,
  waitForDustAtTip: async (_live: unknown, tipNow: () => Promise<bigint>) => {
    trace.push('wait for the DUST view');
    await tipNow();
    return atTip;
  }
}));

/** The DUST each built wallet reports now; a registration may raise it, as generation would. */
let dustNow: bigint[] = [];
/** The DUST a registration makes appear, or none when the generated DUST never comes. */
let dustAfterRegistering = 0n;
/** What each registration was handed: the wallet, the owner of the NIGHT, and its answer. */
let registered: { wallet: unknown; key: string; transaction: string }[] = [];

vi.mock('vaults-core/midnight/dust-registration.js', () => ({
  registerNightForDust: async (
    wallet: unknown,
    owner: { verifyingKey: string },
    options: { send(recipe: string): Promise<string> }
  ) => {
    const mine = builds - 1;
    trace.push(`register#${mine}`);
    const transaction = await options.send('registration');
    registered.push({ wallet, key: owner.verifyingKey, transaction });
    dustNow[mine] = dustAfterRegistering;
    return { registered: 2, fee: 5n, transaction };
  }
}));
/** How much DUST each successive wallet reports. One entry per build. */
let dustPerBuild: bigint[] = [];
/** Whether the shielded scan reports itself caught up. `false` makes the wait run out. */
let shieldedCaught = true;

/** The wallet each build answers, which writes down what is done with it. */
function aBuiltWallet() {
  const mine = builds;
  builds += 1;
  trace.push(`build#${mine}`);
  dustNow[mine] = dustPerBuild[mine] ?? 0n;
  const dust = () => dustNow[mine] ?? 0n;
  let started = false;
  return {
    start: async (gate: boolean) => {
      trace.push(`start(${gate})#${mine}`);
      started = true;
    },
    stop: async () => {
      trace.push(`stop#${mine}`);
    },
    unshieldedKeystore: {
      getPublicKey: () => `own-key#${mine}`,
      signDataAsync: async () => `own-signature#${mine}`
    },
    wallet: {
      waitForSyncedState: async () => {
        trace.push(`synced#${mine}`);
        return { dust: { balance: () => dust() } };
      },
      finalizeRecipe: async (recipe: string) => `finalised ${recipe}`,
      submitTransaction: async (tx: string) => {
        trace.push(`submit#${mine} ${tx}`);
        return `tx-of-${mine}`;
      },
      state: () => {
        trace.push(`subscribe#${mine}${started ? '' : ' BEFORE-START'}`);
        return {
          subscribe: ({ next }: { next: (s: unknown) => void }) => {
            next({
              dust: { balance: () => dust() },
              unshielded: { balances: { NIGHT_TOKEN: 5n }, progress: { isCompleteWithin: () => true } },
              shielded: { progress: { isConnected: shieldedCaught, isCompleteWithin: () => shieldedCaught } }
            });
            return {
              unsubscribe: () => {
                trace.push(`unsubscribe#${mine}`);
              }
            };
          }
        };
      }
    }
  };
}

vi.mock('@midnightntwrk/midnight-js-protocol/v9', () => ({
  unshieldedToken: () => ({ raw: 'NIGHT_TOKEN' })
}));

const { bringUpWallet, FIRST_READ_WITHIN_MS, noDustAfterTheDeadline } = await import('./wallet-bringup.js');

const bring = (opts = {}) =>
  bringUpWallet({}, {}, 'seed', NETWORK, '/tmp', {
    cachedTimeoutMs: 60,
    coldTimeoutMs: 60,
    ...opts
  });

beforeEach(() => {
  trace = [];
  builds = 0;
  neverReads = [];
  dustPerBuild = [];
  setAside.length = 0;
  setAsideFails = false;
  lateSpends = [];
  dustNow = [];
  dustAfterRegistering = 0n;
  registered = [];
  installs.length = 0;
  installHow = 'fresh';
  shieldedCaught = true;
  installReason = undefined;
  atTip = { ok: true, applied: 5n, tip: 5n };
  tipAskedOf = [];
});

describe('bringUpWallet', () => {
  it('starts the wallet', async () => {
    dustPerBuild = [7n];
    await bring();
    /* RED WHEN: the wallet is built and never started, so it reads nothing and every fee proof is refused. */
    expect(trace).toContain('start(false)#0');
  });

  it('starts with false, never the testkit sync gate', async () => {
    /* RED WHEN: the testkit's own sync gate runs, which can reach the faucet and submit. */
    dustPerBuild = [7n];
    await bring();
    expect(trace).not.toContain('start(true)#0');
  });

  it('installs dust BEFORE starting, and subscribes AFTER', async () => {
    /* RED WHEN: a sync begins before our DUST wallet is in, or the state is subscribed to before it can change. */
    dustPerBuild = [7n];
    await bring();
    const start = trace.indexOf('start(false)#0');
    const subscribe = trace.findIndex((t) => t.startsWith('subscribe#0'));
    expect(installs).toHaveLength(1);
    expect(start).toBeGreaterThan(-1);
    expect(subscribe).toBeGreaterThan(start);
    expect(trace.some((t) => t.includes('BEFORE-START'))).toBe(false);
  });

  /* RED WHEN: a wallet is built with anything but the one DUST wallet there is, which syncs by projections. */
  it('builds its wallet with nothing but the note, so every DUST wallet is the projections one', async () => {
    dustPerBuild = [7n];
    await bring();
    expect(installs[0]?.options).toEqual({ note: expect.any(Function) });
  });

  it('reads DUST through the method, not a field', async () => {
    /* RED WHEN: DUST is read as a field, which is undefined, since it grows with time. */
    dustPerBuild = [42n];
    const live = await bring();
    expect(live.dust()).toBe(42n);
    expect(live.night()).toBe(5n);
  });

  /*
   * RED WHEN: a wallet that will not pay is built by the testkit, whose facade reads an unstarted DUST wallet's
   * version and writes for ledger 8; or any wallet is handed on before its facade writes for ledger 9.
   */
  it('builds every wallet with our DUST wallet, and hands none on before the facade writes for ledger 9', async () => {
    const empty = await bring({ withDust: false });
    expect(installs).toHaveLength(1);
    expect(trace.indexOf('ledger 9 at 2000000')).toBeGreaterThan(trace.indexOf('start(false)#0'));
    expect(empty.dust()).toBe(0n);
    trace = [];
    installs.length = 0;
    dustPerBuild = [7n];
    builds = 0;
    await bring();
    expect(trace).toContain('ledger 9 at 2000000');
  });

  it('skips the DUST wait entirely for a wallet that is meant to be empty', async () => {
    /* RED WHEN: a wallet that never pays waits for DUST that never comes. */
    const live = await bring({ withDust: false });
    expect(live.dust()).toBe(0n);
    expect(trace).toContain('start(false)#0');
  });

  it('sets a stale state aside and builds again from scratch', async () => {
    /* RED WHEN: a saved state that no longer matches the chain is read again and again, and the wallet stays without DUST. */
    installHow = 'restored';
    dustPerBuild = [0n, 9n]; // restored wallet finds nothing; the cold one does
    const live = await bring();

    expect(setAside).toEqual([NETWORK]);
    expect(trace).toContain('build#1');
    expect(trace).toContain('start(false)#1');
    expect(live.dust()).toBe(9n);
  });

  it('reads afresh, and sets the saved DUST aside, when a restored wallet never ends its first read', async () => {
    installHow = 'restored';
    neverReads = [0];
    dustPerBuild = [9n, 9n];
    const live = await bring();
    /* RED WHEN: a kept state that cannot read on stops this run, and every later one from the same file. */
    expect(setAside).toEqual([NETWORK]);
    expect(trace).toContain('stop#0');
    expect(live.dust()).toBe(9n);
  });

  it('stops the wallet before its saved DUST is moved, says where it went, and ends with no wallet left running when it cannot', async () => {
    installHow = 'restored';
    dustPerBuild = [0n, 9n];
    const notes: string[] = [];
    await bring({ onNote: (m: string) => notes.push(m) });
    expect(trace.indexOf('stop#0')).toBeLessThan(trace.indexOf('set aside'));
    /* RED WHEN: the operator is not told where the saved DUST went. */
    expect(notes.join('\n')).toContain('dust.state.set-aside');
    builds = 0;
    trace = [];
    setAsideFails = true;
    await expect(bring()).rejects.toThrow('the file did not move');
    /* RED WHEN: a move that fails ends the bring-up and leaves its wallet running. */
    expect(trace).toContain('stop#0');
  });

  it('stops, and sets nothing aside, when a wallet read from the chain never ends its first read', async () => {
    neverReads = [0];
    /* RED WHEN: a read from the chain that ran out is started again without end. */
    await expect(bring()).rejects.toThrow(/did not answer within/);
    expect(setAside).toEqual([]);
  });

  it('gives a read from the chain half an hour, since a wallet that paid many fees outgrew twelve minutes', () => {
    /* RED WHEN: the wait is cut back below what such a wallet needs. */
    expect(FIRST_READ_WITHIN_MS.fromTheChain).toBeGreaterThanOrEqual(30 * 60_000);
  });

  it('INSTALLS DUST AGAIN ON THE RETRY, because the retry builds a new wallet', async () => {
    /* RED WHEN: the second build goes without our DUST wallet, and its fee can come out at nothing. */
    installHow = 'restored';
    dustPerBuild = [0n, 9n];
    await bring();
    expect(installs).toHaveLength(2);
  });

  it('STOPS the run when no wallet with our DUST wallet could be built at all', async () => {
    /* RED WHEN: a failed build is caught, and a wallet with no fee floor is used in its place. */
    installHow = 'unbuilt';
    dustPerBuild = [7n];
    await expect(bring()).rejects.toThrow(/no wallet was built/i);
  });

  it('STOPS the run when the floor is KNOWN to disagree', async () => {
    /* RED WHEN: a wallet whose fee floor is wrong is handed on to pay. */
    installHow = 'refused';
    installReason = 'disagrees';
    dustPerBuild = [7n];
    await expect(bring()).rejects.toThrow(/fee floor in force/i);
  });

  it('STOPS the run when the floor is set to nothing', async () => {
    /* RED WHEN: a floor of zero, which every other reading agrees with, passes. */
    installHow = 'refused';
    installReason = 'not-a-floor';
    dustPerBuild = [7n];
    await expect(bring()).rejects.toThrow(/fee floor in force/i);
  });

  it('DOES NOT stop the run when the floor merely could not be read back', async () => {
    /* RED WHEN: a floor that cannot be read back stops every payment; without one the node refuses and takes no fee. */
    installHow = 'refused';
    installReason = 'unreadable';
    dustPerBuild = [7n];
    const live = await bring();
    expect(live.dust()).toBe(7n);
  });

  it('treats a refusal carrying NO reason as unknown, not as known-bad', async () => {
    /* RED WHEN: a missing reason is read as a known fault, and stops the run. */
    installHow = 'refused';
    installReason = undefined;
    dustPerBuild = [7n];
    const live = await bring();
    expect(live.dust()).toBe(7n);
  });

  it('throws when DUST never arrives and the caller said it must', async () => {
    /* RED WHEN: a wallet that cannot pay is handed on, and the node's refusal is the first anybody hears of it. */
    dustPerBuild = [0n];
    await expect(bring({ requireDust: true })).rejects.toThrow(/no DUST/i);
  });

  /* RED WHEN: a wallet that will pay is handed on with its DUST view behind the network, so a launcher says it is ready. */
  it('stops a wallet that will pay when its DUST view does not reach the network, and stops the wallet', async () => {
    dustPerBuild = [7n];
    atTip = { ok: false, why: "the wallet's view of the network's DUST has not moved for 60 s (dust applied 3 of 9)" };
    await expect(bring({ withDust: true, requireDust: true })).rejects.toThrow(
      /has not moved for 60 s \(dust applied 3 of 9\)/
    );
    expect(trace).toContain('wait for the DUST view');
    expect(trace).toContain('stop#0');
    /* RED WHEN: the network's DUST is read from anywhere but the indexer the installed DUST wallet syncs from. */
    expect(tipAskedOf).toEqual(['https://indexer.example/graphql']);
  });

  /* RED WHEN: a wallet that will not pay is refused for a view behind the network, or one at the tip is not said to be. */
  it('hands back a wallet that will not pay with a warning, and says when the view is caught up', async () => {
    dustPerBuild = [7n, 7n];
    const notes: string[] = [];
    atTip = { ok: false, why: 'behind' };
    await expect(
      bring({ withDust: true, requireDust: false, onNote: (m: string) => notes.push(m) })
    ).resolves.toBeTruthy();
    expect(notes.join('\n')).toMatch(/behind; anything this wallet pays may be refused/);
    atTip = { ok: true, applied: 9n, tip: 9n };
    await bring({ withDust: true, requireDust: true, onNote: (m: string) => notes.push(m) });
    expect(notes.join('\n')).toMatch(/dust wallet caught up: dust applied 9 of 9/);
  });

  /*
   * RED WHEN: a wallet with no DUST is not registered at bring-up, so the fee payer of a new network never gets DUST;
   * or the registration comes after the wait for DUST it is meant to end.
   */
  it('REGISTERS ITS OWN NIGHT when it holds no DUST, after the sync and before the wait for DUST', async () => {
    dustPerBuild = [0n];
    dustAfterRegistering = 9n;
    const live = await bring({ requireDust: true, withDust: true });
    expect(trace.indexOf('register#0')).toBeGreaterThan(trace.indexOf('synced#0'));
    expect(trace.indexOf('synced#0')).toBeGreaterThan(trace.findIndex((t) => t.startsWith('subscribe#0')));
    /* RED WHEN: the registration waits for the whole wallet, not ledger 9 and the unshielded and DUST sides. */
    expect(trace.indexOf('sides at 2000000')).toBe(trace.indexOf('synced#0') - 1);
    expect(live.dust()).toBe(9n);
    /* RED WHEN: the registration is signed by any key but this wallet's own, or sent through any wallet but its own. */
    expect(registered).toHaveLength(1);
    expect(registered[0]?.key).toBe('own-key#0');
    expect(trace).toContain('submit#0 finalised registration');
    expect(registered[0]?.transaction).toBe('tx-of-0');
  });

  /* RED WHEN: a wallet that already holds DUST registers again, which spends a fee for nothing. */
  it('registers nothing when the wallet already holds DUST', async () => {
    dustPerBuild = [7n];
    await bring({ requireDust: true, withDust: true });
    expect(trace).toContain('synced#0');
    expect(registered).toEqual([]);
  });

  /* RED WHEN: a registration whose DUST never comes hands back a wallet that will pay, instead of refusing. */
  it('STILL REFUSES when the DUST does not come after the registration', async () => {
    dustPerBuild = [0n];
    dustAfterRegistering = 0n;
    await expect(bring({ requireDust: true })).rejects.toThrow(/no DUST/i);
    expect(registered).toHaveLength(1);
  });

  /* RED WHEN: a wallet with no NIGHT is told its DUST failed to sync, when nothing could ever have been registered. */
  it('names the cause that fits when DUST never comes: no NIGHT to register, or a view that did not catch up', async () => {
    expect(noDustAfterTheDeadline(0n)).toMatch(
      /holds no NIGHT[\s\S]*What resolves it: send NIGHT to this wallet's address/u
    );
    expect(noDustAfterTheDeadline(0n)).not.toMatch(/failing to sync/u);
    expect(noDustAfterTheDeadline(5n)).toMatch(/holds 5 NIGHT, registered for DUST generation[\s\S]*failing to sync/u);
    dustPerBuild = [0n];
    await expect(bring({ requireDust: true })).rejects.toThrow(/holds 5 NIGHT/u);
  });

  /* RED WHEN: a wallet meant to be empty is synced or registered. */
  it('registers nothing for a wallet that skips dust entirely', async () => {
    await bring({ withDust: false });
    expect(trace.some((t) => t.startsWith('synced#') || t.startsWith('register#'))).toBe(false);
  });

  it('returns a usable wallet without DUST when the caller allows it', async () => {
    dustPerBuild = [0n];
    const live = await bring({ requireDust: false });
    expect(live.dust()).toBe(0n);
    expect(live.wallet).toBeTruthy();
  });

  /* RED WHEN: every bring-up waits for a scan that only a reader of shielded coins needs. */
  it('does NOT wait for the shielded scan unless the caller asks', async () => {
    dustPerBuild = [7n];
    const live = await bring();
    expect(live.shieldedScan()).toBeNull();
  });

  it('waits for the shielded scan when the caller asks, and reports what it concluded', async () => {
    dustPerBuild = [7n];
    const live = await bring({ withShielded: true });
    const scan = live.shieldedScan();
    expect(scan?.reached).toBe('caught-up');
    expect(scan?.caughtUp).toBe(true);
  });

  it('RETURNS A WALLET when the shielded scan runs out, rather than throwing', async () => {
    /* RED WHEN: a scan not finished in time throws, though only its caller knows whether that matters. */
    dustPerBuild = [7n];
    shieldedCaught = false;
    const live = await bring({ withShielded: true, shieldedTimeoutMs: 20 });
    expect(live.shieldedScan()?.reached).toBe('deadline');
    expect(live.shieldedScan()?.caughtUp).toBe(false);
    expect(live.wallet).toBeTruthy();
  });

  it('waits for the shielded scan even for a wallet that skips dust entirely', async () => {
    /* RED WHEN: a wallet without DUST is handed on before its shielded coins are read. */
    const live = await bring({ withDust: false, withShielded: true });
    expect(live.shieldedScan()?.reached).toBe('caught-up');
  });

  it('hands back the wallet of the last build, and its word on a spend found late, not those of the one it stopped', async () => {
    installHow = 'restored';
    dustPerBuild = [0n, 9n];
    const live = await bring();
    expect(builds).toBe(2);
    expect(live.wallet.unshieldedKeystore.getPublicKey()).toBe('own-key#1');
    lateSpends[0]?.abort();
    /* RED WHEN: the wallet handed back is the stopped one, or a spend found late is listened for on that one. */
    expect(live.payerDust.foundLate.aborted).toBe(false);
    lateSpends[1]?.abort();
    expect(live.payerDust.foundLate.aborted).toBe(true);
    expect(trace).toContain('stop#0');
  });
});
