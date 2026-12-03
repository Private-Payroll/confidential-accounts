/*
 * Whether a commit this database server confirms is on disk. Asked once, when
 * the company store opens, before anything is read or written.
 */

/** A tagged query with no values, as the driver and a transaction inside it both offer. */
export type RecordsQuery = (
  strings: TemplateStringsArray,
  ...values: string[]
) => PromiseLike<readonly Record<string, unknown>[]>;

/**
 * Why a commit this server confirms may not be on disk, or null when it is: `fsync` off loses it, except on a
 * Neon compute, which replicates its log to a quorum and is known by a timeline its own configuration declares.
 */
export const whyCommitsMayNotBeDurable = (s: {
  readonly fsync: string;
  /** The Neon timeline the server's own configuration defines, or null when it defines none. */
  readonly neonTimeline: string | null;
}): string | null => {
  if (s.fsync === 'on') return null;
  if (s.neonTimeline !== null && s.neonTimeline !== '') return null;
  return (
    `this database server runs with fsync ${s.fsync}, so a commit it acknowledges can be lost ` +
    'when its power fails, and it is not a server that makes commits durable by replicating its log. ' +
    "A vault's note pool is the only record of what its notes are, and a write that is acknowledged " +
    'and then lost is a note nobody can name. What resolves it: turn fsync on for this server, or ' +
    'point DATABASE_URL at one that has it on.'
  );
};

/** Reads the two settings `whyCommitsMayNotBeDurable` needs, and refuses on its answer. */
export async function assertCommitsAreDurable(sql: RecordsQuery): Promise<void> {
  const [row] = await sql`
    SELECT current_setting('fsync') AS fsync,
           (SELECT setting FROM pg_settings
            WHERE name = 'neon.timeline_id' AND context = 'postmaster') AS neon`;
  const neon = row?.neon;
  const why = whyCommitsMayNotBeDurable({
    fsync: String(row?.fsync),
    neonTimeline: typeof neon === 'string' ? neon : null
  });
  if (why !== null) throw new Error(why);
}
