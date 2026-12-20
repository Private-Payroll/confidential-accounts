import { beforeEach, describe, expect, it, vi } from 'vitest';

/* The registry the removal's hook is read from reads the page's address when it loads. */
vi.hoisted(() => {
  Object.assign(globalThis, {
    window: {
      location: { hostname: 'localhost', origin: 'http://localhost', protocol: 'http:', href: 'http://localhost/' },
      addEventListener: () => undefined,
      removeEventListener: () => undefined
    }
  });
});
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import type { AccountHoldersRead } from 'midnight-identity/profile/records-key';

import type { AccountRead, CommitteeReads } from '../../../../packages/web-shared/src/committee-reads.js';
import type { OpenedAccount } from '../../../../packages/web-shared/src/company-judges.js';
import type { RunKept, SecretKeptHere } from '../../../../packages/web-shared/src/vault-doors.js';
import { standIn } from '../../../../packages/web-shared/src/vault-operation.test-support.js';
import type { DirectoryHere } from '../../../../packages/web-shared/src/vault-page-doors.js';
import type { VaultBuilderClient } from '../../../../packages/web-shared/src/vault-worker-client.js';
import { type Hex, signingPublicKeyOf, toHex } from '../../../../src/core/crypto.js';
import { newNonceSecret, openNonceSecrets, startNonceSecret } from '../../../../src/midnight/company-nonce-secret.js';
import { sealSecretCopy, type SecretReader } from '../../../../src/midnight/on-chain-seal.js';
import { directoryEntry } from '../../../../src/midnight/record-manifest.js';
import type { DirectoryVersionHeld } from '../../../../src/midnight/records-held.js';
import type { WireRecord } from '../../../../src/midnight/sealed-record-wire.js';
import type { DirectoryFiling, RotateChange } from '../../../../src/midnight/seat-directory.js';
import { MemorySealedPoolStore, type SealedPool } from '../../../../src/midnight/vault-pool.js';
import { type ASeat, aSeat, readerOf } from '../../../../src/testing/a-seat-that-opens-its-own-copy.js';
import { accountAddressFrom } from '../../../../src/testing/branded-ids.js';
import type { CompanyChain, CompanyReach } from './company-reach.js';
import type { StepContext } from './definition.js';
import type { AfterRemovalCarried } from './remove-signer.js';
import type { VaultDoorsReach } from './vault-doors-here.js';

/*
 * The rotation and the removal's waits run as built; only the chain's steps a secret run takes and the vault's reads
 * stand in, over one stand-in chain, as `a-vaults-secret-is-changed-after-a-removal.test.ts` follows them on contracts.
 */

const chain = vi.hoisted(() => ({
  commitment: '',
  written: '',
  secret: '',
  copiesTo: [] as string[],
  removals: 0,
  stayers: [] as SecretReader[],
  approvals: 1,
  needed: 1,
  pending: null as null | { secret: string; readers: string[]; previous: string },
  raised: [] as string[],
  set: 0,
  copies: 0,
  doors: null as unknown,
  admitted: null as null | Set<string>,
  /** The vaults the account retired, each with what its private side reads as: notes, none, or a read that fails. */
  retired: [] as { vault: string; notes: string[] | Error }[],
  /** Whether the rotation's read of each vault found it among the vaults the company holds for the change. */
  held: new Map<string, boolean>(),
  /** The account's removal count when the run that set each commitment was raised. */
  setAt: new Map<string, number>()
}));
const commitmentOf = vi.hoisted(() => (secret: string) => `c${secret.split('').reverse().join('').slice(1)}`);
const runOnChain = vi.hoisted(() => () => ({
  proposal: 'p1',
  open: true,
  inWindow: true,
  beforeARemoval: false,
  approvals: chain.approvals,
  needed: chain.needed,
  approvedHere: true
}));
const treeOf = vi.hoisted(
  () =>
    (
      vault: string,
      secret: string,
      readers: readonly string[],
      previous: string,
      seal: (v: string, s: string, r: string) => string[]
    ) => ({
      vault,
      commitment: commitmentOf(secret),
      previous,
      copies: readers.map((reader) => ({ reader, parts: seal(vault, secret, reader), path: [] }))
    })
);
const SEAT = { ada: 'a1'.repeat(32), bo: 'a2'.repeat(32), carol: 'a3'.repeat(32), dan: 'a5'.repeat(32) };
/* Each seat with the sealing key it published and the opener of its own copies its wallet holds. */
const ADA = aSeat(1, SEAT.ada);
const BO = aSeat(2, SEAT.bo);
const CAROL = aSeat(3, SEAT.carol);
const seal = (vault: string, secret: string, reader: string) =>
  sealSecretCopy({
    vault: vault as Hex,
    secret: secret as Hex,
    reader: reader as Hex,
    sealingKey: [ADA, BO, CAROL].find((x) => x.seat === reader)!.sealingKey
  }).map((p) => toHex(p));

