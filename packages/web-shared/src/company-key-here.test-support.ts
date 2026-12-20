/** A company's directory double and its signers' devices, for the tests of the company's key on this device. */

import { vi } from 'vitest';

import { companyKeyOfPayKey, keyCheckOf, sealedPrevious } from '../../../src/core/company-key.js';
import { fromHex, type Hex, newSigningKeypair, newSymmetricKey, sign, toHex } from '../../../src/core/crypto.js';
import type { Role } from '../../../src/core/types.js';
import { newNonceSecret, recordsKeypairFrom } from '../../../src/midnight/company-nonce-secret.js';
import { applyFiling } from '../../../src/midnight/directory-filing-applied.js';
import type * as OnChainSeal from '../../../src/midnight/on-chain-seal.js';
import { sealingKeyPairOf } from '../../../src/midnight/on-chain-seal.js';
import { payKeyOpenerOf } from '../../../src/midnight/on-chain-seal-opened.js';
import { payKeyCircuitsHere, payKeyCommitmentOf, payKeyLinkOf } from '../../../src/midnight/pay-key-commitment.js';
import type { PayKeyWrapsRead } from '../../../src/midnight/pay-key-wraps.js';
import { type BatchHolders, directoryEntry } from '../../../src/midnight/record-manifest.js';
import {
  asAMember,
  type Directory,
  type DirectoryChange,
  directoryChangeMessage,
  type DirectoryFiling,
  type DirectorySeat,
  emptyDirectory,
  type RotateChange
} from '../../../src/midnight/seat-directory.js';
import { accountAddressFrom, companyLabelFrom } from '../../../src/testing/branded-ids.js';
import { companyKeyHere, CompanyKeyNotOpened, type RotationDoors, type SealedAnswer } from './company-key-here.js';
import { rotateTheCompanyKeyHere } from './company-key-sealed.js';
import type { DirectoryHere } from './vault-page-doors.js';

/* One stand-in a case may set, passing through to the real seal when unset: the pay key a rotation seals for a seat. */
export const ACC = 'acc_key';
export const LABEL = companyLabelFrom(`co_${'c4'.repeat(32)}`);
export const ACCOUNT = accountAddressFrom('ad'.repeat(32));
/** The company's first pay key, and the key at its founding derived from it: what the service serves each seat a copy of. */
export const PAY0 = newNonceSecret();
export const KEY0 = companyKeyOfPayKey(PAY0);
type KeysByEpoch = Pick<Awaited<ReturnType<typeof companyKeyHere>>, 'keyAt' | 'newest' | 'payKeys'>;
/** Each epoch whose key a seat holds with the pay key it derives from, oldest first, read through the seat's own keys. */
export const byEpoch = (k: KeysByEpoch): [number, Hex][] =>
  Array.from({ length: k.newest + 1 }, (_, e) => e).flatMap((e): [number, Hex][] => {
    let key: Hex;
    try {
      key = k.keyAt(e);
    } catch {
      return []; // an epoch this seat holds no key of has no pay key here
    }
    const payKey = [...k.payKeys.values()].find((p) => companyKeyOfPayKey(p) === key);
    return payKey === undefined ? [] : [[e, payKey]];
  });
/** The pay keys a seat reached through rotations, oldest first: epoch 0's comes from the company's state. */
export const rotated = (k: KeysByEpoch): [number, Hex][] => byEpoch(k).filter(([e]) => e > 0);

export interface Person {
  readonly name: string;
  readonly seat: string;
  readonly signing: { secret: Hex; publicKey: Hex };
  readonly released: Hex;
  readonly wrappingKey: Hex;
  readonly sealing: { readonly publicKey: Uint8Array; readonly secretKey: Uint8Array };
  readonly role: Role;
}
/** A signer, with the key their wallet releases for the company and the records key it gives their seat. */
export const person = (name: string, n: number, role: Role = 'admin'): Person => {
  const released = newSymmetricKey();
  return {
    name,
    seat: n.toString(16).padStart(2, '0').repeat(32),
    signing: newSigningKeypair(),
    released,
    wrappingKey: recordsKeypairFrom(fromHex(released)).publicKey,
    sealing: sealingKeyPairOf(new Uint8Array(32).fill(n)),
    role
  };
};
/** `p`'s copy of a pay key opened as `p`'s wallet opens it, with the sealing secret only it derives. */
export const openedBy = (p: Person, copy: { readonly sealed: Hex }): Hex | null =>
  payKeyOpenerOf(p.sealing.secretKey, { account: ACCOUNT as Hex, leaf: p.seat as Hex })(copy.sealed);
