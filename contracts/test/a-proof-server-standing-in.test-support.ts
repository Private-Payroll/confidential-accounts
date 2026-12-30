/** A proof server on this machine that proves nothing: it reads what it is sent, counts it, and answers as a test says. */
import { createServer, type ServerResponse } from 'node:http';

import { portOf } from 'vaults-core/testing/port-of.js';

/** What a real server's answer is to the ledger: a proof by its tag and version, its bytes made up here. */
const A_PROOF = new Uint8Array([...new TextEncoder().encode('midnight:proof-versioned:'), 1, 4, 7]);

/** What a proof server of ledger 9 says of itself. */
const OF_LEDGER_9 = [9, 0, 2].join('.');

/** One request for a proof, once it was read whole: how much was sent, and what may be answered. */
export interface AskedToProve {
  readonly bytes: number;
  /** Answers with a well-formed proof. */
  readonly proof: () => void;
  readonly answer: (status: number, body?: string) => void;
}

/** Listens until closed; `proving` answers each request for a proof, and `version` is what it says of itself. */
export const aProofServerStandingIn = async (
  proving: (asked: AskedToProve) => void,
  version: (res: ServerResponse) => void = (res) => res.end(OF_LEDGER_9)
) => {
  const seen = { versions: 0, proofs: 0, others: 0 };
  const server = createServer((req, res) => {
    let bytes = 0;
    req.on('data', (chunk: Uint8Array) => {
      bytes += chunk.length;
    });
    req.on('end', () => {
      if (req.url === '/version') {
        seen.versions += 1;
        version(res);
        return;
      }
      if (req.url !== '/prove') {
        seen.others += 1;
        res.writeHead(404).end();
        return;
      }
      seen.proofs += 1;
      proving({
        bytes,
        proof: () => res.end(A_PROOF),
        answer: (status, body = '') => res.writeHead(status).end(body)
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  return {
    at: `http://127.0.0.1:${portOf(server)}`,
    seen,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  };
};
