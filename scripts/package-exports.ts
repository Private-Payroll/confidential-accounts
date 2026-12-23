/** Reads a package's `exports` map as Node reads it, for whichever conditions the asker resolves through. */

/** The condition this repository's packages export their TypeScript under. Its own name, so that a project which sets a
 * condition called `source` for its own packages is still given the built library. */
export const SOURCE_CONDITION = 'midnight-accounts-source';

/** The target an `exports` value names: the first of its conditions, in the map's own order, that is one of `conditions`. */
function conditionTarget(value: unknown, conditions: readonly string[]): string | undefined {
  if (typeof value === 'string') return value;
  if (value === null || typeof value !== 'object') return undefined;
  const inner = Array.isArray(value)
    ? value
    : Object.entries(value).flatMap(([condition, v]) => (conditions.includes(condition) ? [v] : []));
  for (const v of inner) {
    const target = conditionTarget(v, conditions);
    if (target !== undefined) return target;
  }
  return undefined;
}

/**
 * How another package names a file of this one: what its `exports` call the path, a `*` pattern taken as written.
 *
 * @param spelled the file from the package's folder, with the extension the importer writes
 * @returns the name, for a path the map gives one, else undefined
 */
export function exportedName(
  { name, exports }: { name: string; exports?: unknown },
  spelled: string,
  conditions: readonly string[]
): string | undefined {
  const stem = (path: string): string => path.replace(/\.[a-z]+$/iu, '');
  const keys = exports !== null && typeof exports === 'object' ? Object.keys(exports) : [];
  const targets = keys.map((key): [string, string | undefined] => [key, exportTarget(exports, key, conditions)]);
  const path = `./${spelled}`;
  const exact = targets.find(([key, target]) => !key.includes('*') && target && stem(target) === stem(path));
  if (exact) return name + exact[0].slice(1);
  for (const [key, target] of targets) {
    const [head, tail] = target?.split('*') ?? [];
    if (head === undefined || tail === undefined || !path.startsWith(head)) continue;
    const star = (tail === '' ? path : stem(path)).slice(head.length);
    return name + key.slice(1).replace('*', star);
  }
  return undefined;
}

/**
 * What a package's `exports` maps one subpath (`.`, `./browser`) to: an exact key, else the longest `*` pattern that matches.
 *
 * @returns undefined when the map names no such subpath, which Node refuses
 */
export function exportTarget(exportsMap: unknown, subpath: string, conditions: readonly string[]): string | undefined {
  const subpaths =
    exportsMap !== null &&
    typeof exportsMap === 'object' &&
    !Array.isArray(exportsMap) &&
    Object.keys(exportsMap).every((k) => k.startsWith('.'));
  if (!subpaths) return subpath === '.' ? conditionTarget(exportsMap, conditions) : undefined;
  const map = new Map<string, unknown>(Object.entries(exportsMap));
  if (map.has(subpath)) return conditionTarget(map.get(subpath), conditions);
  const patterns = [...map.keys()].filter((k) => k.includes('*')).sort((a, b) => b.indexOf('*') - a.indexOf('*'));
  for (const key of patterns) {
    const [head, tail] = [key.slice(0, key.indexOf('*')), key.slice(key.indexOf('*') + 1)];
    if (subpath.startsWith(head) && subpath.endsWith(tail) && subpath.length >= head.length + tail.length) {
      const target = conditionTarget(map.get(key), conditions);
      return target?.replaceAll('*', subpath.slice(head.length, subpath.length - tail.length));
    }
  }
  return undefined;
}
