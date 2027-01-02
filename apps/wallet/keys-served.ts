/** Answers the wallet's proving keys at `/keys/` from the folder they lie in, for the development server and a built wallet alike. */
import express from 'express';
import type { Plugin } from 'vite';

import { KEYS_DIR } from './scripts/vendor-places.mjs';

/**
 * Answers a key file whole, checked for a newer one each time, because an outdated key makes proofs the chain refuses.
 * Any other path gets a 404 never cached: a cached one would go on stopping payments once the key is there.
 */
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
  /*
   * Express recognises an error handler by its four parameters, so all four stay. A file that cannot be read is
   * answered as a missing one.
   */
  keys.use((_failure: unknown, req: express.Request, res: express.Response, _next: express.NextFunction) => {
    notThere(req, res);
  });
  return keys;
}

/**
 * A Vite plugin that serves the keys from the development server and the preview server. It copies no key into the
 * build.
 */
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
