/** A company's seat directory filings, its record tree headers, and the reads of its manifest the routes ask. */
import { canonical, type Hex } from 'vaults-core/core/crypto.js';
import { entryIdOf, type ManifestEntry } from 'vaults-core/midnight/record-manifest.js';
import {
  EMPTY_ROOT,
  grownRoot,
  type HeadersPage,
  headersPageOf,
  type KeptTree,
  leavesNamedBy,
  type NodeAt,
  pendingAt,
  type ProofsAsk,
  TREE_HEIGHT,
  type TreeHeader,
  treeHeaderFilingRefusal,
  treeKeyOf,
  type TreeLeaf,
  type TreeNode,
  type TreeNodes,
  walkedInto,
  walkedTo,
  ZERO
} from 'vaults-core/midnight/record-tree.js';
import type { DirectoryFiling } from 'vaults-core/midnight/seat-directory.js';
import { z } from 'zod';

import type { CompanyScope, CompanyWrite } from '../company-store.js';
import { enterInManifest, type ManifestRefusal } from './manifest.js';
import { asJson, bodyOf, insertRows } from './versioned.js';

const filing = bodyOf<DirectoryFiling>('directory filing', z.object({ company: z.string(), version: z.number() }));
const header = bodyOf<TreeHeader>(
  'tree header',
  z.object({ seq: z.number(), root: z.string(), changes: z.array(z.object({ leaf: z.object({}) })) })
);
const leaf = bodyOf<TreeLeaf>('tree leaf', z.object({ store: z.string(), version: z.number() }));
const entry = bodyOf<ManifestEntry>('manifest entry', z.object({ version: z.number(), digest: z.string() }));
const node = bodyOf<TreeNode>(
  'tree node',
  z.union([z.object({ l: z.string(), r: z.string() }), z.object({ key: z.string(), leaf: z.string() })])
);
const bodies = <T>(body: z.ZodType<T>) => z.array(z.object({ body }));

/** The company's directory filings, in version order. */
export const directoryFilingsOf = async (s: CompanyScope): Promise<DirectoryFiling[]> =>
  bodies(filing)
    .parse(await s.sql`SELECT body FROM directories WHERE company = ${s.company} ORDER BY version`)
    .map((r) => r.body);

/** Files the next directory version; false when the filing is not the next one. */
export const fileDirectory = async (s: CompanyWrite, f: DirectoryFiling): Promise<boolean> => {
  const [newest] = z
    .array(z.object({ version: z.number() }))
    .parse(await s.sql`SELECT version FROM directories WHERE company = ${s.company} ORDER BY version DESC LIMIT 1`);
  if (f.version !== (newest?.version ?? 0) + 1) return false;
  const done = await s.sql`
    INSERT INTO directories (company, version, position, body) VALUES (${s.company}, ${f.version}, ${s.position}, ${s.sql.json(asJson(f))})
    ON CONFLICT DO NOTHING`;
  return done.count === 1;
};

/** The nodes under `root` a walk to these keys and kinds reaches, read a level at a time, and the leaves it reaches. */
const nodesReached = async (
  s: CompanyScope,
  root: Hex,
  to: ReturnType<typeof walkedTo>
): Promise<{ nodes: TreeNodes; leaves: Hex[] }> => {
  const nodes: TreeNodes = new Map();
  const leaves: Hex[] = [];
  let level: NodeAt[] = root === EMPTY_ROOT ? [] : [{ h: root, depth: 0, path: new Uint8Array(32) }];
  while (level.length > 0) {
    const asked = level.filter((at) => at.depth < TREE_HEIGHT);
    leaves.push(...level.filter((at) => at.depth === TREE_HEIGHT).map((at) => at.h));
    const read = new Map(
      z
        .array(z.object({ hash: z.string(), body: node }))
        .parse(
          await s.sql`SELECT hash, body FROM tree_nodes WHERE company = ${s.company} AND hash = ANY(${asked.map((at) => at.h)})`
        )
        .map((r) => [r.hash, r.body] as const)
    );
    level = asked.flatMap((at) => {
      const n = read.get(at.h);
      if (n === undefined) return [];
      nodes.set(at.h, n);
      if ('key' in n) leaves.push(n.leaf);
      return walkedInto(n, at, to);
    });
  }
  return { nodes, leaves };
};