vi.mock('../../../../packages/web-shared/src/vault-read-here.js', async (orig) => ({
  ...(await orig<object>()),
  theVaultReadForItsStart: async (
    doors: {
      onChain?: (v: string) => Promise<{ holders: { adoptedVaults: string[] } }>;
      retiredAdmitted?: readonly string[];
    },
    vault: string
  ) => {
    if (doors.onChain !== undefined) {
      chain.held.set(
        vault,
        (await doors.onChain(vault)).holders.adoptedVaults.includes(vault) ||
          (doors.retiredAdmitted ?? []).includes(vault)
      );
    }
    return { view: { onChain: true, state: 'S', nonceCommitment: chain.commitment }, refusal: null };
  }
}));
vi.mock('../../../../packages/web-shared/src/removals-on-the-chain.js', () => ({
  removalsOnTheChainHere: async () => chain.removals
}));
vi.mock('../../../../packages/web-shared/src/vault-secret-run-record.js', async (orig) => ({
  ...(await orig<object>()),
  heldSecretsOf: async () => []
}));
vi.mock('../../../../packages/web-shared/src/vault-start-steps.js', async (orig) => ({
  ...(await orig<object>()),
  standingNow: async (_d: unknown, _v: unknown, run: { secret: string }) => ({
    run: { commitment: commitmentOf(run.secret) },
    standing: {
      secret: {
        rootIsThisRuns: true,
        run: chain.pending !== null && chain.pending.secret === run.secret ? runOnChain() : null
      }
    }
  })
}));
vi.mock('../../../../packages/web-shared/src/vault-secret-run.js', async (orig) => ({
  ...(await orig<object>()),
  readersNow: async () => chain.stayers,
  raiseASecretRunHere: async (
    doors: { secretKeptHere: { keepRun(v: string, r: unknown): Promise<void> } },
    vault: string,
    secret: string
  ) => {
    chain.raised.push(secret);
    chain.setAt.set(commitmentOf(secret), chain.removals);
    const readers = chain.stayers.map((r) => r.seat);
    chain.pending = { secret, readers, previous: chain.commitment };
    await doors.secretKeptHere.keepRun(vault, treeOf(vault, secret, readers, chain.commitment, seal));
    return { at: { standing: { secret: { run: runOnChain() } } }, run: { ...chain.pending }, said: null };
  },
  secretRunApprovedHere: async (_d: unknown, _v: unknown, at: unknown) => {
    chain.approvals += 1;
    return at;
  },
  secretSetHere: async (_d: unknown, _v: unknown, at: object, run: { secret: string; readers: string[] }) => {
    chain.commitment = commitmentOf(run.secret);
    chain.secret = run.secret;
    chain.copiesTo = [...run.readers];
    chain.set += 1;
    return { ...at, run: {} };
  },
  everyCopyWritten: async () => {
    chain.written = chain.commitment;
    chain.copies += 1;
  }
}));
vi.mock('./vault-doors-here.js', async (orig) => ({ ...(await orig<object>()), vaultDoorsFor: () => chain.doors }));
vi.mock('./upkeep-rotation-doors.js', async (orig) => ({
  ...(await orig<object>()),
  rotationDoorsIn: async () => ({
    leaving: async () => new Set<string>(),
    ...(chain.admitted === null ? {} : { admitted: async () => chain.admitted! })
  })
}));

const { afterARemoval } = await import('./registry.js');
const { vaultSecretsChangedHere, toldOf, stillOwed } = await import('./vault-secrets-changed-here.js');

const VAULT = 'ab'.repeat(32) as Hex;
const FUNDED = 'f1'.repeat(32);
const EMPTY = 'e1'.repeat(32);
const UNREAD = 'u1'.repeat(32);
const SIGNING = '11'.repeat(32);
const MINE = signingPublicKeyOf(SIGNING as Hex).toLowerCase();

