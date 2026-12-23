/** How the service answers what a route threw: a database failure 503 with a plain sentence, a refusal 400 with its own. */
import type express from 'express';
import { messageOf, nameOf } from 'vaults-core/core/what-was-thrown.js';

import { isADatabaseFailure } from '../db/database-failure.js';
import { appendRefusal } from './refusal-log.js';

/** What a 503 says when the records could not be reached: never the database's own words. */
export const RECORDS_UNREACHABLE = {
  code: 'records-unreachable',
  error:
    "the service could not reach the company's records just now. Read them again before deciding anything, then try again.",
  retryAfterSeconds: 2
} as const;

const answerTheDatabaseFailed = (req: express.Request, res: express.Response, e: unknown): void => {
  appendRefusal(req.method, req.originalUrl, 503, nameOf(e), messageOf(e));
  res.setHeader('Retry-After', String(RECORDS_UNREACHABLE.retryAfterSeconds));
  res.status(503).json(RECORDS_UNREACHABLE);
};

/**
 * Keeps every refusal (`appendRefusal` cannot throw) and answers 400 with its message, or 503 when the database failed.
 * Do not redact here: the disk and the page each redact at their own boundary, and a third pass would hide a defect in either.
 */
export const wrap =
  (fn: express.RequestHandler): express.RequestHandler =>
  async (req, res, next) => {
    try {
      await fn(req, res, next);
    } catch (e: unknown) {
      if (isADatabaseFailure(e)) {
        answerTheDatabaseFailed(req, res, e);
        return;
      }
      const reason = messageOf(e);
      appendRefusal(req.method, req.originalUrl, 400, nameOf(e), reason);
      res.status(400).json({ error: reason });
    }
  };

/** The app's last error handler: a database failure a middleware passed on answers 503; anything else goes to Express's own. */
export const databaseFailuresAnswered: express.ErrorRequestHandler = (e, req, res, next) => {
  if (res.headersSent || !isADatabaseFailure(e)) {
    next(e);
    return;
  }
  answerTheDatabaseFailed(req, res, e);
};
