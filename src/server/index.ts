/**
 * The product's server: builds the routes from `service-parts.ts`, mounts each job's routes, and listens on loopback
 * unless `SERVE=0`.
 */
import cors from 'cors';
import express from 'express';
import { z } from 'zod';

import { bigintJsonReplacer } from '../core/crypto.js';
import type { Invite } from '../core/types.js';
import { accountRoutes } from './account-routes.js';
import { authedBy } from './authed.js';
import { ownedBy } from './owned-by.js';
import { payslipRoutes } from './payslip-routes.js';
import { ownsPersonBy, personHeldIn } from './people-route.js';
import { parameterSources, startProvingParameters } from './proving-parameters.js';
import { memberOrReaderReading } from './readers-route.js';
import { mountRecordsAndChainRoutes } from './records-and-chain-routes.js';
import { appendRefusal, refusalLogPath } from './refusal-log.js';
import {
  accounts,
  book,
  chosen,
  companyRecords,
  cookieScope,
  DATABASE,
  handed,
  identity,
  ledger,
  limiter,
  NETWORK,
  payroll,
  proofs,
  recordsSql,
  refuseToStart,
  startup,
  store,
  walletIdentity,
  walletIdentityRefusal,
  writeCapability
} from './service-parts.js';
import { signInRoutes } from './sign-in-routes.js';
import type {} from './signed-in-request.js';
import { vaultArtefactPlaces } from './vault-artefacts.js';
import { appendWebConsole, webConsoleLogPath } from './web-console-log.js';
import { databaseFailuresAnswered, wrap } from './what-a-route-threw.js';

const app = express();
/* `res.json` throws on a bigint; without this replacer every route that answers an amount fails. */
app.set('json replacer', bigintJsonReplacer);
app.use(cors());

/** The caller's IP (counted, never stored) and user agent (kept with each sign-in) for the limiter and the sign-in list. */
const context = (req: express.Request) => ({
  ip: req.ip ?? null,
  userAgent: String(req.headers['user-agent'] ?? '').slice(0, 200) || null
});

/*
 * Keyed on the caller, not the invitation, so a guesser gets no fresh allowance per guess; recorded before the lookup.
 * A caller with no address (no socket: a test driving the app directly) is neither counted nor refused.
 */
const meteredOfferLookup = async (req: express.Request, res: express.Response): Promise<boolean> => {
  const from = context(req).ip;
  if (!from) return true;
  const decision = await limiter.record('invite-offer', from);
  if (decision.allowed) return true;
  res.setHeader('Retry-After', String(decision.retryAfterSeconds));
  res.status(429).json({
    error:
      'too many invitation lookups from here. This door answers anybody who has a link, ' +
      `so it is metered — try again in ${decision.retryAfterSeconds} seconds.`,
    retryAfterSeconds: decision.retryAfterSeconds
  });
  return false;
};

/**
 * Resolves the sign-in. A write that came on the cookie is refused unless it came from this application's own page:
 * the browser sends the cookie unasked.
 */
const authed: express.RequestHandler = authedBy({
  identity,
  cookieScope,
  appOrigin: () => process.env.APP_ORIGIN
});

/* Every account-scoped route passes this; the same 404 for a missing account and one not yours, so no id is enumerated. */
const member: express.RequestHandler = memberOrReaderReading(
  (id, user) => accounts.membership(id, user),
  (id) => store.getAccount(id)
);

const ownsProposal = ownedBy(
  'id',
  (id) => store.getProposal(id),
  (accountId, userId) => accounts.membership(accountId, userId)
);
const personHeldFor = personHeldIn(
  () => companyRecords,
  (accountId, userId) => accounts.membership(accountId, userId)
);
const ownsPerson = ownsPersonBy(personHeldFor);

/*
 * A body still carrying a signing secret is refused by reason, before anything does work with the secret in the request.
 * It reads the body, so it goes after `authed`, never before.
 */
const refuseSigningSecret: express.RequestHandler = (req, res, next) => {
  const body = req.body;
  if (body && typeof body === 'object' && 'signingSecret' in body) {
    const reason =
      'this endpoint does not accept a signing secret. An approval is a call the ' +
      "signer's own device proves, and the key never leaves it. Send the proven " +
      'transaction alone. Treat any key that has already been sent this way as ' +
      'disclosed and replace it.';
    appendRefusal(req.method, req.originalUrl, 400, 'SigningSecretRefused', reason);
    res.status(400).json({ error: reason, code: 'signing-secret-refused' });
    return;
  }
  next();
};

await mountRecordsAndChainRoutes(app, {
  recordsSql,
  startup,
  handed,
  ledger,
  store,
  book,
  companyRecords,
  writeCapability,
  NETWORK,
  authed,
  member,
  ownsPerson,
  personHeldFor,
  ownsProposal,
  refuseSigningSecret,
  meteredOfferLookup
});

app.use(express.json({ limit: '1mb' }));

