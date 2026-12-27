/**
 * Wallet bring-up.
 *
 * This exists because the procedure was written twice and the second copy was
 * missing `await wallet.start(false)` — so the wallet was built, never began
 * syncing, and every fee proof it produced was rejected by the node as `170`.
 * Three runs were spent diagnosing a missing line, and the compiler could not
 * help: calling one fewer method is not a type error.
 *
 * So the tests here are about ORDER and PRESENCE of calls rather than return
 * values. Nothing else can catch the failure that actually happened.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NETWORK } from 'midnight-identity/network';

const removed: string[] = [];
const installs: Array<{ how: string; options?: unknown }> = [];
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

vi.mock('node:fs', async (orig) => ({
  ...(await orig<typeof import('node:fs')>()),
  rmSync: (p: string) => {
    removed.push(String(p));
  }
}));

vi.mock('./indexer-answers.js', () => ({
  networkHeightAt: async (url: string) => {
    tipAskedOf.push(url);
    return 5n;
  }
}));

vi.mock('./dust-wallet.js', () => ({
  buildWalletWithDust: async (...args: any[]) => {
    installs.push({ how: installHow, options: args[5] });
    if (installHow === 'unbuilt')
      throw new Error('the wallet configuration carries no history store, so no wallet was built');
    const { MidnightWalletProvider } = (await import('@midnightntwrk/testkit-js')) as any;
    const wallet = await MidnightWalletProvider.build();
    return {
      wallet,
      installed: { how: installHow, detail: 'stub', ...(installReason ? { reason: installReason } : {}) },
      forkV9: 2000000n
    };
  },
  facadeAtLedger9: async (_facade: unknown, forkV9: bigint) => {
    trace.push(`ledger 9 at ${forkV9}`);
  },
  registrationSidesSynced: async (facade: any, forkV9: bigint) => {
    trace.push(`sides at ${forkV9}`);
    if (neverReads.includes(builds - 1)) return new Promise(() => undefined);
    return facade.waitForSyncedState();
  },
  dustCachePath: () => '/tmp/stub-dust-cache.state',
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
let registered: Array<{ wallet: unknown; key: string; transaction: string }> = [];

vi.mock('vaults-core/midnight/dust-registration.js', () => ({
  registerNightForDust: async (wallet: any, owner: any, options: any) => {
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

vi.mock('@midnightntwrk/testkit-js', () => ({
  MidnightWalletProvider: {
    build: async () => {
      const mine = builds++;
      trace.push(`build#${mine}`);
      dustNow[mine] = dustPerBuild[mine] ?? 0n;
      const dust = () => dustNow[mine]!;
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
  }
}));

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
  removed.length = 0;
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
  it('STARTS the wallet — the omission that cost four runs', async () => {
    dustPerBuild = [7n];
    await bring();
    expect(trace).toContain('start(false)#0');
  });

  it('starts with false, never the testkit sync gate', async () => {
    // `start(true)` runs the testkit's own sync gate and can reach the faucet,
    // which submits.
    dustPerBuild = [7n];
    await bring();
    expect(trace).not.toContain('start(true)#0');
  });

  it('installs dust BEFORE starting, and subscribes AFTER', async () => {
    /*
     * Both halves matter and both were learned by failing. Starting before the
     * dust wallet is installed begins a sync the restored state then has to be
     * reconciled against; subscribing before `start` delivers a state that
     * never changes, which reads exactly like a slow network.
     */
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
    expect(Object.keys(installs[0]!.options as object)).toEqual(['note']);
  });

  it('reads DUST through the method, not a field', async () => {
    // `dust.balance(new Date())`, because dust accrues over time. Reading it as
    // a property returns undefined and every gate downstream passes wrongly.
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
    // The sponsorship test's customer. Waiting for DUST that will never arrive
    // would hang the run.
    const live = await bring({ withDust: false });
    expect(live.dust()).toBe(0n);
    expect(trace).toContain('start(false)#0');
  });

  it('discards a stale cache and rebuilds from scratch', async () => {
    /*
     * The cache saves 284 seconds a run and the risk it adds is a cache that no
     * longer matches the chain — the wallet then sits at zero DUST forever,
     * looking like a slow network. The cache is the only thing that changed, so
     * it is the suspect.
     */
    installHow = 'restored';
    dustPerBuild = [0n, 9n]; // restored wallet finds nothing; the cold one does
    const live = await bring();

    expect(removed).toEqual(['/tmp/stub-dust-cache.state']);
    expect(trace).toContain('build#1');
    expect(trace).toContain('start(false)#1');
    expect(live.dust()).toBe(9n);
  });

  it('reads afresh, and removes the file, when a restored wallet never ends its first read', async () => {
    installHow = 'restored';
    neverReads = [0];
    dustPerBuild = [9n, 9n];
    const live = await bring();
    /* RED WHEN: a kept state that cannot read on stops this run, and every later one from the same file. */
    expect(removed).toEqual(['/tmp/stub-dust-cache.state']);
    expect(trace).toContain('stop#0');
    expect(live.dust()).toBe(9n);
  });

  it('stops, and removes no file, when a wallet read from the chain never ends its first read', async () => {
    neverReads = [0];
    /* RED WHEN: a read from the chain that ran out is started again without end. */
    await expect(bring()).rejects.toThrow(/did not answer within/);
    expect(removed).toEqual([]);
  });

  it('gives a read from the chain half an hour, since a wallet that paid many fees outgrew twelve minutes', () => {
    /* RED WHEN: the wait is cut back below what such a wallet needs. */
    expect(FIRST_READ_WITHIN_MS.fromTheChain).toBeGreaterThanOrEqual(30 * 60_000);
  });

  it('INSTALLS DUST AGAIN ON THE RETRY, because the retry builds a new wallet', async () => {
    /*
     * TURNS RED IF: the install is gated on the first attempt again.
     *
     * THIS TEST USED TO ASSERT THE OPPOSITE, on the reasoning that the cache
     * had just been deleted so re-running the installer "would restore nothing
     * and only cost time". Restoring the cache is half of what the installer
     * does. The other half is the fee floor, and the retry builds a WHOLE NEW
     * wallet — so skipping the install left the library's own dust wallet in
     * place, with an overhead of nothing, and the run went on to submit with a
     * fee that can come out at zero. That path fires precisely when the cache
     * has already misbehaved, which is the worst time to lose the floor
     * silently.
     */
    installHow = 'restored';
    dustPerBuild = [0n, 9n];
    await bring();
    expect(installs).toHaveLength(2);
  });

  /*
   * THE FEE-FLOOR GATE.
   *
   * These five exist because the gate had none. It decides whether a money door
   * runs, and before they were written it could have been deleted whole and
   * every other test in this repository would still have passed.
   */
  it('STOPS the run when no wallet with our DUST wallet could be built at all', async () => {
    // TURNS RED IF: a failed build is caught and a wallet without our DUST
    // wallet, whose fee overhead is nothing, is used instead.
    installHow = 'unbuilt';
    dustPerBuild = [7n];
    await expect(bring()).rejects.toThrow(/no wallet was built/i);
  });

  it('STOPS the run when the floor is KNOWN to disagree', async () => {
    // TURNS RED IF: the gate stops switching on the reason. A floor that is
    // wrong is a defect no re-run clears, and the door must not submit on it.
    installHow = 'refused';
    installReason = 'disagrees';
    dustPerBuild = [7n];
    await expect(bring()).rejects.toThrow(/fee floor in force/i);
  });

  it('STOPS the run when the floor is set to nothing', async () => {
    // TURNS RED IF: 'not-a-floor' is left out of the known-absent set. A floor
    // of zero is reachable from the environment and every other reading agrees
    // with it, so only the reason distinguishes it.
    installHow = 'refused';
    installReason = 'not-a-floor';
    dustPerBuild = [7n];
    await expect(bring()).rejects.toThrow(/fee floor in force/i);
  });

  it('DOES NOT stop the run when the floor merely could not be read back', async () => {
    /*
     * TURNS RED IF: the unknown case is folded in with the known-bad ones.
     *
     * The failure a stop would prevent here is free and loud — a refusal at
     * submission with no fee taken. The failure a stop would CREATE is every
     * money door in this project, this one and the payout door alike, refusing
     * to run because a library renamed a field. The unknown case must not stop
     * anything.
     */
    installHow = 'refused';
    installReason = 'unreadable';
    dustPerBuild = [7n];
    const live = await bring();
    expect(live.dust()).toBe(7n);
  });

  it('treats a refusal carrying NO reason as unknown, not as known-bad', async () => {
    // TURNS RED IF: the fallback is written so that a missing reason stops the
    // run. `undefined !== null` is true, and the first version of this gate was
    // written that way — which stopped the door on exactly the case the comment
    // above it said must never stop it.
    installHow = 'refused';
    installReason = undefined;
    dustPerBuild = [7n];
    const live = await bring();
    expect(live.dust()).toBe(7n);
  });

  it('throws when DUST never arrives and the caller said it must', async () => {
    // Returning a wallet that cannot pay means the failure surfaces later as
    // node rejection 170, which names none of this.
    dustPerBuild = [0n];
    await expect(bring({ requireDust: true })).rejects.toThrow(/no DUST/i);
  });

  /*
   * RED WHEN: a wallet that will pay is handed on with its DUST view behind the network, so a launcher says it is ready.
   */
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

  /*
   * RED WHEN: a wallet that will not pay is refused for a view behind the network, or one at the tip is not said to be.
   */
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
    expect(registered[0]!.key).toBe('own-key#0');
    expect(trace).toContain('submit#0 finalised registration');
    expect(registered[0]!.transaction).toBe('tx-of-0');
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

  /*
   * **THE SHIELDED SCAN.**
   *
   * The dust catch-up above is unconditional because every submitting door
   * needs it. This one is not, and the asymmetry is the design rather than an
   * oversight: only a door that reads a SHIELDED coin needs it, nothing caches
   * shielded state here, so asking for it costs a replay from genesis. Turning
   * it on for everybody would put that in front of every deploy and every
   * measurement door.
   *
   * **What is NOT the caller's is the implementation.** One wait, in
   * `shielded-wallet.ts`, and the deposit door reaches it through this option.
   */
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
    /*
     * The wait is bounded and non-fatal, like the dust catch-up. The refusal
     * belongs at the door that needs the coin, because that door is the only
     * one that can tell *the scan has not caught up* from *there is no such
     * coin* — and a bring-up that threw would print neither.
     */
    dustPerBuild = [7n];
    shieldedCaught = false;
    const live = await bring({ withShielded: true, shieldedTimeoutMs: 20 });
    expect(live.shieldedScan()?.reached).toBe('deadline');
    expect(live.shieldedScan()?.caughtUp).toBe(false);
    expect(live.wallet).toBeTruthy();
  });

  it('waits for the shielded scan even for a wallet that skips dust entirely', async () => {
    // `withDust: false` returns early. A shielded caller taking that path would
    // otherwise get the un-waited read the wait exists to remove.
    const live = await bring({ withDust: false, withShielded: true });
    expect(live.shieldedScan()?.reached).toBe('caught-up');
  });

  it('exposes the wallet from the LAST build, not the discarded one', async () => {
    // `wallet` is a getter for exactly this reason: a caller holding the
    // pre-retry provider would be talking to a wallet that was stopped.
    installHow = 'restored';
    dustPerBuild = [0n, 9n];
    const live = await bring();
    expect(builds).toBe(2);
    expect(live.wallet).toBeTruthy();
    expect(trace).toContain('stop#0');
  });
});
