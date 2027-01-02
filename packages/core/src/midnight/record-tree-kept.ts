/** The tree as the service keeps it: its nodes by hash, the headers it was given, and the proofs and pages it answers. */
import { fromHex, type Hex, toHex } from '../core/crypto.js';
import { type ManifestEntry } from './record-manifest.js';
import { type HeadersPage } from './record-tree-checked-forward.js';
import { type CheckedHead, GENESIS, transitionRefusal, type TreeHeader } from './record-tree-headers.js';
import {
  bitAt,
  EMPTY,
  EMPTY_ROOT,
  type KindAsked,
  kindPrefixOf,
  leafHashOf,
  nodeOf,
  onAKind,
  type RecordName,
  TREE_HEIGHT,
  treeKeyOf,
  type TreeLeaf,
  type TreeProof,
  type TreeSibling,
  withBit,
  ZERO
} from './record-tree-leaves.js';

/* ------------------------------------------------------------------ as the service keeps it */

/** One node of the tree as the service keeps it, by its hash: two children's hashes, or a subtree holding one leaf. */
export type TreeNode = { readonly l: Hex; readonly r: Hex } | { readonly key: Hex; readonly leaf: Hex };

/**
 * What the service keeps of a company's tree, looked up rather than built again: headers by seq and by root, and leaves
 * and nodes by hash.
 */
export interface KeptTree {
  /** Every header kept at `seq`, in the order kept (more than one only where anchors raced). */
  readonly headersAt: (seq: number) => readonly TreeHeader[];
  /** The first header kept whose root is `root`. */
  readonly makingRoot: (root: Hex) => TreeHeader | undefined;
  readonly leaf: (hash: Hex) => TreeLeaf | undefined;
  readonly node: (hash: Hex) => TreeNode | undefined;
}

/** The leaves a header names - each change's prior and new leaf - by hash. */
export const leavesNamedBy = (h: TreeHeader): [Hex, TreeLeaf][] =>
  h.changes.flatMap((c) => [...(c.prior === null ? [] : [c.prior]), c.leaf]).map((l) => [leafHashOf(l), l]);

const EMPTY_HEX: readonly Hex[] = EMPTY.map((e) => toHex(e));
const emptyAt = (depth: number): Hex => EMPTY_HEX[TREE_HEIGHT - depth]!;

/** The hash at every depth of a subtree holding one leaf at `key`: index `d` is the node at depth `d`. */
const loneChain = (key: Hex, leaf: Hex): Hex[] => {
  const k = fromHex(key);
  const out: Uint8Array[] = new Array(TREE_HEIGHT + 1);
  out[TREE_HEIGHT] = fromHex(leaf);
  for (let d = TREE_HEIGHT - 1; d >= 0; d -= 1) {
    out[d] =
      bitAt(k, d) === 1
        ? nodeOf(EMPTY[TREE_HEIGHT - 1 - d]!, out[d + 1]!)
        : nodeOf(out[d + 1]!, EMPTY[TREE_HEIGHT - 1 - d]!);
  }
  return out.map((x) => toHex(x));
};

/** The nodes a tree is grown in, by hash: those read for it and those each change makes. */
export type TreeNodes = Map<Hex, TreeNode>;

const loneAt = (nodes: TreeNodes, depth: number, key: Hex, leaf: Hex): Hex => {
  const h = loneChain(key, leaf)[depth]!;
  nodes.set(h, { key, leaf });
  return h;
};

/** The hash of the subtree at `depth` whose hash is `at`, with the leaf at `key` set to `leaf`. */
const put = (nodes: TreeNodes, depth: number, at: Hex, key: Hex, leaf: Hex): Hex => {
  if (at === emptyAt(depth)) return loneAt(nodes, depth, key, leaf);
  const n = nodes.get(at);
  if (n === undefined) throw new Error('a node of a root kept here is missing');
  let l: Hex;
  let r: Hex;
  if ('key' in n) {
    if (n.key === key) return loneAt(nodes, depth, key, leaf);
    /* Two leaves fall under one node: the leaf already there moves one level down, to its own side. */
    const down = loneAt(nodes, depth + 1, n.key, n.leaf);
    [l, r] = bitAt(fromHex(n.key), depth) === 1 ? [emptyAt(depth + 1), down] : [down, emptyAt(depth + 1)];
  } else {
    ({ l, r } = n);
  }
  if (bitAt(fromHex(key), depth) === 1) r = put(nodes, depth + 1, r, key, leaf);
  else l = put(nodes, depth + 1, l, key, leaf);
  const h = toHex(nodeOf(fromHex(l), fromHex(r)));
  nodes.set(h, { l, r });
  return h;
};