/* Said at boot: such a company's address was invented here, and every key derived from it changes on a real deployment. */
if (process.env.ALLOW_SIMULATED_COMPANY_ADDRESS === '1') {
  console.warn(
    '\n  !! ALLOW_SIMULATED_COMPANY_ADDRESS=1 — companies whose address this server\n' +
      '     invented can be unlocked with a wallet. Every key derived from one changes\n' +
      '     the day a contract is deployed. Development only.\n'
  );
}

/* Said at boot: with this set, any page served from this machine can write to a file through a route with no sign-in. */
const WEB_CONSOLE_SINK = process.env.ALLOW_WEB_CONSOLE_SINK === '1';
if (WEB_CONSOLE_SINK) {
  console.warn(
    '\n  !! ALLOW_WEB_CONSOLE_SINK=1 — any page on this machine can write to\n' +
      `     ${webConsoleLogPath()}\n` +
      '     No session is required. Development only.\n'
  );
}

/* Not defaulted: trusting `X-Forwarded-For` when nothing sets it lets a client pick its own address and escape the limit. */
if (process.env.TRUST_PROXY) app.set('trust proxy', process.env.TRUST_PROXY);

signInRoutes(app, { identity, cookieScope, walletIdentity, walletIdentityRefusal, authed, wrap, context });

/* `ok` is false once a write is overdue; `writing` never names the company, because this route answers anybody. */
app.get('/api/health', (_req, res) => {
  const tracked = typeof ledger.writeInFlight === 'function';
  const writing = tracked ? ledger.writeInFlight!() : null;
  res.json({
    ok: !writing?.overdue,
    ledger: ledger.describe(),
    proofs: proofs.describe(),
    ...(tracked ? { writing } : {})
  });
});

/*
 * Registered only when the relaxation is declared, so a production build answers an ordinary 404.
 * Always 204: the page must learn nothing from it and cannot fail because of it.
 */
if (WEB_CONSOLE_SINK) {
  const webConsolePost = z.object({
    page: z.string().max(2048).default(''),
    entries: z
      .array(
        z.object({
          level: z.string().max(32),
          message: z.string().max(20_000),
          stack: z.string().max(20_000).optional()
        })
      )
      .max(500)
      .default([])
  });

  app.post('/api/dev/web-console', (req, res) => {
    const body = webConsolePost.safeParse(req.body);
    if (body.success && body.data.entries.length > 0) {
      appendWebConsole(body.data.page, body.data.entries);
    }
    res.status(204).end();
  });
}

accountRoutes(app, {
  store,
  accounts,
  identity,
  ledger,
  chosen,
  companyRecordStore: companyRecords,
  authed,
  member,
  wrap
});

payslipRoutes(app, { limiter, payroll, authed, wrap, context });

/** An admin takes an invitation back by the person, not the token: the admin never holds the token, and no route gives it out. */
app.post(
  '/api/employees/:id/invite/revoke',
  authed,
  ownsPerson,
  wrap(async (req, res) => {
    const id = String(req.params.id);
    res.json(await payroll.revokeInvite((await companyRecords.companyOfPerson(id))!, id));
  })
);

/** An invitation as a list shows it, each field named: who was invited, by whom and where it stands. */
const invitationListed = (i: Invite) => ({
  accountId: i.accountId,
  kind: i.kind,
  name: i.name,
  email: i.email,
  role: i.role,
  createdAt: i.createdAt,
  createdBy: i.createdBy,
  createdByKey: i.createdByKey,
  keyEpoch: i.keyEpoch,
  expiresAt: i.expiresAt,
  revokedAt: i.revokedAt,
  acceptedAt: i.acceptedAt,
  lateSeatRequests: i.lateSeatRequests,
  subjectId: i.subjectId,
  redeemed: Boolean(i.acceptedAt)
});

app.get(
  '/api/accounts/:id/invites',
  authed,
  member,
  wrap(async (req, res) => {
    /* No token, nothing that accepts one, no sealed offer or handover leaves: a list says who was invited and where it stands. */
    res.json((await store.listInvites(String(req.params.id))).map(invitationListed));
  })
);

app.use(databaseFailuresAnswered);

/** The app, for tests to drive over HTTP; importing this module does not listen. */
export { app };

if (process.env.SERVE !== '0') {
  /*
   * Exits rather than listening: a process refusing everything looks broken to its users and started to whoever deployed it.
   * The cause is printed whole, without a stack.
   */
  if (!startup.started) refuseToStart(startup.refusal);
  const PORT = Number(process.env.PORT ?? 8787);
  /* Loopback only: this process can hold a funded wallet, and binding every interface would let anyone nearby spend with it. */
  app.listen(PORT, '127.0.0.1', () => {
    console.log(`api        http://localhost:${PORT}`);
    console.log(`ledger     ${ledger.describe()}`);
    console.log(`proofs     ${proofs.describe()}`);
    console.log(`data       ${DATABASE}`);
    console.log(`refusals   ${refusalLogPath()}`);
    /* Fetched when missing, each checked against the digest Midnight publishes; a failed fetch does not hold up the start. */
    startProvingParameters({
      places: vaultArtefactPlaces(process.cwd(), process.env),
      sources: parameterSources(process.env)
    });
  });
}