export const { sealPayKeyTo } = await vi.importActual<typeof OnChainSeal>('../../../src/midnight/on-chain-seal.js');
/** `key` sealed to `p`'s seat as the chain or a change of the key keeps it, never through the stand-in. */
export const sealedTo = (p: Person, key: Hex): Hex =>
  toHex(sealPayKeyTo({ account: ACCOUNT as Hex, seat: p.seat as Hex, key, sealingKey: p.sealing.publicKey }));
export const ADA = person('ada', 0xa1);
export const BO = person('bo', 0xb2);
export const CY = person('cy', 0xc3);
export const DEE = person('dee', 0xd4);
export const VI = person('vi', 0xe5, 'limited');
export const PEOPLE = [ADA, BO, CY, DEE, VI];

/* A seat's claim as the directory files it: the person's own keys, the proof and signature blank, as nothing here checks them. */
export const claimOf = (p: Person): DirectoryChange => ({
  kind: 'claim',
  entry: {
    person: p.name,
    statement: { account: ACCOUNT, seat: p.seat, signingKey: p.signing.publicKey, wrappingKey: p.wrappingKey },
    proof: { iv: '', tag: '', body: '' },
    signature: ''
  }
});
export const ZERO = '00'.repeat(32);
/* A seat's retirement as the directory files it: nothing here judges it. */
export const retirementOf = (p: Person): DirectoryChange => ({
  kind: 'retire',
  seat: p.seat,
  threshold: 1
});
/* Who held the account as each version was anchored: one approval over no tree, as nothing here reads it. */
export const HELD_BY_NONE: BatchHolders = { approvals: 1, signerRoot: ZERO, signers: [] };

export const seatOf = (p: Person): DirectorySeat => ({
  seat: p.seat,
  person: p.name,
  signingKey: p.signing.publicKey,
  wrappingKey: p.wrappingKey,
  role: p.role,
  retired: null
});

/**
 * One company: its directory as every device here believes it, the versions the anchor holds, and the seats the chain
 * holds. `seated` are in the directory and on the chain; `onlyOnTheChain` are leaves the chain holds with no entry.
 */