/**
 * The root that `from` becomes after these changes. Every node they make is stored in `nodes`, which must already hold
 * every node on their paths.
 */
export const grownRoot = (nodes: TreeNodes, from: Hex, changes: readonly { readonly leaf: TreeLeaf }[]): Hex => {
  let root = from;
  for (const c of changes) root = put(nodes, 0, root, treeKeyOf(c.leaf), leafHashOf(c.leaf));
  return root;
};

/** A company's tree as the service keeps it, grown one header at a time: each header adds only the nodes along its paths. */
export class TreeKept implements KeptTree {
  private readonly bySeq: TreeHeader[][] = [];
  private readonly byRoot = new Map<Hex, TreeHeader>();
  private readonly leaves = new Map<Hex, TreeLeaf>();
  private readonly nodes = new Map<Hex, TreeNode>();
  private readonly all: TreeHeader[] = [];
  private readonly dirs = new Set<number>();
  /** The newest version any header kept anchors, per record (by its key in the tree). */
  private readonly newestLeaf = new Map<Hex, number>();
  /** The seqs at which more than one header is kept: anchors that raced. */
  private readonly raced = new Set<number>();

  constructor(headers: Iterable<TreeHeader> = []) {
    for (const h of headers) this.keep(h);
  }

  /** Every directory version a header kept here anchors, gathered as each is kept. */
  get directoryAnchored(): ReadonlySet<number> {
    return this.dirs;
  }

  /** Every header kept, in the order kept. */
  get headers(): readonly TreeHeader[] {
    return this.all;
  }

  headersAt = (seq: number): readonly TreeHeader[] => this.bySeq[seq] ?? [];
  makingRoot = (root: Hex): TreeHeader | undefined => this.byRoot.get(root);
  leaf = (hash: Hex): TreeLeaf | undefined => this.leaves.get(hash);
  node = (hash: Hex): TreeNode | undefined => this.nodes.get(hash);

  /** The newest version of the record at `key` any header kept here anchors; 0 for none. */
  anchoredVersion = (key: Hex): number => this.newestLeaf.get(key) ?? 0;

  /**
   * The keys of the records that may have an entry waiting at `root`: those in `waiting`, and those changed by a later
   * header or by one that raced it. @returns null when no kept header makes that root.
   */
  openAt(root: Hex, waiting: Iterable<Hex>): Set<Hex> | null {
    const at = root === EMPTY_ROOT ? -1 : this.makingRoot(root)?.seq;
    if (at === undefined) return null;
    const open = new Set(waiting);
    const changed = (seq: number) => {
      for (const h of this.bySeq[seq] ?? []) for (const c of h.changes) open.add(treeKeyOf(c.leaf));
    };
    for (let seq = at + 1; seq < this.bySeq.length; seq += 1) changed(seq);
    for (const seq of this.raced) if (seq <= at) changed(seq);
    return open;
  }

  /**
   * Keeps a header and its leaves. Its root can be read only when it follows a root kept here and its changes do make
   * it.
   */
  keep(h: TreeHeader): void {
    for (const [hash, l] of leavesNamedBy(h)) this.leaves.set(hash, l);
    for (const c of h.changes) if (c.leaf.store === 'directory') this.dirs.add(c.leaf.version);
    for (const c of h.changes) {
      const key = treeKeyOf(c.leaf);
      this.newestLeaf.set(key, Math.max(this.newestLeaf.get(key) ?? 0, c.leaf.version));
    }
    (this.bySeq[h.seq] ??= []).push(h);
    if (this.bySeq[h.seq]!.length > 1) this.raced.add(h.seq);
    this.all.push(h);
    const root = h.seq === 0 ? EMPTY_ROOT : h.previousRoot;
    if (this.byRoot.has(h.root) || (root !== EMPTY_ROOT && !this.byRoot.has(root))) return;
    if (grownRoot(this.nodes, root, h.changes) === h.root) this.byRoot.set(h.root, h);
  }
}

/** The header this one follows, among those kept: one seq before it, its root this one's previous root. */
const parentIn = (kept: KeptTree, h: Pick<TreeHeader, 'seq' | 'previousRoot'>): TreeHeader | undefined =>
  kept.headersAt(h.seq - 1).find((x) => x.root === h.previousRoot);

/**
 * Why the service does not keep this header, or null, using only the checks it can make without a key or the chain.
 * Each device judges for itself whose seat anchored it and whether the chain holds it.
 */
