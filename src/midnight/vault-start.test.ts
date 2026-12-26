/** How far a vault's start has got, read off its two ledgers stood in by maps, and the start made the same way each time,
 * with the contracts' own functions. */
import { sha256 } from '@noble/hashes/sha2.js';
import { type Proposal, ProposalKind, pureCircuits as P } from 'vaults-contracts/account';
import { pureCircuits as V } from 'vaults-contracts/vault';
import { fromHex, toHex } from 'vaults-core/core/crypto.js';
import { cellsOf, ChainCellsRefused, SEALING_KEY_BYTES, sealingKeyPairOf } from 'vaults-core/midnight/on-chain-seal.js';
import { openSecretCopy } from 'vaults-core/midnight/on-chain-seal-opened.js';
import { copiesTreeOf, MOST_COPIES, pathEntriesOf } from 'vaults-core/midnight/sealed-copies-tree.js';
import { secretRunWindowFrom } from 'vaults-core/midnight/secret-run-window.js';
import {
  type AccountLedgerForAStart,
  adoptionRoundOf,
  digestOfHex,
  firstSecretRunCarriedOf,
  readersOnTheChain,
  secretRunOf,
  secretRunProposalOf,
  startStandingOf,
  type VaultLedgerForAStart
} from 'vaults-core/midnight/vault-start.js';
import { aProposalRecord } from 'vaults-core/testing/a-proposal-record.js';
import { anAccountLedger } from 'vaults-web-shared/testing/an-account-ledger-answering-only-what-a-test-hands-it.js';
import { describe, expect, it } from 'vitest';

const circuits = { vault: V, account: P };
const VAULT = 'ab'.repeat(32);
/* Thirty-one bytes and a zero, the only shape a vault's secret takes. */
const SECRET = '5e'.repeat(31) + '00';
/* Two seats, each by its leaf and the sealing key it publishes on the account. */
const seatOf = (n: number) => ({
  seat: 'a'.concat(String(n)).repeat(32),
  keys: sealingKeyPairOf(new Uint8Array(32).fill(n))
});
const A = seatOf(1);
const B = seatOf(2);
const reader = (s: ReturnType<typeof seatOf>) => ({ seat: s.seat, sealingKey: s.keys.publicKey });
const key = (b: Uint8Array) => toHex(b);

const accountLedger = (
  over: {
    threshold?: bigint;
    retired?: readonly string[];
    readonly vaults?: string[];
    open?: Record<string, { approvals: bigint; needed: bigint; removals?: bigint }>;
    windows?: [string, { opensAt: bigint; closesAt: bigint }][];
    removals?: bigint;
    vaultBars?: Record<string, bigint>;
  } = {}
): AccountLedgerForAStart => {
  const open = over.open ?? {};
  const windows = new Map((over.windows ?? []).map(([id, window]) => [id, window]));
  const recordOf = (id: string) =>
    aProposalRecord({
      kind: windows.has(id) ? ProposalKind.run : ProposalKind.governance,
      needed: open[id]?.needed ?? 0n,
      removals: open[id]?.removals ?? 0n,
      window: windows.get(id) ?? { opensAt: 0n, closesAt: 0n }
    });
  const ids = [...new Set([...windows.keys(), ...Object.keys(open)])];
  return anAccountLedger({
    threshold: over.threshold ?? 1n,
    vaults: { member: (v) => (over.vaults ?? []).includes(key(v)) },
    retiredAt: { member: (v) => (over.retired ?? []).includes(key(v)) },
    thresholds: { member: (v) => key(v) in (over.vaultBars ?? {}), lookup: (v) => over.vaultBars![key(v)]! },
    proposals: {
      member: (id) => ids.includes(key(id)),
      lookup: (id) => recordOf(key(id)),
      [Symbol.iterator]: () => ids.map((id) => [fromHex(id), recordOf(id)] as [Uint8Array, Proposal])[Symbol.iterator]()
    },
    approvalCounts: {
      member: (id) => ids.includes(key(id)),
      lookup: (id) => ({ read: () => open[key(id)]?.approvals ?? 0n })
    },
    removals: over.removals ?? 0n
  });
};
/* The vault's fields a start reads: the commitment it holds, the one whose copies were last all written, its roots and copies. */
const vaultLedger = (
  over: {
    readonly commitment?: Uint8Array;
    readonly written?: Uint8Array;
    readonly roots?: [Uint8Array, string][];
    readonly copies?: Uint8Array[];
  } = {}
): VaultLedgerForAStart => {
  const roots = new Map((over.roots ?? []).map(([k, v]) => [key(k), digestOfHex(v)]));
  const copies = new Set((over.copies ?? []).map(key));
  const aMap = <T>(has: (k: string) => boolean, get: (k: string) => T) => ({
    isEmpty: () => false,
    size: () => 0n,
    member: (k: Uint8Array) => has(key(k)),
    lookup: (k: Uint8Array) => get(key(k)),
    [Symbol.iterator]: (): Iterator<[Uint8Array, T]> => [][Symbol.iterator]()
  });
  return {
    nonceCommitment: over.commitment ?? new Uint8Array(32),
    copiesWritten: over.written ?? new Uint8Array(32),
    copiesRoot: aMap(
      (k) => roots.has(k),
      (k) => roots.get(k)!
    ),
    copies: aMap(
      (k) => copies.has(k),
      () => [] as Uint8Array[]
    )
  };
};

