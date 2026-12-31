/** Answers the wallet's proving keys at `/keys/` from the folder they lie in, for the development server and a built wallet alike. */
import express from 'express';
import type { Plugin } from 'vite';

import { KEYS_DIR } from './scripts/vendor-places.mjs';

/** A key whole, asked for again each time since an old one proves nothing; for anything else a plain 404 that nothing
 * keeps, since one kept would stop a person's payments after the key is there. */
export function keysFrom(folder: string) {
  const keys = express();
  keys.disable('x-powered-by');
  keys.use(
    express.static(folder, {
      index: false,
      redirect: false,
      cacheControl: false,
      setHeaders: (res) => {
        res.setHeader('Cache-Control', 'no-cache');
      }
    })
  );
  const notThere = (_req: express.Request, res: express.Response): void => {
    res.status(404).set('Cache-Control', 'no-store').type('text').send('This wallet has no such key.');
  };
  keys.use(notThere);
  /* Four parameters are how a handler of failures is known: a file that cannot be read is as good as not there. */
  keys.use((_failure: unknown, req: express.Request, res: express.Response, _next: express.NextFunction) => {
    notThere(req, res);
  });
  return keys;
}

/** The plugin that has both servers answer them. The build leaves them out: they are copied nowhere. */
export function keysServed(folder: string = KEYS_DIR): Plugin {
  return {
    name: 'keys-served',
    configureServer: ({ middlewares }) => {
      middlewares.use('/keys', keysFrom(folder));
    },
    configurePreviewServer: ({ middlewares }) => {
      middlewares.use('/keys', keysFrom(folder));
    }
  };
}
