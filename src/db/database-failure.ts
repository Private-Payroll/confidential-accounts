/** Whether a thrown value is the database failing, which a request cannot cause or fix, rather than a refusal of it. */
import postgres from 'postgres';

/** The codes postgres.js and Node give a connection that dropped, ended, timed out or could not be made. */
const CONNECTION_FAILED = new Set([
  'CONNECTION_CLOSED',
  'CONNECTION_ENDED',
  'CONNECTION_DESTROYED',
  'CONNECT_TIMEOUT',
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE'
]);

/** True for an error the database server answered with, or a connection to it that failed. */
export const isADatabaseFailure = (e: unknown): boolean =>
  e instanceof postgres.PostgresError ||
  (e instanceof Error && 'code' in e && typeof e.code === 'string' && CONNECTION_FAILED.has(e.code));