export const treeHeaderFilingRefusal = (
  kept: KeptTree,
  entries: (id: Hex) => unknown,
  header: TreeHeader
): string | null => {
  const parent = header.seq === 0 ? null : parentIn(kept, header);
  if (header.seq > 0 && parent === undefined) return 'it does not follow a header this service keeps';
  const before: CheckedHead =
    parent === null
      ? GENESIS
      : {
          seq: parent!.seq,
          head: header.kind === 'recovery' ? header.resumesFrom!.head : header.previous,
          root: parent!.root,
          dirVersion: parent!.dirVersion
        };
  const stop = transitionRefusal({
    company: header.company,
    before,
    header,
    entry: entries,
    priorChain: (hash) => kept.leaf(hash),
    seatOf: () => 'judged by each device'
  });
  if (stop === null) return null;
  if (stop.stop === 'unreadable') return 'it names a signer whose entry is not opened';
  return stop.stop === 'not-given' ? `it needs ${stop.what}, which this service does not hold` : stop.why;
};

/** Every older leaf of the records `ls` are the newest of, from the leaves kept, each once. */
const olderOf = (
  kept: KeptTree,
  ls: Iterable<TreeLeaf | null>,
  into = new Map<Hex, TreeLeaf>()
): Map<Hex, TreeLeaf> => {
  for (const l of ls) {
    for (let p = l; p !== null && p.prior !== ZERO;) {
      const o = kept.leaf(p.prior);
      if (o === undefined || into.has(p.prior)) break;
      into.set(p.prior, o);
      p = o;
    }
  }
  return into;
};

/**
 * A page of headers after `seq`. It holds every header filed at each seq it covers, the entries they name, and the
 * older leaves of the records they change.
 */
export const headersPageOf = (
  kept: KeptTree,
  entries: (id: Hex) => unknown,
  seq: number,
  limit: number
): HeadersPage => {
  const headers: TreeHeader[] = [];
  for (let s = seq + 1; s <= seq + Math.max(1, limit); s += 1) {
    const at = kept.headersAt(s);
    if (at.length === 0) break;
    headers.push(...at);
  }
  const named = new Map<Hex, unknown>();
  for (const h of headers) {
    for (const c of h.changes) {
      const e = entries(c.leaf.entryId);
      if (e !== undefined) named.set(c.leaf.entryId, e);
    }
  }
  const leaves = olderOf(
    kept,
    headers.flatMap((h) => h.changes.map((c) => c.prior))
  );
  return { headers, entries: [...named.values()], leaves: [...leaves.values()] };
};

/** The record keys and kind prefixes a read walks the tree to, as bits. */
export const walkedTo = (records: readonly RecordName[], kinds: readonly KindAsked[]) => ({
  keys: [...new Set(records.map(treeKeyOf))].map((k) => fromHex(k)),
  kinds: kinds.map((k) => fromHex(kindPrefixOf(k.store, k.kind).padEnd(64, '0')))
});

/** A node of the tree where a walk reaches it: its hash, its depth and the bits of the path to it. */
export interface NodeAt {
  readonly h: Hex;
  readonly depth: number;
  readonly path: Uint8Array;
}

const onThePathTo = (key: Uint8Array, path: Uint8Array, depth: number): boolean => {
  for (let d = 0; d < depth; d += 1) if (bitAt(key, d) !== bitAt(path, d)) return false;
  return true;
};

/**
 * The children of `n` that lead to these keys and kinds. None below a node that holds a single leaf, because that
 * leaf's path is worked out without reading further.
 */
export const walkedInto = (n: TreeNode, at: NodeAt, to: ReturnType<typeof walkedTo>): NodeAt[] => {
  if ('key' in n) return [];
  const depth = at.depth + 1;
  return [
    { h: n.l, depth, path: at.path },
    { h: n.r, depth, path: withBit(at.path, at.depth) }
  ].filter(
    (c) =>
      c.h !== emptyAt(depth) &&
      (to.keys.some((k) => onThePathTo(k, c.path, depth)) || onAKind(depth, c.path, to.kinds) !== null)
  );
};

/** What one read asks the service to prove against one root, in one request. */
export interface ProofsAsk {
  readonly root: Hex;
  readonly records: readonly RecordName[];
  readonly kinds: readonly KindAsked[];
}

/**
 * The service's answer to one read: each record's leaf (null for none), each kind's leaves, the older leaves of every
 * record given, and one proof for all of them.
 */
export interface ProofsGiven {
  readonly records: readonly (TreeLeaf | null)[];
  readonly kinds: readonly (readonly TreeLeaf[])[];
  readonly older: readonly TreeLeaf[];
  readonly proof: TreeProof;
}

/** A subtree reached on the way down: its hash, and the lone leaf it holds when its node is one. */
interface Reached {
  readonly h: Hex;
  readonly lone?: { readonly key: Hex; readonly leaf: Hex; readonly chain: readonly Hex[] };
}