describe("A VAULT'S START", () => {
  const run = secretRunOf(circuits, { vault: VAULT, secret: SECRET, readers: [reader(B), reader(A), reader(A)] });

  it('IS MADE THE SAME WAY EVERY TIME, FROM THE SECRET AND ITS READERS, WHATEVER ORDER THE READERS ARE GIVEN IN', () => {
    /* RED WHEN: a start run again makes another run than the one its signers approved. */
    expect(secretRunOf(circuits, { vault: VAULT, secret: SECRET, readers: [reader(A), reader(B)] })).toEqual(run);
    expect(run.copies.map((c) => c.reader)).toEqual([A.seat, B.seat].sort());
    expect(run.count).toBe(2n);
    /* Every seat's copy opens to the secret with that seat's own sealing key. */
    for (const r of [A, B]) {
      const copy = run.copies.find((c) => c.reader === r.seat)!;
      const parts = copy.parts.map(fromHex);
      expect(openSecretCopy({ vault: VAULT, parts, reader: r.seat, sealingSecret: r.keys.secretKey })).toBe(SECRET);
    }
    /* RED WHEN: another secret makes the same run - its identity would say nothing about which secret was approved. */
    expect(secretRunOf(circuits, { vault: VAULT, secret: '5f'.repeat(31) + '00', readers: [reader(A)] }).salt).not.toBe(
      run.salt
    );
  });

  it("SEALS TO EACH SEAT'S KEY AS THE ACCOUNT HOLDS IT, AND REFUSES A SEAT THAT PUBLISHED NONE", () => {
    const published = new Map([[A.seat, A.keys.publicKey]]);
    const account = {
      sealingKeys: {
        isEmpty: () => published.size === 0,
        size: () => BigInt(published.size),
        member: (k: Uint8Array) => published.has(key(k)),
        lookup: (k: Uint8Array) => cellsOf(published.get(key(k))!, SEALING_KEY_BYTES),
        [Symbol.iterator]: (): Iterator<[Uint8Array, Uint8Array[]]> => [][Symbol.iterator]()
      }
    };
    /* RED WHEN: a reader's key comes from anywhere but the account's own sealingKeys, read by the seat's leaf. */
    expect(readersOnTheChain(account, [A.seat.toUpperCase()])).toEqual([reader(A)]);
    /* RED WHEN: a seat with no published key is sealed to anyway, so its copy is written to a key nobody holds. */
    expect(() => readersOnTheChain(account, [A.seat, B.seat])).toThrow(/has published no sealing key/u);
    const short = {
      sealingKeys: { ...account.sealingKeys, lookup: (k: Uint8Array) => account.sealingKeys.lookup(k).slice(1) }
    };
    /* RED WHEN: a key held in fewer cells than its type takes is read as some shorter key, not refused by name. */
    expect(() => readersOnTheChain(short, [A.seat])).toThrow(ChainCellsRefused);
  });

  it("BUILDS ITS TREE OF COPIES FOR AS MANY COPIES AS THE VAULT'S OWN TREE TAKES", () => {
    /* RED WHEN: the vault's mostCopies() changes and the depth of the devices' tree of copies does not. */
    expect(BigInt(MOST_COPIES)).toBe(V.mostCopies());
  });

  it('REFUSES A COPY WHOSE CELLS ARE NOT ZERO PAST THE SEAL BEFORE ITS TREE IS MADE', () => {
    const padded = run.copies[0]!.parts.map(fromHex);
    padded[padded.length - 1]![31] = 1;
    const seat = fromHex(run.copies[0]!.reader);
    /* RED WHEN: a copy in a second cell form is approved into the tree the vault checks writes against. */
    expect(() => copiesTreeOf(V, new Uint8Array(32), [{ reader: seat, parts: padded }])).toThrow(ChainCellsRefused);
  });

  it('CARRIES THE EDGE THE VAULT CHECKS, and refuses a secret the vault would refuse, before anything is built', () => {
    /* RED WHEN the run's edge is not the path to the first place past its copies: the vault would refuse the run. */
    expect(V.emptyFrom(digestOfHex(run.copiesRoot), run.count, pathEntriesOf(run.edge))).toBe(true);
    expect(V.emptyFrom(digestOfHex(run.copiesRoot), run.count - 1n, pathEntriesOf(run.edge))).toBe(false);
    /* RED WHEN a secret whose last byte is not zero is made into a run: the vault would refuse it after the approvals. */
    expect(() => secretRunOf(circuits, { vault: VAULT, secret: '5e'.repeat(32), readers: [reader(A)] })).toThrow(
      /ends in a zero byte/
    );
  });

  it('READS AN ADOPTION NOT RAISED, RAISED AND SHORT OF APPROVALS, MADE STALE BY A REMOVAL, AND CARRIED OUT', () => {
    const round = adoptionRoundOf(P, VAULT);
    const now = 1_000n;
    const none = startStandingOf(circuits, { vault: VAULT, account: accountLedger(), vaultLedger: vaultLedger(), now });
    expect(none).toMatchObject({ adopted: false, adoption: { proposal: round.proposal, open: false } });
    const short = startStandingOf(circuits, {
      vault: VAULT,
      now,
      vaultLedger: vaultLedger(),
      account: accountLedger({ threshold: 2n, open: { [round.proposal]: { approvals: 1n, needed: 2n } } })
    });
    /* RED WHEN: a round short of approvals is read as ready to carry out, or its bar is not the account's. */
    expect(short.adoption).toMatchObject({ open: true, approvals: 1, needed: 2, stale: false });
    const stale = startStandingOf(circuits, {
      vault: VAULT,
      now,
      vaultLedger: vaultLedger(),
      account: accountLedger({ removals: 1n, open: { [round.proposal]: { approvals: 1n, needed: 1n, removals: 0n } } })
    });
    /* RED WHEN: a governance round raised before a removal is read as one that can still be carried out. */
    expect(stale.adoption.stale).toBe(true);
    expect(
      startStandingOf(circuits, {
        vault: VAULT,
        now,
        vaultLedger: vaultLedger(),
        account: accountLedger({ vaults: [VAULT] })
      }).adopted
    ).toBe(true);
  });

  it('ADOPTS A RETIRED VAULT AGAIN UNDER A NEW PROPOSAL, MADE FROM THE VAULT AND THE PROPOSAL THAT RETIRED IT', () => {
    const first = adoptionRoundOf(P, VAULT);
    const RETIRED_BY = '7c'.repeat(32);
    const again = adoptionRoundOf(P, VAULT, RETIRED_BY);
    const salt = toHex(
      sha256(
        new Uint8Array([
          ...new TextEncoder().encode('confidential-accounts/vault-adoption-salt/v1'),
          ...fromHex(VAULT),
          ...fromHex(RETIRED_BY)
        ])
      )
    );
    /* RED WHEN: adopting a retired vault again reuses the first adoption's proposal, whose approvals the account already spent. */
    expect(again.salt).toBe(salt);
    expect(again.proposal).not.toBe(first.proposal);
    expect(again.payload).toBe(first.payload);
    expect(toHex(P.proposalIdOf(fromHex(again.payload), P.noVault(), fromHex(salt)))).toBe(again.proposal);
    /* A second retire and adoption chain from the second retire's proposal. */
    expect(adoptionRoundOf(P, VAULT, '7d'.repeat(32)).proposal).not.toBe(again.proposal);
    const read = startStandingOf(circuits, {
      vault: VAULT,
      now: 1n,
      vaultLedger: vaultLedger(),
      again: RETIRED_BY,
      account: accountLedger({ threshold: 2n, open: { [again.proposal]: { approvals: 1n, needed: 2n } } })
    });
    /* RED WHEN: the standing of a vault adopted again reads the first adoption, closed long ago, instead of the open one. */
    expect(read.adoption).toMatchObject({ proposal: again.proposal, salt, open: true, approvals: 1, needed: 2 });
    expect(() => adoptionRoundOf(P, VAULT, 'not a proposal')).toThrow(/proposal that retired this vault/u);
  });

  it("SAYS WHETHER THIS SEAT'S APPROVAL IS ON THE CHAIN FOR EACH ROUND OF THE START, ASKED BY THAT ROUND'S OWN IDENTITY", () => {
    const round = adoptionRoundOf(P, VAULT);
    const window = secretRunWindowFrom(10_000n);
    const id = secretRunProposalOf(P, run, window);
    const read = (approved: string[]) =>
      startStandingOf(circuits, {
        vault: VAULT,
        now: 10_000n,
        vaultLedger: vaultLedger(),
        run,
        approvedHere: (asked) => approved.includes(key(asked)),
        account: accountLedger({
          threshold: 2n,
          vaultBars: { [VAULT]: 2n },
          open: { [round.proposal]: { approvals: 1n, needed: 2n }, [id]: { approvals: 1n, needed: 2n } },
          windows: [[id, window]]
        })
      });
    /* RED WHEN: a round is asked about by another round's identity - this seat's raise of the adoption then reads as its approval of the run. */
    expect([read([round.proposal]).adoption.approvedHere, read([round.proposal]).secret?.run?.approvedHere]).toEqual([
      true,
      false
    ]);
    expect([read([id]).adoption.approvedHere, read([id]).secret?.run?.approvedHere]).toEqual([false, true]);
    /* Read with no seat, nothing is said of any seat's approval. */
    expect(
      'approvedHere' in
        startStandingOf(circuits, { vault: VAULT, now: 1n, vaultLedger: vaultLedger(), account: accountLedger() })
          .adoption
    ).toBe(false);
  });

  it('FINDS THE SECRET RUN BY THE WINDOWS THE ACCOUNT HOLDS, AND SAYS WHETHER ITS WINDOW IS OPEN NOW', () => {
    const window = secretRunWindowFrom(10_000n);
    const id = secretRunProposalOf(P, run, window);
    const other = secretRunProposalOf(P, run, { opensAt: 1n, closesAt: 2n });
    const account = accountLedger({
      vaults: [VAULT],
      vaultBars: { [VAULT]: 2n },
      open: { [id]: { approvals: 1n, needed: 1n } },
      windows: [
        ['77'.repeat(32), { opensAt: 0n, closesAt: 99_999n }],
        [id, window]
      ]
    });
    const read = startStandingOf(circuits, { vault: VAULT, account, vaultLedger: vaultLedger(), run, now: 10_000n });
    /* RED WHEN: the run is not found again from the chain, or is approved at a bar that is not the vault's own. */
    expect(read.secret?.run).toMatchObject({ proposal: id, approvals: 1, needed: 2, inWindow: true });
    expect(
      startStandingOf(circuits, { vault: VAULT, account, vaultLedger: vaultLedger(), run, now: window.closesAt }).secret
        ?.run?.inWindow
    ).toBe(false);
    expect(other).not.toBe(id);
    expect(read.secret).toMatchObject({ set: false, another: false, started: false, written: [false, false] });
  });

  it('IS FOUND AGAIN FROM ITS PUBLIC PARTS ONCE ITS SECRET IS SET, AND ITS ROOT IS MADE AGAIN ONLY UNDER THE SECRET IT SETS', () => {
    const window = secretRunWindowFrom(10_000n);
    const parts = {
      root: run.root,
      opensAt: String(window.opensAt),
      closesAt: String(window.closesAt),
      salt: run.salt,
      nonce: run.nonce,
      copiesRoot: run.copiesRoot,
      count: String(run.count)
    };
    const found = firstSecretRunCarriedOf(circuits, VAULT, parts);
    /* RED WHEN: the run made again from its parts is not the run the chain holds, so a service could not tell which run set the secret. */
    expect(found.proposal).toBe(secretRunProposalOf(P, run, window));
    expect(found.payload).toBe(toHex(P.runPayload(fromHex(run.root), 1n, window.opensAt, window.closesAt, 0n)));
    /* RED WHEN: the root is made without the commitment of the secret the run sets, so any run of the vault would pass for this one. */
    expect(found.rootUnder(run.commitment)).toBe(run.root);
    expect(found.rootUnder('77'.repeat(32))).not.toBe(run.root);
    /* RED WHEN: the run's identity leaves out the vault it is for, so another vault's run passes for it. */
    expect(firstSecretRunCarriedOf(circuits, 'cd'.repeat(32), parts).proposal).not.toBe(found.proposal);
    /* RED WHEN: a part that is not one is taken, and a run is made from it. */
    expect(() => firstSecretRunCarriedOf(circuits, VAULT, { ...parts, count: '-1' })).toThrow(/not the public parts/u);
    expect(() => firstSecretRunCarriedOf(circuits, VAULT, { ...parts, nonce: 'zz' })).toThrow(/not the public parts/u);
  });

  it('SAYS WHETHER THE COMPANY EVER RETIRED THE VAULT AND WHETHER IT WAS EVER STARTED, FROM THE LEDGERS ALONE', () => {
    const commitment = new Uint8Array(fromHex(run.commitment));
    const at = (account: AccountLedgerForAStart, ledger: VaultLedgerForAStart) => {
      const read = startStandingOf(circuits, { vault: VAULT, account, vaultLedger: ledger, now: 1n });
      return { retired: read.retired, everStarted: read.everStarted };
    };
    /* RED WHEN: a vault the company never retired, or whose secret was set with a copy still owed, is read as one in use. */
    expect(at(accountLedger(), vaultLedger({ commitment }))).toEqual({ retired: false, everStarted: false });
    /* RED WHEN: a retired vault, or one already started, is held to the super admins of the day it was made. */
    expect(at(accountLedger({ retired: [VAULT] }), vaultLedger({ written: commitment }))).toEqual({
      retired: true,
      everStarted: true
    });
  });

  it('READS THE SECRET SET, EACH COPY WRITTEN, AND THE VAULT STARTED ONLY WHEN THE LAST COPY CLOSED ITS LIST', () => {
    const commitment = new Uint8Array(fromHex(run.commitment));
    const roots: [Uint8Array, string][] = [[commitment, run.copiesRoot]];
    const first = V.copyKeyOf(commitment, new Uint8Array(fromHex(run.copies[0]!.reader)), 0n);
    const second = V.copyKeyOf(commitment, new Uint8Array(fromHex(run.copies[1]!.reader)), 1n);
    const account = accountLedger({ vaults: [VAULT] });
    const set = startStandingOf(circuits, {
      vault: VAULT,
      account,
      run,
      now: 1n,
      vaultLedger: vaultLedger({ commitment, roots, copies: [first] })
    });
    /* RED WHEN: a vault with a copy still to write is read as started. */
    expect(set.secret).toMatchObject({ set: true, rootIsThisRuns: true, written: [true, false], started: false });
    const all = startStandingOf(circuits, {
      vault: VAULT,
      account,
      run,
      now: 1n,
      vaultLedger: vaultLedger({ commitment, roots, copies: [first, second], written: commitment })
    });
    expect(all.secret).toMatchObject({ written: [true, true], started: true });
    /* RED WHEN: a vault holding another secret is read as one whose first secret is still to set. */
    const another = startStandingOf(circuits, {
      vault: VAULT,
      account,
      run,
      now: 1n,
      vaultLedger: vaultLedger({ commitment: new Uint8Array(32).fill(9) })
    });
    expect(another.secret).toMatchObject({ set: false, another: true });
  });

  describe("A SECRET RUN REPLACING THE VAULT'S SECRET", () => {
    const HELD = '9c'.repeat(32);
    const NEXT = '6e'.repeat(31) + '00';
    const replacing = secretRunOf(circuits, {
      vault: VAULT,
      secret: NEXT,
      readers: [reader(A), reader(B)],
      previous: HELD
    });

    it('IS MADE OVER THE COMMITMENT THE VAULT HOLDS, SO IT IS ANOTHER RUN THAN THE SAME SECRET AS A FIRST, AND IS NOT READ AS ANOTHER SECRET', () => {
      /* RED WHEN: the run's leaf binds zero whatever it replaces, as the first secret's does: the vault refuses it (that run replaces a secret this vault no longer holds). */
      expect(replacing.previous).toBe(HELD);
      expect(replacing.details).not.toBe(
        secretRunOf(circuits, { vault: VAULT, secret: NEXT, readers: [reader(A), reader(B)] }).details
      );
      expect(() => secretRunOf(circuits, { vault: VAULT, secret: NEXT, readers: [reader(A)], previous: 'zz' })).toThrow(
        /the commitment a secret run replaces/u
      );
      const read = startStandingOf(circuits, {
        vault: VAULT,
        account: accountLedger({ vaults: [VAULT] }),
        vaultLedger: vaultLedger({ commitment: fromHex(HELD) }),
        run: replacing,
        now: 1n
      });
      /* RED WHEN: the vault holding the very secret the run replaces is read as holding another, so no replacement is ever approved. */
      expect(read.secret).toMatchObject({ set: false, another: false, held: HELD });
      const parts = {
        root: replacing.root,
        opensAt: '1',
        closesAt: '2',
        salt: replacing.salt,
        nonce: replacing.nonce,
        copiesRoot: replacing.copiesRoot,
        count: String(replacing.count),
        previous: HELD
      };
      /* RED WHEN: the run made again from its public parts drops the commitment it replaced, so the service cannot write it down. */
      expect(firstSecretRunCarriedOf(circuits, VAULT, parts).rootUnder(replacing.commitment)).toBe(replacing.root);
    });

    it('FINDS THE SECRET IT MUST CARRY: THE ONE THE VAULT LAST HAD EVERY COPY WRITTEN FOR, AMONG THOSE THIS DEVICE HOLDS', () => {
      const oldest = '1a'.repeat(31) + '00';
      const last = '2b'.repeat(31) + '00';
      const written = V.secretCommitmentOf(fromHex(VAULT), fromHex(last));
      const ledger = vaultLedger({ commitment: fromHex(HELD), written });
      const read = (earlier: string[]) =>
        startStandingOf(circuits, {
          vault: VAULT,
          account: accountLedger({ vaults: [VAULT] }),
          vaultLedger: ledger,
          run: replacing,
          now: 1n,
          earlier
        }).secret?.earlier;
      /* RED WHEN: the newest secret held is passed as the earlier one, which is not always the one whose copies were last all written. */
      expect(read([oldest, last, NEXT])).toEqual({ secret: last });
      /* RED WHEN: a device holding none of them builds the call anyway, which the vault refuses. */
      expect(read([oldest])).toEqual({ unheld: true });
      /* RED WHEN: a vault no secret's copies were all written for is asked to carry one. */
      expect(
        startStandingOf(circuits, {
          vault: VAULT,
          account: accountLedger({ vaults: [VAULT] }),
          vaultLedger: vaultLedger(),
          run: replacing,
          now: 1n,
          earlier: [oldest]
        }).secret?.earlier
      ).toBeNull();
    });

    it('WITH TWO RUNS OF ONE SECRET OPEN, READS THE ONE UNDER THE WINDOW IT IS ASKED ABOUT, WHICHEVER THE LEDGER LISTS FIRST', () => {
      const w1 = { opensAt: 0n, closesAt: 99_999n };
      const w2 = secretRunWindowFrom(10_000n, true);
      const id1 = secretRunProposalOf(P, replacing, w1);
      const id2 = secretRunProposalOf(P, replacing, w2);
      for (const windows of [
        [
          [id1, w1],
          [id2, w2]
        ],
        [
          [id2, w2],
          [id1, w1]
        ]
      ] as [string, { opensAt: bigint; closesAt: bigint }][][]) {
        const account = accountLedger({
          vaults: [VAULT],
          open: {
            [id1]: { approvals: 1n, needed: 1n, removals: 0n },
            [id2]: { approvals: 1n, needed: 1n, removals: 1n }
          },
          windows,
          removals: 1n
        });
        const read = (window?: { opensAt: bigint; closesAt: bigint }) =>
          startStandingOf(circuits, {
            vault: VAULT,
            account,
            vaultLedger: vaultLedger({ commitment: fromHex(HELD) }),
            run: replacing,
            now: 10_000n,
            ...(window === undefined ? {} : { window })
          }).secret?.run;
        /* RED WHEN: the run the ledger lists first is reported whatever window the read names, so the run raised before the removal is approved or carried. */
        expect(read(w2)).toMatchObject({ proposal: id2, beforeARemoval: false });
        expect(read(w1)).toMatchObject({ proposal: id1, beforeARemoval: true });
      }
    });

    it('LISTS EVERY IDENTITY THE ACCOUNT HOLDS THE RUN UNDER, AND READS ONE RAISED BEFORE A REMOVAL AS SUCH', () => {
      const w1 = { opensAt: 0n, closesAt: 5n };
      const w2 = secretRunWindowFrom(10_000n, true);
      const id1 = secretRunProposalOf(P, replacing, w1);
      const id2 = secretRunProposalOf(P, replacing, w2);
      const account = accountLedger({
        vaults: [VAULT],
        open: { [id2]: { approvals: 1n, needed: 1n, removals: 0n } },
        windows: [
          [id1, w1],
          [id2, w2]
        ],
        removals: 1n
      });
      const read = startStandingOf(circuits, {
        vault: VAULT,
        account,
        vaultLedger: vaultLedger({ commitment: fromHex(HELD) }),
        run: replacing,
        now: 10_000n
      });
      /* RED WHEN: only the run reported is looked for, so a landed run over another window is called dead. */
      expect(read.secret?.landed).toEqual([id1, id2]);
      expect(read.secret?.run).toMatchObject({ proposal: id2, inWindow: true });
      /* RED WHEN: a run raised at a removal count below the account's is read as raised after it. */
      expect(read.secret?.run?.beforeARemoval).toBe(true);
      /* RED WHEN: the account's count of removals is not read, so a device cannot tell a secret a leaver may open. */
      expect(read.removals).toBe(1);
      /* The window a replacement is raised with: open from just before now, for the day a raise is given to land in. */
      expect(w2).toEqual({ opensAt: 10_000n - 600n, closesAt: 10_000n + 86_400n });
      expect(secretRunWindowFrom(10_000n)).toEqual({ opensAt: 10_000n - 600n, closesAt: 10_000n + 14n * 86_400n });
    });
  });
});
