/** The gate for a route keyed by a child record (a proposal, a run): missing and not yours are the same 404. */
import type express from 'express';

/**
 * Lets through only a member of the company that holds the record the route names.
 * @param find the record's read, awaited before membership is asked.
 * @param isMember the service's answer to membership, awaited before anything is let through.
 */
export const ownedBy =
  (
    param: string,
    find: (id: string) => Promise<{ accountId: string } | null>,
    isMember: (accountId: string, userId: string) => Promise<boolean>
  ): express.RequestHandler =>
  (req, res, next) => {
    find(String(req.params[param]))
      .then(async (record) => record !== null && (await isMember(record.accountId, req.userId ?? '')))
      .then(
        (member) => (member ? next() : res.status(404).json({ error: 'not found' })),
        (e: unknown) => next(e)
      );
  };