/** The leaves by these hashes and every older leaf of the same records, in one read. */
const leavesFrom = async (s: CompanyScope, hashes: readonly Hex[]): Promise<Map<Hex, TreeLeaf>> =>
  new Map(
    z
      .array(z.object({ hash: z.string(), body: leaf }))
      .parse(
        await s.sql`
        WITH RECURSIVE chain (hash, body) AS (
          SELECT hash, body FROM tree_leaves WHERE company = ${s.company} AND hash = ANY(${hashes})
          UNION
          SELECT l.hash, l.body FROM tree_leaves l JOIN chain c ON l.company = ${s.company} AND l.hash = c.body->>'prior')
        SELECT hash, body FROM chain`
      )
      .map((r) => [r.hash, r.body] as const)
  );

/** The first header kept whose root this service made, or undefined. */
const headerMaking = async (s: CompanyScope, root: Hex): Promise<TreeHeader | undefined> =>
  bodies(header).parse(
    await s.sql`
    SELECT h.body FROM tree_headers h
    WHERE h.company = ${s.company} AND h.root = ${root}
      AND EXISTS (SELECT 1 FROM tree_nodes n WHERE n.company = ${s.company} AND n.hash = ${root})
    ORDER BY h.ordinal LIMIT 1`
  )[0]?.body;

/** What a read at `root` reaches of the tree: the header making it, the nodes down to what it asks, and those leaves. */
const treeReached = async (s: CompanyScope, root: Hex, to: ReturnType<typeof walkedTo>): Promise<KeptTree> => {
  const making = await headerMaking(s, root);
  const { nodes, leaves } = making === undefined ? { nodes: new Map(), leaves: [] } : await nodesReached(s, root, to);
  const held = await leavesFrom(s, leaves);
  return {
    headersAt: () => [],
    makingRoot: (r) => (r === root ? making : undefined),
    leaf: (h) => held.get(h),
    node: (h) => nodes.get(h)
  };
};

/** The tree as a proof read at its root reaches it. */
export const treeForProofs = (s: CompanyScope, ask: Pick<ProofsAsk, 'root' | 'records' | 'kinds'>): Promise<KeptTree> =>
  treeReached(s, ask.root, walkedTo(ask.records, ask.kinds));

/** The manifest entries named by these ids, by id. */
const entriesNamed = async (s: CompanyScope, ids: readonly string[]): Promise<Map<string, ManifestEntry>> =>
  new Map(
    z
      .array(z.object({ entry_id: z.string(), body: entry }))
      .parse(
        await s.sql`SELECT entry_id, body FROM manifest_entries WHERE company = ${s.company} AND entry_id = ANY(${ids})`
      )
      .map((r) => [r.entry_id, r.body] as const)
  );

/** The headers kept after `after`, at most `limit` batches, with the entries they name and their older leaves. */
export const headersPage = async (s: CompanyScope, after: number, limit: number): Promise<HeadersPage> => {
  const headers = bodies(header)
    .parse(
      await s.sql`
      SELECT body FROM tree_headers
      WHERE company = ${s.company} AND seq > ${after} AND seq <= ${after + Math.max(1, limit)} ORDER BY ordinal`
    )
    .map((r) => r.body);
  const named = await entriesNamed(s, [...new Set(headers.flatMap((h) => h.changes.map((c) => c.leaf.entryId)))]);
  const older = await leavesFrom(
    s,
    headers.flatMap((h) =>
      h.changes.flatMap((c) => (c.prior === null || c.prior.prior === ZERO ? [] : [c.prior.prior]))
    )
  );
  const kept: KeptTree = {
    headersAt: (seq) => headers.filter((x) => x.seq === seq),
    makingRoot: () => undefined,
    leaf: (h) => older.get(h),
    node: () => undefined
  };
  return headersPageOf(kept, (id) => named.get(id), after, limit);
};