export const aWorld = (
  seated: readonly Person[],
  o: { onlyOnTheChain?: readonly Person[]; approvals?: number; seatBar?: number } = {}
) => {
  let dir: Directory = { ...emptyDirectory(ACC), version: seated.length, seats: seated.map(seatOf) };
  const filings: DirectoryFiling[] = seated.map((p, i) => ({
    company: ACC,
    version: i + 1,
    change: claimOf(p)
  }));
  const anchoredAt = new Set(filings.map((f) => f.version));
  const chain = new Set([...seated, ...(o.onlyOnTheChain ?? [])].map((p) => p.seat));
  /* Every change that reached the service, as `kind version`, whether or not the directory took it. */
  const filed: string[] = [];
  /* The seats whose own wallet has not attested the records key their entry names, as the roster this device read shows. */
  const unattested = new Set<string>();
  let anchors = true;
  /* What the account recorded for each seat whose removal it carried, by seat. */
  const recorded = new Map<string, string>();
  /* The directory as each version filed here left it. */
  const dirAt = new Map<number, Directory>();
  const put = (f: DirectoryFiling, next: Directory) => {
    filings.push(f);
    dir = next;
    dirAt.set(f.version, next);
    if (anchors) anchoredAt.add(f.version);
  };
  return {
    chain,
    filed,
    filings,
    unattested,
    /** The chain's first pay key, and each seat it holds, with its published sealing key and its wrap of that key. */
    onChain: async (): Promise<PayKeyWrapsRead> => ({
      newest: { epoch: 0, commitment: payKeyCommitmentOf(PAY0) },
      openRuns: 0,
      runsPastTheirTime: [],
      seats: [...chain].map((leaf) => {
        const p = PEOPLE.find((x) => x.seat === leaf)!;
        return { leaf: leaf as Hex, sealingKey: toHex(p.sealing.publicKey), wraps: [sealedTo(p, PAY0)] };
      })
    }),
    get dir() {
      return dir;
    },
    /** Each version filed from now on is filed and not anchored. */
    anchorsNot: () => {
      anchors = false;
    },
    /** Each version filed from now on is anchored at once again. */
    anchorsAgain: () => {
      anchors = true;
    },
    /** The company's directory and records as every device here reads them now. */
    here: (): DirectoryHere => ({
      dir,
      holders: {
        account: ACCOUNT,
        committee: [],
        threshold: 1,
        seats: [...chain],
        approvals: o.approvals ?? 1,
        vaultThresholds: [],
        policyBar: null,
        seatBar: o.seatBar ?? 1,
        adoptedVaults: [],
        founding: seated[0]?.seat ?? ZERO,
        foundingCommittee: []
      },
      another: unattested,
      leafOf: () => {
        throw new Error("this test's device works out no seat's leaf");
      },
      retiredOnChain: (seat) => recorded.get(seat) ?? null,
      at: (version) => {
        const then = dirAt.get(version);
        if (then === undefined) throw new Error(`this test's device reads no version ${version} of the directory`);
        return { dir: then, digests: [] };
      },
      records: {
        head: ZERO,
        reached: { seq: 0, head: ZERO, root: ZERO, dirVersion: dir.version },
        stopped: null,
        asked: { records: new Set(), kinds: new Set() },
        history: new Map(),
        notYetAnchored: [],
        directory: new Map(
          [...anchoredAt].map((v) => [
            v,
            { digest: directoryEntry(filings[v - 1]!).digest, batch: 0, held: HELD_BY_NONE }
          ])
        )
      }
    }),
    /** `p`'s seat retired in the directory and anchored; with `off`, the chain takes its leaf off too. */
    retire: (p: Person, off = true) => {
      const version = dir.version + 1;
      put(
        { company: ACC, version, change: retirementOf(p) },
        {
          ...dir,
          version,
          seats: dir.seats.map((x) => (x.seat === p.seat ? { ...x, retired: true as const, retiredAt: version } : x))
        }
      );
      if (off) chain.delete(p.seat);
    },
    /** `p`'s removal carried on the chain, recording `retirement` for its seat, and no retirement filed yet. */
    removedOnChain: (p: Person, retirement: string) => {
      chain.delete(p.seat);
      recorded.set(p.seat, retirement);
    },
    /** `p` seated on the chain and given an entry in the directory. */
    seat: (p: Person) => {
      const version = dir.version + 1;
      put({ company: ACC, version, change: claimOf(p) }, { ...dir, version, seats: [...dir.seats, seatOf(p)] });
      chain.add(p.seat);
    },
    /** The service's filing of a change, judged by the directory's own judge, then anchored at once unless told not to. */
    file: async (change: DirectoryChange, signedFor: number) => {
      filed.push(`${change.kind} ${signedFor}`);
      if (signedFor !== dir.version + 1)
        throw new Error(`the directory holds ${dir.version} versions, so version ${signedFor} is not the next`);
      const f: DirectoryFiling = { company: ACC, version: signedFor, change };
      put(
        f,
        applyFiling(dir, f, {
          label: LABEL,
          account: ACCOUNT,
          chain: null,
          judge: asAMember(
            () => null,
            () => null,
            ADA.seat,
            (seat) => recorded.get(seat) ?? null
          ),
          ...(anchors
            ? { anchored: { approvals: 1, seats: [...chain], seatBar: 1 } }
            : { now: { approvals: 1, seats: [...chain], seatBar: 1 } })
        })
      );
      return { version: signedFor, anchor: anchors ? { anchored: 1 } : { notAnchored: 'the anchor was refused' } };
    }
  };
};
export type World = ReturnType<typeof aWorld>;

/**
 * `p`'s device on `w`: its wallet's released key, the copy the service serves it, the waiting answers served, who it
 * reads as under a raised removal (or why it could not read that), and the directory's filings as the service serves them.
 */
