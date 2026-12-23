/** One question to a network's indexer, answered whole or refused. */

/** How long a read of the service or the chain may go unanswered before its reader stops waiting. */
export const READ_BOUND_MS = 20_000;

/**
 * Asks the indexer one GraphQL question and returns the data of its answer.
 * @throws when the indexer answers with an error status, or refuses the question
 */
export async function askIndexer<Data>(
  indexerUri: string,
  query: string,
  variables: Readonly<Record<string, string>>,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch
): Promise<Data | null | undefined> {
  const answered = await fetcher(indexerUri, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables }),
    signal
  });
  if (!answered.ok) throw new Error(`the indexer answered ${answered.status}.`);
  const body: { errors?: unknown; data?: Data | null } = await answered.json();
  if (body.errors !== undefined) throw new Error('the indexer refused the read.');
  return body.data;
}