/** The directory versions the tree passed over below its newest anchored one. */
export const directoryPassedOver = async (s: CompanyScope): Promise<ReadonlySet<number>> =>
  new Set(
    z
      .array(z.object({ v: z.number() }))
      .parse(
        await s.sql`
        SELECT g::int AS v FROM generate_series(1, (
          SELECT version FROM tree_changes WHERE company = ${s.company} AND store = 'directory' ORDER BY version DESC LIMIT 1
        ) - 1) AS g
        WHERE NOT EXISTS (
          SELECT 1 FROM tree_changes t WHERE t.company = ${s.company} AND t.store = 'directory' AND t.version = g)
        ORDER BY g`
      )
      .map((r) => r.v)
  );

/** The newest version the manifest holds of each record, in the order asked, 0 for one it holds none of; one read. */
export const newestEnteredOf = async (s: CompanyScope, recordKeys: readonly string[]): Promise<number[]> => {
  const newest = new Map(
    z
      .array(z.object({ record_key: z.string(), v: z.number() }))
      .parse(
        await s.sql`
        SELECT record_key, max(version) AS v FROM manifest_entries
        WHERE company = ${s.company} AND record_key = ANY(${recordKeys}) GROUP BY record_key`
      )
      .map((r) => [r.record_key, r.v] as const)
  );
  return recordKeys.map((k) => newest.get(k) ?? 0);
};

/** The entries a tree at `root` leaves open, in the order they were entered; null when the tree never had that root. */
export const entriesOpenAt = async (s: CompanyScope, root: Hex): Promise<ManifestEntry[] | null> => {
  let at = -1;
  if (root !== EMPTY_ROOT) {
    const [made] = z
      .array(z.object({ seq: z.number() }))
      .parse(
        await s.sql`SELECT seq FROM tree_headers WHERE company = ${s.company} AND root = ${root} ORDER BY ordinal LIMIT 1`
      );
    if (made === undefined) return null;
    at = made.seq;
  }
  return bodies(entry)
    .parse(
      await s.sql`
      SELECT m.body FROM manifest_entries m
      WHERE m.company = ${s.company} AND m.tree_key IN (
        SELECT t.tree_key FROM tree_changes t
        WHERE t.company = ${s.company} AND (t.seq > ${at} OR t.seq IN (
          SELECT h.seq FROM tree_headers h WHERE h.company = ${s.company} AND h.raced AND h.seq <= ${at}))
        UNION
        SELECT e.tree_key FROM manifest_entries e
        WHERE e.company = ${s.company} AND NOT EXISTS (
          SELECT 1 FROM tree_changes t WHERE t.company = ${s.company} AND t.tree_key = e.tree_key AND t.version >= e.version))
      ORDER BY m.ordinal`
    )
    .map((r) => r.body);
};

/** The entries not yet anchored at `root`, in the order they were entered; null when this service never made that root. */
export const entriesPendingAt = async (s: CompanyScope, root: Hex): Promise<ManifestEntry[] | null> => {
  const open = await entriesOpenAt(s, root);
  if (open === null) return null;
  return pendingAt(await treeReached(s, root, walkedTo(open, [])), open, root);
};