const storesFor = () => {
  const s = new Map<WireRecord, MemorySealedPoolStore>();
  return (r: WireRecord) => s.get(r) ?? s.set(r, new MemorySealedPoolStore()).get(r)!;
};
/** A wallet's kept secrets and runs, in memory. */
const aWallet = () => {
  const kept = new Map<string, SealedPool>();
  const runs = new Map<string, RunKept[]>();
  return {
    kept,
    runs,
    keep: async (v: Hex, r: SealedPool) => {
      kept.set(v, r);
    },
    held: async (v: Hex) => kept.get(v) ?? null,
    drop: async (v: Hex) => {
      kept.delete(v);
    },
    keepRun: async (v: Hex, r: RunKept) => {
      runs.set(`${v}:${r.commitment}`, [...(runs.get(`${v}:${r.commitment}`) ?? []), r]);
    },
    runHeld: async (v: Hex, c: Hex) => runs.get(`${v}:${c}`)?.at(-1) ?? null,
    runsHeld: async (v: Hex, c: Hex) => runs.get(`${v}:${c}`) ?? []
  };
};
/** This wallet's device: the vault's doors as the wallet builds them, for the seat `as`, opening its own copies. */
const aDevice = (as: ASeat) => {
  const records = storesFor();
  const wallet = aWallet();
  chain.doors = {
    me: {
      signerId: as.seat,
      wrappingSecret: '01'.repeat(32),
      companyKey: new Uint8Array(32).fill(0x40),
      ownCopy: as.open
    },
    records,
    secretKeptHere: wallet,
    material: { signingSecret: SIGNING },
    account: 'ac'.repeat(32),
    onChain: async () => ({ holders: { adoptedVaults: [VAULT] } }),
    indexer: async () => ({ indexerUri: 'https://indexer.example', indexerWsUri: 'wss://indexer.example' }),
    builder: {
      vaultOnChain: async (i: { vault: string }) => {
        const notes = chain.retired.find((x) => x.vault === i.vault)?.notes ?? [];
        if (notes instanceof Error) throw notes;
        return {
          onChain: true,
          state: 'S',
          notes,
          publicBalances: [],
          notesFromThisBuild: true,
          everCreated: [],
          account: 'ac'.repeat(32),
          started: true
        };
      },
      /* The account at one block, and the sealing key each seat published on it. */
      chainAtOneBlock: async () => ({
        blockHash: 'B',
        vaultState: 'V',
        zswapState: 'Z',
        parameters: 'P',
        accountState: 'A'
      }),
      sealingKeys: async (_state: string, seats: readonly string[]) =>
        seats.map((s) => {
          const k = [ADA, BO, CAROL].find((x) => x.seat === s.toLowerCase());
          return k === undefined ? null : toHex(k.sealingKey);
        }),
      secretSetAt: async (i: { commitment: string }) => chain.setAt.get(i.commitment) ?? 0,
      secretIsTheVaults: async (i: { secret: string }) => commitmentOf(i.secret) === chain.commitment,
      ownChainCopy: async (i: { reader: string; of: string }) => ({
        commitment: i.of === 'commitment' ? chain.commitment : chain.written,
        parts:
          chain.written === chain.commitment && chain.copiesTo.includes(i.reader.toLowerCase())
            ? seal(VAULT, chain.secret, i.reader)
            : null
      })
    }
  };
  return { records, wallet };
};
/** The vault started: its first secret filed for Ada, Bo and Carol and set on the chain with every copy written. */
const started = (records: ReturnType<typeof storesFor>) => {
  const first = startNonceSecret(VAULT, [ADA, BO, CAROL].map(readerOf), 0);
  void records('nonce-secret').put(VAULT, first);
  const s1 = openNonceSecrets(first, VAULT, ADA).secrets[0]!;
  Object.assign(chain, {
    commitment: commitmentOf(s1),
    written: commitmentOf(s1),
    secret: s1,
    copiesTo: [ADA, BO, CAROL].map((x) => x.seat)
  });
  return s1;
};
const newest = async (records: ReturnType<typeof storesFor>, who: ASeat) =>
  openNonceSecrets((await records('nonce-secret').get(VAULT))!, VAULT, who);