export const deviceOn = (
  w: World,
  p: Person,
  o: {
    released?: Person | null;
    wallet?: Person | null;
    served?: Hex;
    waiting?: readonly SealedAnswer[];
    leaving?: ReadonlySet<string> | Error;
    filings?: (served: DirectoryFiling[]) => DirectoryFiling[];
    admitted?: ReadonlySet<string> | Error;
    revoked?: number | Error;
  } = {}
) => {
  const asked = { wallet: 0 };
  const doors: RotationDoors = {
    accountId: ACC,
    material: { signingSecret: p.signing.secret },
    records: { directory: async () => w.here() },
    filings: async () => (o.filings ?? ((x) => x))([...w.filings]),
    served: async () => o.served ?? KEY0,
    payKeyCircuits: payKeyCircuitsHere,
    payKeyOpened: async (copy, ask) => {
      const released = o.released === undefined ? p : o.released;
      if (released !== null) return openedBy(released, copy);
      if (!ask) throw new CompanyKeyNotOpened();
      asked.wallet += 1;
      if (o.wallet === undefined || o.wallet === null) throw new CompanyKeyNotOpened();
      return openedBy(o.wallet, copy);
    },
    account: ACCOUNT as Hex,
    onChain: w.onChain,
    revoked: async () => {
      if (o.revoked instanceof Error) throw o.revoked;
      return o.revoked ?? null;
    },
    file: w.file,
    waiting: async () => o.waiting ?? [],
    leaving: async () => {
      if (o.leaving instanceof Error) throw o.leaving;
      return o.leaving ?? new Set();
    },
    ...(o.admitted === undefined
      ? {}
      : {
          admitted: async () => {
            if (o.admitted instanceof Error) throw o.admitted;
            return o.admitted!;
          }
        })
  };
  return {
    doors,
    asked,
    key: () => companyKeyHere(doors),
    rotate: (leaf?: Person) => rotateTheCompanyKeyHere(doors, leaf === undefined ? {} : { leaf: leaf.seat })
  };
};

/**
 * A change of the key filed by `by`, as another device would make it; each option links or seals one of its parts under
 * another key (`link` replaces its link to the pay key it replaces, `copyOf` seals one seat's copy of another key).
 */
export const aRotation = (
  w: World,
  by: Person,
  o: {
    key: Hex;
    previous: Hex;
    previousUnder?: Hex;
    payKeyUnder?: Hex;
    link?: Hex;
    copyOf?: { seat: string; key: Hex };
  }
) => {
  const epoch = (w.dir.rotations?.length ?? 0) + 1;
  const after = Math.max(...w.dir.seats.flatMap((x) => (x.retiredAt === undefined ? [] : [x.retiredAt])));
  const unsigned = {
    kind: 'rotate' as const,
    epoch,
    keyCheck: keyCheckOf(ACC, epoch, companyKeyOfPayKey(o.key)),
    after,
    wraps: w.dir.seats
      .filter((x) => x.retired === null)
      .map((x) => ({
        seat: x.seat,
        sealed: sealedTo(
          PEOPLE.find((q) => q.seat === x.seat)!,
          o.copyOf?.seat === x.seat ? o.copyOf.key : o.key
        )
      })),
    previous: sealedPrevious(companyKeyOfPayKey(o.previousUnder ?? o.key), companyKeyOfPayKey(o.previous)),
    previousPayKey: o.link ?? payKeyLinkOf(o.previous, o.payKeyUnder ?? o.key),
    waiting: []
  };
  const signedFor = w.dir.version + 1;
  const message = directoryChangeMessage(ACC, signedFor, unsigned);
  return w.file(
    { ...unsigned, signatures: [{ publicKey: by.signing.publicKey, signature: sign(message, by.signing.secret) }] },
    signedFor
  );
};
/** The change of the key a directory filing holds; the test fails if it holds another. */
export const rotationIn = (filing: DirectoryFiling): RotateChange => {
  if (filing.change.kind !== 'rotate') throw new Error('the filing is not a change of the key');
  return filing.change;
};
/** The newest change of the key in the directory's filings. */
export const newestRotation = (w: World): RotateChange =>
  rotationIn(w.filings.filter((f) => f.change.kind === 'rotate').at(-1)!);