/** What the filing rule reads of the tree: the headers next to the one filed and the older leaves of what it changes. */
const keptAround = async (s: CompanyScope, h: TreeHeader): Promise<KeptTree & { readonly here: TreeHeader[] }> => {
  const near = bodies(header)
    .parse(
      await s.sql`
      SELECT body FROM tree_headers WHERE company = ${s.company} AND seq IN (${h.seq - 1}, ${h.seq}) ORDER BY ordinal`
    )
    .map((r) => r.body);
  const keys = [...new Set(h.changes.map((c) => treeKeyOf(c.leaf)))];
  const leaves = new Map(
    z
      .array(z.object({ hash: z.string(), body: leaf }))
      .parse(await s.sql`SELECT hash, body FROM tree_leaves WHERE company = ${s.company} AND tree_key = ANY(${keys})`)
      .map((r) => [r.hash, r.body] as const)
  );
  const unread = (): never => {
    throw new Error('the tree read for a filing holds only the headers and leaves the filing rule asks for');
  };
  return {
    here: near.filter((x) => x.seq === h.seq),
    headersAt: (seq) => near.filter((x) => x.seq === seq),
    leaf: (hash) => leaves.get(hash),
    makingRoot: unread,
    node: unread
  };
};

const nodeHeld = async (s: CompanyScope, hash: Hex): Promise<boolean> =>
  (await s.sql`SELECT 1 FROM tree_nodes WHERE company = ${s.company} AND hash = ${hash}`).length > 0;

/** Writes the nodes a header's changes make, when it follows a root this service made and makes the root it names. */
const growTheTree = async (s: CompanyWrite, h: TreeHeader): Promise<void> => {
  const from = h.seq === 0 ? EMPTY_ROOT : h.previousRoot;
  if ((await nodeHeld(s, h.root)) || (from !== EMPTY_ROOT && !(await nodeHeld(s, from)))) return;
  const { nodes } = await nodesReached(
    s,
    from,
    walkedTo(
      h.changes.map((c) => c.leaf),
      []
    )
  );
  const read = new Set(nodes.keys());
  if (grownRoot(nodes, from, h.changes) !== h.root) return;
  await insertRows(
    s,
    'tree_nodes',
    ['company', 'hash', 'position', 'body'],
    [...nodes]
      .filter(([hash]) => !read.has(hash))
      .map(([hash, n]) => ({ company: s.company, hash, position: s.position, body: s.sql.json(asJson(n)) })),
    'skip'
  );
};

/** Files a tree header with any entries it names that the manifest lacks; the reason it is refused, or null. */
export const fileTreeHeader = async (
  s: CompanyWrite,
  h: TreeHeader,
  given: readonly ManifestEntry[] = []
): Promise<string | ManifestRefusal | null> => {
  const kept = await keptAround(s, h);
  const named = [...new Set(h.changes.map((c) => c.leaf.entryId as string))];
  const held = await entriesNamed(s, named);
  const handed = new Map(given.map((e) => [entryIdOf(e), e] as const).filter(([id]) => named.includes(id)));
  const why = treeHeaderFilingRefusal(kept, (id) => held.get(id) ?? handed.get(id), h);
  if (why !== null) return why;
  const toEnter = [...handed].filter(([id]) => !held.has(id)).map(([, e]) => e);
  const refused = await enterInManifest(s, toEnter, true);
  if (refused !== null) return refused;
  if (kept.here.some((x) => canonical(x) === canonical(h))) return null;
  await s.sql`
    INSERT INTO tree_headers (company, seq, root, raced, position, body)
    VALUES (${s.company}, ${h.seq}, ${h.root}, ${kept.here.length > 0}, ${s.position}, ${s.sql.json(asJson(h))})`;
  await insertRows(
    s,
    'tree_changes',
    ['company', 'seq', 'tree_key', 'store', 'version', 'position'],
    h.changes.map((c) => ({
      company: s.company,
      seq: h.seq,
      tree_key: treeKeyOf(c.leaf),
      store: c.leaf.store,
      version: c.leaf.version,
      position: s.position
    })),
    'refuse'
  );
  await insertRows(
    s,
    'tree_leaves',
    ['company', 'hash', 'tree_key', 'position', 'body'],
    leavesNamedBy(h).map(([hash, l]) => ({
      company: s.company,
      hash,
      tree_key: treeKeyOf(l),
      position: s.position,
      body: s.sql.json(asJson(l))
    })),
    'skip'
  );
  await growTheTree(s, h);
  return null;
};