const accountOf = accountAddressFrom('c0'.repeat(32));
const readersOnly = (reads: () => CommitteeReads) => standIn<VaultBuilderClient>({ superAdmins: { reads } });
const accountRead = (retired: readonly string[]) =>
  readersOnly(() =>
    standIn<CommitteeReads>({
      accountAt: async () => standIn<AccountRead>({ authority: {}, vaults: { adopted: [VAULT], retired } })
    })
  );
const versionsHeld = (versions: readonly number[]) =>
  new Map(versions.map((v) => [v, standIn<DirectoryVersionHeld>({})] as const));
/** The directory this wallet believes: this device's seat is `mine`, with `entered`; the chain holds `held`. */
const believing = (mine: { seat: string; retired?: number }, held: readonly string[], entered: readonly string[]) =>
  standIn<DirectoryHere>({
    dir: {
      seats: [
        {
          seat: mine.seat,
          signingKey: MINE,
          wrappingKey: '00'.repeat(32),
          role: 'admin' as const,
          retired: mine.retired === undefined ? null : true,
          retiredAt: mine.retired
        },
        ...entered.map((seat) => ({
          seat,
          signingKey: `k${seat}`,
          wrappingKey: '00'.repeat(32),
          role: 'admin' as const,
          retired: null
        }))
      ],
      rotations: []
    },
    holders: { seats: held, approvals: 1, seatBar: 1 },
    records: { directory: versionsHeld([]) }
  });
const judgesOf = (directory: () => DirectoryHere) =>
  standIn<CompanyReach['judges']>({ directoryHereFor: () => async () => directory() });
/** The company as this wallet reads it, with `over` read differently when a test needs it. */
const companyRead = (
  mine: { seat: string; retired?: number },
  held: readonly string[],
  entered: readonly string[] = held.filter((s) => s !== mine.seat),
  over: Partial<CompanyReach> = {}
) =>
  standIn<CompanyReach>({
    accountId: 'acc_1',
    label: drawCompanyLabel(),
    account: accountOf,
    companyKeys: {},
    roster: async () => standIn<OpenedAccount>({}),
    holders: async () => standIn<AccountHoldersRead>({ seats: held, adoptedVaults: [VAULT], approvals: 1, seatBar: 1 }),
    chain: standIn<CompanyChain>({
      indexer: { indexerUri: 'https://indexer.example', indexerWsUri: 'wss://indexer.example' }
    }),
    builder: accountRead([VAULT, ...chain.retired.map((x) => x.vault)]),
    judges: judgesOf(() => believing(mine, held, entered)),
    ...over
  });
const ctx = standIn<StepContext>({ person: 'usr_a', tell: () => undefined });
const removed = (leaf: string): Parameters<AfterRemovalCarried>[2] => ({
  leaf,
  round: { id: 'prp_1', chainId: 'dd'.repeat(32) }
});
const NOTHING_KEPT = standIn<VaultDoorsReach>({});
/** Who is leaving and the directory's filings, as a change after a removal reads them: no one, and none filed. */
const NO_REMOVAL = { leaving: async () => new Set<string>(), filings: async () => [] };
const hook = afterARemoval({
  secrets: () => standIn<SecretKeptHere>({}),
  pause: async () => undefined,
  indexerHttp: 'https://indexer.example'
}).afterCarried;

beforeEach(() => {
  Object.assign(chain, {
    removals: 1,
    stayers: [ADA, BO].map(readerOf),
    approvals: 1,
    needed: 1,
    pending: null,
    raised: [],
    set: 0,
    copies: 0,
    admitted: null,
    setAt: new Map(),
    retired: [],
    held: new Map()
  });
});