/** The proofs one read asks for, read down from its root; null for a root this service keeps no header making. */
export const proofsOf = (kept: KeptTree, ask: ProofsAsk): ProofsGiven | null => {
  if (ask.root !== EMPTY_ROOT && kept.makingRoot(ask.root) === undefined) return null;
  const { keys, kinds: kindKeys } = walkedTo(ask.records, ask.kinds);
  const siblings: TreeSibling[] = [];
  const found = new Map<Hex, Hex>();
  const below = (depth: number, at: Reached): [Reached, Reached] => {
    const empty: Reached = { h: emptyAt(depth + 1) };
    if (at.h === emptyAt(depth)) return [empty, empty];
    let lone = at.lone;
    if (lone === undefined) {
      const n = kept.node(at.h);
      if (n === undefined) throw new Error('a node of a root kept here is missing');
      if (!('key' in n)) return [{ h: n.l }, { h: n.r }];
      lone = { key: n.key, leaf: n.leaf, chain: loneChain(n.key, n.leaf) };
    }
    const down: Reached = { h: lone.chain[depth + 1]!, lone };
    return bitAt(fromHex(lone.key), depth) === 1 ? [empty, down] : [down, empty];
  };
  const walk = (depth: number, prefix: Uint8Array, at: Reached, under: Uint8Array[]): void => {
    const kind = onAKind(depth, prefix, kindKeys);
    const isEmpty = at.h === emptyAt(depth);
    if (under.length === 0 && kind === null) {
      if (!isEmpty && depth > 0) siblings.push({ depth, path: toHex(prefix), hash: at.h });
      return;
    }
    if (depth === TREE_HEIGHT) {
      if (!isEmpty) found.set(toHex(prefix), at.h);
      return;
    }
    if (isEmpty && (kind === 'inside' || under.length === 0)) return;
    const [l, r] = below(depth, at);
    walk(
      depth + 1,
      prefix,
      l,
      under.filter((k) => bitAt(k, depth) === 0)
    );
    walk(
      depth + 1,
      withBit(prefix, depth),
      r,
      under.filter((k) => bitAt(k, depth) === 1)
    );
  };
  walk(0, new Uint8Array(32), { h: ask.root }, keys);
  const leafAt = (key: Hex): TreeLeaf | null => {
    const h = found.get(key);
    if (h === undefined) return null;
    const l = kept.leaf(h);
    if (l === undefined) throw new Error('a leaf of a root kept here is missing');
    return l;
  };
  const records = ask.records.map((r) => leafAt(treeKeyOf(r)));
  const kinds = ask.kinds.map((k) => {
    const p = kindPrefixOf(k.store, k.kind);
    return [...found.keys()]
      .filter((key) => key.startsWith(p))
      .sort()
      .map((key) => leafAt(key)!);
  });
  return { records, kinds, older: [...olderOf(kept, [...records, ...kinds.flat()]).values()], proof: { siblings } };
};

/** The hash of the leaf at `key` in the tree at `root`, looked up down from that root; null for an empty position. */
const leafHashAt = (kept: KeptTree, root: Hex, key: Hex): Hex | null => {
  const k = fromHex(key);
  let at = root;
  for (let depth = 0; depth < TREE_HEIGHT; depth += 1) {
    if (at === emptyAt(depth)) return null;
    const n = kept.node(at);
    if (n === undefined) throw new Error('a node of a root kept here is missing');
    if ('key' in n) return n.key === key ? n.leaf : null;
    at = bitAt(k, depth) === 1 ? n.r : n.l;
  }
  return at === emptyAt(TREE_HEIGHT) ? null : at;
};

/**
 * Every entry of `entries` newer than its record's leaf in the tree at `root`, in the order entered.
 * @returns null for a root this service keeps no header making.
 */
export const pendingAt = (kept: KeptTree, entries: readonly ManifestEntry[], root: Hex): ManifestEntry[] | null => {
  if (root !== EMPTY_ROOT && kept.makingRoot(root) === undefined) return null;
  const versions = new Map<Hex, number>();
  const versionAt = (key: Hex): number => {
    let v = versions.get(key);
    if (v === undefined) {
      const h = leafHashAt(kept, root, key);
      const l = h === null ? undefined : kept.leaf(h);
      if (h !== null && l === undefined) throw new Error('a leaf of a root kept here is missing');
      v = l?.version ?? 0;
      versions.set(key, v);
    }
    return v;
  };
  return entries.filter((e) => versionAt(treeKeyOf(e)) < e.version);
};