describe("THE REMOVAL'S HOOK, RUN FOR REAL, CHANGES THE VAULT SECRET ONLY ON A WALLET WHOSE SEAT STAYS", () => {
  it('the wallet of the seat that left makes no secret, raises nothing and files nothing, whether or not its directory shows it retired yet', async () => {
    const { records, wallet } = aDevice(CAROL);
    started(records);
    const notYet = await hook(
      ctx,
      companyRead({ seat: SEAT.carol }, [SEAT.ada, SEAT.bo, SEAT.carol]),
      removed(SEAT.carol)
    );
    const retired = await hook(
      ctx,
      companyRead({ seat: SEAT.carol, retired: 4 }, [SEAT.ada, SEAT.bo]),
      removed(SEAT.carol)
    );
    /* RED WHEN: the wallet of the seat that left makes, keeps, raises or files a new secret it could then open. */
    expect([
      chain.raised.length,
      wallet.kept.size,
      wallet.runs.size,
      (await records('nonce-secret').versions(VAULT)).length
    ]).toEqual([0, 0, 0, 1]);
    expect([notYet, retired]).toEqual(
      [0, 0].map(() => ({ vaultsRotated: 0, vaultsAwaiting: 0, vaultsOwed: 0, vaultsWaiting: 1, vaultsNotChanged: 0 }))
    );
  });

  it('the wallet of a seat that stays leaves the vault on a new secret the seat that left cannot open', async () => {
    const { records } = aDevice(ADA);
    started(records);
    const told = await hook(ctx, companyRead({ seat: SEAT.ada }, [SEAT.ada, SEAT.bo]), removed(SEAT.carol));
    /* RED WHEN: the hook, run for real on a staying seat's wallet, stops short of the new secret. */
    expect(told).toEqual({ vaultsRotated: 1, vaultsAwaiting: 0, vaultsOwed: 0, vaultsWaiting: 0, vaultsNotChanged: 0 });
    await expect(newest(records, CAROL)).rejects.toThrow(/no copy is sealed/);
  });

  it('a seat taken by address and admitted while the company key is owed its change holds every vault until its entry is filed and the key changed', async () => {
    const { records } = aDevice(ADA);
    started(records);
    chain.admitted = new Set([SEAT.dan]);
    const entry = (seat: string, retiredAt?: number) => ({
      seat,
      signingKey: seat === SEAT.ada ? MINE : `k${seat}`,
      wrappingKey: '00'.repeat(32),
      role: 'admin' as const,
      retired: retiredAt === undefined ? null : (true as const),
      retiredAt
    });
    /*
     * Carol's retirement is filed and anchored at version 3; the chain now holds Ada, Bo and Dan, whom the roster
     * admitted by address.
     */
    const read = (danEntered: boolean, keyChanged: boolean) =>
      companyRead({ seat: SEAT.ada }, [SEAT.ada, SEAT.bo, SEAT.dan], undefined, {
        judges: judgesOf(() =>
          standIn<DirectoryHere>({
            dir: {
              seats: [entry(SEAT.ada), entry(SEAT.bo), entry(SEAT.carol, 3), ...(danEntered ? [entry(SEAT.dan)] : [])],
              rotations: keyChanged ? [{ version: 4, by: SEAT.ada }] : []
            },
            holders: { seats: [SEAT.ada, SEAT.bo, SEAT.dan], approvals: 1, seatBar: 1 },
            records: { directory: versionsHeld(keyChanged ? [3, 4] : [3]) }
          })
        )
      });
    const rotation = async () => ({ ...NO_REMOVAL, admitted: async () => chain.admitted! });
    const press = async (r: CompanyReach) =>
      (await vaultSecretsChangedHere(ctx, r, NOTHING_KEPT, await rotation(), 'raise', { leaf: SEAT.carol }))[0]!;
    /*
     * RED WHEN: a new key or vault secret is made while the chain holds a seat the roster admitted and the directory
     * has no entry for.
     */
    expect(await press(read(false, false))).toMatchObject({
      state: 'waits',
      why: expect.stringMatching(/files its entry first/)
    });
    expect(await press(read(true, false))).toMatchObject({
      state: 'waits',
      why: expect.stringMatching(/company's key is changed first/)
    });
    expect(chain.raised).toEqual([]);
    /*
     * RED WHEN: the vault's secret is not changed once the admitted seat is entered and the company's key changed after
     * the removal.
     */
    expect(await press(read(true, true))).toMatchObject({ state: 'rotated' });
  });
});

describe("A VAULT'S SECRET AFTER A REMOVAL THE CHAIN CARRIED WITH NO RETIREMENT FILED WAITS ONLY FOR THE KEY'S REPAIR", () => {
  it("the vault waits while the removed seat holds the company's key, and changes once a repair leaves it out", async () => {
    const { records } = aDevice(ADA);
    started(records);
    const entry = (seat: string) => ({
      seat,
      signingKey: seat === SEAT.ada ? MINE : `k${seat}`,
      wrappingKey: '00'.repeat(32),
      role: 'admin' as const,
      retired: null
    });
    /* Carol is off the chain with her removal recorded, and no retirement of her is ever filed. */
    const seats = [entry(SEAT.ada), entry(SEAT.bo), entry(SEAT.carol)];
    const repair: DirectoryFiling = {
      company: 'acc_1',
      version: 1,
      change: standIn<RotateChange>({
        kind: 'rotate',
        epoch: 1,
        wraps: [SEAT.ada, SEAT.bo].map((seat) => ({ seat, sealed: '00' }))
      })
    };
    const read = (repaired: boolean) =>
      companyRead({ seat: SEAT.ada }, [SEAT.ada, SEAT.bo], undefined, {
        judges: judgesOf(() =>
          standIn<DirectoryHere>({
            dir: { seats, rotations: repaired ? [{ version: 1, epoch: 1, by: SEAT.ada }] : [] },
            holders: { seats: [SEAT.ada, SEAT.bo], approvals: 1, seatBar: 1 },
            records: {
              directory: new Map(
                repaired ? [[1, standIn<DirectoryVersionHeld>({ digest: directoryEntry(repair).digest })]] : []
              )
            },
            retiredOnChain: (seat: string) => (seat === SEAT.carol ? 'ee'.repeat(32) : null),
            at: () => standIn<ReturnType<DirectoryHere['at']>>({ dir: { seats }, digests: [] })
          })
        )
      });
    const rotation = { leaving: async () => new Set<string>(), filings: async () => [repair] };
    const press = async (r: CompanyReach) =>
      (await vaultSecretsChangedHere(ctx, r, NOTHING_KEPT, rotation, 'raise'))[0]!;
    /* RED WHEN: a new vault secret is made while a seat the chain removed still holds the company's key in force. */
    expect(await press(read(false))).toMatchObject({
      state: 'waits',
      why: expect.stringMatching(/company's key is changed first/)
    });
    expect(chain.raised).toEqual([]);
    /* RED WHEN: once a repair leaving the removed seat out is anchored, the vault still waits on a retirement never filed. */
    expect(await press(read(true))).toMatchObject({ state: 'rotated' });
    await expect(newest(records, CAROL)).rejects.toThrow(/no copy is sealed/);
  });
});

describe('A RETIRED VAULT THAT MAY HOLD PRIVATE MONEY HAS ITS SECRET CHANGED WITH THE OTHERS', () => {
  it('a retired vault holding notes, or whose notes could not be read, is changed beside the adopted ones; an empty one is not', async () => {
    aDevice(ADA);
    chain.retired = [
      { vault: FUNDED, notes: ['n1'] },
      { vault: EMPTY, notes: [] },
      { vault: UNREAD, notes: new Error('the indexer did not answer') }
    ];
    const changed = await vaultSecretsChangedHere(
      ctx,
      companyRead({ seat: SEAT.ada }, [SEAT.ada, SEAT.bo]),
      NOTHING_KEPT,
      NO_REMOVAL,
      'finish'
    );
    /*
     * RED WHEN: a retired vault's private money stays on a secret the signer who left can open, or one whose notes
     * could not be read is passed over as empty, or one both adopted again and listed as retired is changed twice.
     */
    expect(changed.map((v) => v.vault)).toEqual([VAULT, FUNDED, UNREAD]);
    /*
     * RED WHEN: the change reads a retired vault as one the company does not hold, so the device refuses to change its
     * secret.
     */
    expect([...chain.held]).toEqual([
      [VAULT, true],
      [FUNDED, true],
      [UNREAD, true]
    ]);
  });
});

describe('THE RETIRED VAULTS HANDED IN ARE NOT READ AGAIN', () => {
  it("a change handed the retired vaults changes the adopted ones even when the account's list of retired vaults cannot be read", async () => {
    aDevice(ADA);
    const unread = companyRead({ seat: SEAT.ada }, [SEAT.ada, SEAT.bo], undefined, {
      builder: readersOnly(() =>
        standIn<CommitteeReads>({
          accountAt: async () => {
            throw new Error('the indexer did not answer');
          }
        })
      )
    });
    const changed = await vaultSecretsChangedHere(ctx, unread, NOTHING_KEPT, NO_REMOVAL, 'finish', { retired: [] });
    /*
     * RED WHEN: the change reads the retired vaults again though it was handed them, so a list it cannot read stops
     * every adopted vault's change.
     */
    expect(changed.map((v) => v.vault)).toEqual([VAULT]);
  });
});

describe('A PRESS NAMING ONE RETIRED VAULT CHANGES ITS SECRET AS THE EVERY-VAULT CHANGE DOES', () => {
  it('a named retired vault that holds notes, or whose notes could not be read, is read as held for the change; an empty one is not', async () => {
    aDevice(ADA);
    chain.retired = [
      { vault: FUNDED, notes: ['n1'] },
      { vault: EMPTY, notes: [] },
      { vault: UNREAD, notes: new Error('the indexer did not answer') }
    ];
    const press = async (vault: string) =>
      await vaultSecretsChangedHere(
        ctx,
        companyRead({ seat: SEAT.ada }, [SEAT.ada, SEAT.bo]),
        NOTHING_KEPT,
        NO_REMOVAL,
        'raise',
        { vault: vault as Hex }
      );
    for (const v of [FUNDED, EMPTY, UNREAD]) expect((await press(v)).map((x) => x.vault)).toEqual([v]);
    /*
     * RED WHEN: a press naming a retired vault holding private money, or whose notes could not be read, reads it as a
     * vault the company does not hold, so its secret is never changed; or an empty retired vault is read as held.
     */
    expect([...chain.held]).toEqual([
      [FUNDED, true],
      [EMPTY, false],
      [UNREAD, true]
    ]);
  });
});

describe("THE UPKEEP FINISHES A VAULT SECRET'S CHANGE THAT STOPPED PART WAY, AND NEVER RAISES OR APPROVES", () => {
  const finish = (r: CompanyReach) => vaultSecretsChangedHere(ctx, r, NOTHING_KEPT, NO_REMOVAL, 'finish');

  it('a change stopped after the new secret was set has its copies written and its record filed', async () => {
    const { records, wallet } = aDevice(ADA);
    const s1 = started(records);
    const s2 = newNonceSecret();
    await wallet.keepRun(VAULT, standIn<RunKept>(treeOf(VAULT, s2, [ADA.seat, BO.seat], chain.commitment, seal)));
    /* The chain holds the new secret; no copy of it is written yet, so the vault is paused. */
    Object.assign(chain, { commitment: commitmentOf(s2), secret: s2, copiesTo: [ADA.seat, BO.seat] });
    /* Its run was raised after Carol's removal. */
    chain.setAt.set(commitmentOf(s2), chain.removals);
    const changed = await finish(companyRead({ seat: SEAT.ada }, [SEAT.ada, SEAT.bo]));
    /*
     * RED WHEN: the upkeep leaves the vault paused on unwritten copies, or raises a new run instead of finishing this
     * one.
     */
    expect(changed.map((v) => v.did)).toEqual([['copies written', 'new secret filed']]);
    expect([chain.written === chain.commitment, chain.raised.length, chain.approvals]).toEqual([true, 0, 1]);
    expect((await newest(records, BO)).secrets).toEqual([s1, s2]);
    expect([toldOf(changed).vaultsRotated, stillOwed(changed)]).toEqual([1, false]);
  });

  it('a run this wallet raised and kept, approved since by another seat, is carried with no raise and no approval from here', async () => {
    const { records } = aDevice(ADA);
    started(records);
    chain.needed = 2;
    const read = companyRead({ seat: SEAT.ada }, [SEAT.ada, SEAT.bo]);
    const raised = await hook(ctx, read, removed(SEAT.carol));
    expect(raised).toEqual({
      vaultsRotated: 0,
      vaultsAwaiting: 1,
      vaultsOwed: 0,
      vaultsWaiting: 0,
      vaultsNotChanged: 0
    });
    /* Bo approves the run in his own wallet. */
    chain.approvals = 2;
    const changed = await finish(read);
    /* RED WHEN: the upkeep raises a run again, approves one, or leaves an approved run kept in the wallet uncarried. */
    expect(changed.map((v) => v.did)).toEqual([['new secret set', 'new secret filed']]);
    expect([chain.raised.length, chain.approvals, chain.set]).toEqual([1, 2, 1]);
    await expect(newest(records, CAROL)).rejects.toThrow(/no copy is sealed/);
  });
});
