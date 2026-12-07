/**
 * A company's account, created by its founding signer's device and paid for here: this service builds nothing and holds no
 * key. The deploy and its signed second step are recorded before anything is sent and never written over.
 */
import express from 'express';
import { z } from 'zod';

import type { CompanyCreationState } from '../core/company-founding.js';
import type { Hex } from '../core/crypto.js';
import { saysNothingWasSent } from '../core/jobs.js';
import type { Ledger } from '../core/ledger.js';
import { accountDeployDigest } from '../core/stored-keys.js';
import type { AccountDeploy, AccountOpeningRecord, SealedAccount } from '../core/types.js';
import { messageOf } from '../core/what-was-thrown.js';
import type { CompanyWritesAt } from '../db/company-at.js';
import { partVersionsOf, type PostgresStore, VersionMoved, versionOf } from '../db/postgres-store.js';
import { DEPLOYED_CIRCUITS } from '../midnight/deferral.js';
import { A_STEP_MAY_BE_REPLACED_BELOW_MS, A_STEP_NEEDS_LEFT_MS } from '../midnight/intent-lifetime.js';
import { readContractAuthority } from '../midnight/ledger.js';
import { feeAnswerCodeOf } from '../midnight/sponsor.js';
import type { CommitteeKey } from '../midnight/vault-committee.js';
import { circuitsRefusal } from '../wiring/vault-submission.js';
import { creationChecks, fold } from './account-creation-checks.js';
import { type PayKeyDeps, payKeyRoutes } from './company-pay-key-routes.js';
import { companyScopeOf } from './request-scope.js';
import { type Answer, answerHeld, answerOnceReleased, type Claim, claimed } from './send-claims.js';

const HEX64 = /^[0-9a-f]{64}$/u;
const TX_LIMIT = 1_000_000;

const DEPLOY_AND_INSERT = z
  .object({ deploy: z.string().min(1).max(TX_LIMIT), insert: z.string().min(1).max(TX_LIMIT) })
  .strict();

/** How long past a recorded transaction's time to live it counts as unable to land: a margin for a clock behind the chain's. */
const EXPIRY_MARGIN_MS = 5 * 60_000;

export interface AccountCreationDeps {
  readonly signedIn: express.RequestHandler;
  readonly member: express.RequestHandler;
  readonly store: Pick<PostgresStore, 'at'>;
  readonly ledger: Pick<Ledger, 'sendVault' | 'wiring'>;
  /** The company's sealed records: the founding seat is read from the signature on the company's first state. */
  readonly records: PayKeyDeps['records'];
  /** A proposal's identity on the chain, from its payload and its salt, for no vault (the account's own `proposalIdOf`). */
  readonly proposalIdOf: (payload: Hex, salt: Hex) => Hex;
  /** The account's contract state as the indexer serves it, or null when there is none. */
  readonly contractState: (address: Hex) => Promise<unknown | null>;
  /** Where a company's account address is recorded, so the ledger finds it. */
  readonly register: (accountId: string, address: string) => Promise<void>;
  readonly readers: { proven(bytes: Uint8Array): Promise<unknown> };
  /** What this service builds itself to read a creation against. */
  readonly expected: {
    /** The account's whole state at deploy, from what was recorded when the company was made, serialized. */
    stateOf(opening: AccountOpeningRecord): Promise<Uint8Array>;
    /** The first step's circuits' verifying keys, as this build compiled them. */
    firstKeys(): Promise<ReadonlyMap<string, Uint8Array>>;
    /** Every circuit's verifying key the account runs once created, as this build compiled them. */
    allKeys(): Promise<ReadonlyMap<string, Uint8Array>>;
    /** The commitment to the pay-record key an account's state holds, or null when none is written. */
    payKeyCommitment(state: unknown): Promise<Hex | null>;
    /** The bytes a signer signs, of the second step this service builds itself for an account. */
    insertDataToSign(account: string): Promise<Uint8Array>;
    /** Whether a signature verifies under a key, by the ledger's own check. */
    verifier(): Promise<(key: CommitteeKey, data: Uint8Array, signature: { tag: string; value: string }) => boolean>;
  };
  readonly now?: () => Date;
}

export function accountCreationRoutes(deps: AccountCreationDeps): express.Router {
  const r = express.Router();
  const now = deps.now ?? (() => new Date());
  const guard = [deps.signedIn, express.json({ limit: '4mb' }), deps.member];

  const accountOf = async (company: CompanyWritesAt): Promise<SealedAccount> => {
    const a = await company.read((rows) => rows.getAccount());
    if (!a) throw new Error('account not found');
    return a;
  };

  /** When a recorded transaction can no longer land: its one intent's time to live. Null when it cannot be read. */
  const expiresAt = async (base64: string): Promise<Date | null> => {
    try {
      const tx = await deps.readers.proven(new Uint8Array(Buffer.from(base64, 'base64')));
      const intents: unknown[] =
        typeof tx === 'object' && tx !== null && 'intents' in tx && tx.intents instanceof Map
          ? [...tx.intents.values()]
          : [];
      const first = intents.length === 1 ? intents[0] : undefined;
      const ttl = typeof first === 'object' && first !== null && 'ttl' in first ? first.ttl : undefined;
      return ttl instanceof Date ? ttl : null;
    } catch {
      return null;
    }
  };
  /* A transaction that may still land is never counted as one that cannot, so nothing is carried again while the first could arrive. */
  const ranOut = async (base64: string): Promise<boolean> => {
    const ttl = await expiresAt(base64);
    return ttl !== null && now().getTime() > ttl.getTime() + EXPIRY_MARGIN_MS;
  };
  /*
   * Too little life left to be sent: the node refuses a lapsed transaction, and this service waits for its lane and the fee
   * payer first, so nothing under `A_STEP_NEEDS_LEFT_MS` is recorded or sent; the device builds it again.
   */
  const lifeLeftIsBelow = async (base64: string, ms: number): Promise<boolean> => {
    const ttl = await expiresAt(base64);
    return ttl !== null && now().getTime() + ms > ttl.getTime();
  };
  const cannotBeSent = (base64: string): Promise<boolean> => lifeLeftIsBelow(base64, A_STEP_NEEDS_LEFT_MS);
  /** Where a step built again may take the place of the one recorded: a little further out than where that one is refused. */
  const mayBeReplaced = (base64: string): Promise<boolean> => lifeLeftIsBelow(base64, A_STEP_MAY_BE_REPLACED_BELOW_MS);
  /* Told with a refusal for time, with this service's clock, so a device whose own clock is slow can build again by this one. */
  const forTime = (extra: Record<string, unknown>) => ({
    nothingWasSent: true,
    runsOutSoon: true,
    now: now().toISOString(),
    ...extra
  });
  /** Whether the step recorded for where the company stands may be replaced: it ran out, or has too little life left. */
  const replaceableAt = async (record: AccountDeploy, state: CompanyCreationState): Promise<boolean> =>
    state === 'deploy-expired' || state === 'finish-expired'
      ? true
      : state === 'deploy-sent'
        ? mayBeReplaced(record.deploy)
        : state === 'finish-owed'
          ? mayBeReplaced(record.insert)
          : false;
  const RUN_OUT_SOON =
    'has run out already, or is about to, so it was not recorded or sent. Build it again: the same signature, in a fresh transaction. Nothing was sent.';
  /** Refuses a deploy or a second step with too little life left to be sent; false once refused. */
  const bothCanBeSent = async (answer: Answer, deploy: string, insert: string): Promise<boolean> => {
    if (await cannotBeSent(deploy)) {
      await answer(422, forTime({ error: `this deploy ${RUN_OUT_SOON}` }));
      return false;
    }
    if (await cannotBeSent(insert)) {
      await answer(422, forTime({ error: `this second step ${RUN_OUT_SOON}` }));
      return false;
    }
    return true;
  };
  /** A request's deploy and signed second step, or null once refused for carrying anything else. */
  const deployAndInsertOf = async (req: express.Request, answer: Answer) => {
    const body = DEPLOY_AND_INSERT.safeParse(req.body);
    if (!body.success) {
      await answer(400, {
        nothingWasSent: true,
        error: "this request does not carry the account's deploy and its signed second step. Nothing was sent."
      });
      return null;
    }
    return body;
  };

  /* Where a creation stands, from its record and the chain: finished only when every circuit has this build's key and the pay-record key is committed. */
  const standingOf = async (company: CompanyWritesAt, record: AccountDeploy | null): Promise<CompanyCreationState> => {
    if (record === null) return 'not-created';
    let state: unknown;
    try {
      state = await deps.contractState(record.address);
    } catch {
      return 'unknown';
    }
    if (state === null || state === undefined) {
      /* A company that reached finished keeps only digests: a chain that shows nothing for it now is not one to send to. */
      if (record.deployDigest !== undefined) return 'unknown';
      return (await ranOut(record.deploy)) ? 'deploy-expired' : 'deploy-sent';
    }
    if (
      circuitsRefusal(
        state,
        await deps.expected.allKeys(),
        "this company's account",
        DEPLOYED_CIRCUITS,
        "the account's"
      ) !== null
    ) {
      return (await ranOut(record.insert)) ? 'finish-expired' : 'finish-owed';
    }
    let finished: boolean;
    try {
      finished = (await deps.expected.payKeyCommitment(state)) !== null;
    } catch {
      return 'unknown';
    }
    if (!finished) return 'pay-key-owed';
    /* Nothing is sent from a finished account's bytes again: only their digests are kept. */
    if (record.deployDigest === undefined) {
      try {
        await company.write((ops) => ops.keepOnlyAccountDeployDigests(versionOf(record)));
      } catch (e) {
        /* A write since this read stands; the next read of the finished deploy trims what it holds. */
        if (!(e instanceof VersionMoved)) throw e;
      }
    }
    return 'finished';
  };

  /** Whether a device's deploy and second step are the ones recorded, by their bytes or, once finished, their digests. */
  /** Replaces the recorded deploy on the version read, or answers why it was not; true when replaced. */
  const replacedOn = async (
    company: CompanyWritesAt,
    answer: Answer,
    d: AccountDeploy,
    builtOn: number,
    what: string
  ): Promise<boolean> => {
    let done: boolean;
    try {
      done = await company.write((ops) => ops.replaceAccountDeploy(d, builtOn));
    } catch (e) {
      if (!(e instanceof VersionMoved)) throw e;
      const kept = await company.read((rows) => rows.getAccountDeploy());
      await answer(409, {
        nothingWasSent: true,
        state: await standingOf(company, kept),
        account: kept?.address ?? null,
        error: `the deploy recorded for this company changed while this request was checked, so ${what} was not replaced. Nothing was sent; look again.`
      });
      return false;
    }
    if (!done) {
      await answer(409, {
        nothingWasSent: true,
        error: `${what} recorded for this company could not be replaced. Nothing was sent.`
      });
    }
    return done;
  };

  const sameAsRecorded = (record: AccountDeploy, deploy: string, insert: string): boolean =>
    record.deployDigest !== undefined && record.insertDigest !== undefined
      ? record.deployDigest === accountDeployDigest(deploy) && record.insertDigest === accountDeployDigest(insert)
      : record.deploy === deploy && record.insert === insert;

  /** `after`, when given, is said after the error of a send that failed, for what was done before it. */
  const send = async (
    answer: Answer,
    accountId: string,
    what: string,
    bytes: Uint8Array,
    check: (tx: unknown) => string | null | Promise<string | null>,
    after?: string,
    started?: () => Promise<void>
  ) => {
    if (typeof deps.ledger.sendVault !== 'function') {
      await answer(503, {
        nothingWasSent: true,
        error: 'this deployment does not send transactions, so nothing was sent.'
      });
      return null;
    }
    try {
      return await deps.ledger.sendVault(accountId, what, 'proven-moving-nothing', bytes, check, deps.readers.proven, {
        started
      });
    } catch (e: unknown) {
      const nothing = saysNothingWasSent(e);
      /* A code rides only on a nothing-sent answer: a 502 may have landed, and no page may say otherwise. */
      const code = nothing ? feeAnswerCodeOf(e) : null;
      await answer(nothing ? 422 : 502, {
        nothingWasSent: nothing,
        error: `${messageOf(e)}${after === undefined ? '' : ` ${after}`}`,
        ...(code ? { code } : {})
      });
      return null;
    }
  };

  const { deployCheck, insertCheck, readBoth } = creationChecks(deps);

  /*
   * One send at a time for a company's creation, or two requests reading the same standing would both send and pay twice.
   * A second request is told where the company stands and sends nothing; the claim is released before any answer is written.
   */
  const oneSendAtATime =
    (
      step: (req: express.Request, company: CompanyWritesAt, answer: Answer, renewed: Claim['renewed']) => Promise<void>
    ): express.RequestHandler =>
    async (req, res) => {
      const company = deps.store.at(companyScopeOf(res));
      const claim = await claimed(company, 'creation');
      if (claim === null) {
        const record = await company.read((rows) => rows.getAccountDeploy());
        let state: CompanyCreationState = 'unknown';
        try {
          state = await standingOf(company, record);
        } catch {
          /* The chain could not be asked: unknown says so. */
        }
        answerHeld(
          res,
          'another request is sending a step for this company right now. Nothing was sent; look again in a moment.',
          { state, account: record?.address ?? null }
        );
        return;
      }
      try {
        await step(req, company, answerOnceReleased(res, claim), claim.renewed);
      } finally {
        await claim.release();
      }
    };

  r.get('/api/accounts/:id/creation', ...guard, async (req, res) => {
    const company = deps.store.at(companyScopeOf(res));
    await accountOf(company);
    const record = await company.read((rows) => rows.getAccountDeploy());
    const state = await standingOf(company, record);
    /* `replaceable` is the service's own reading of the recorded step's time to live; `now` is its clock, for a device whose own is wrong. */
    res.json({
      state,
      account: record?.address ?? null,
      now: now().toISOString(),
      replaceable: record === null ? false : await replaceableAt(record, state)
    });
  });

  /**
   * Records the deploy and makes the address the company's, in one write on the account as it was read; false when the
   * address is another company's, or the account as it stands now when it changed since it was read.
   */
  const recordTheDeploy = (
    company: CompanyWritesAt,
    account: SealedAccount,
    opening: AccountOpeningRecord,
    address: Hex,
    sent: { readonly deploy: string; readonly insert: string }
  ): Promise<boolean | SealedAccount | null> =>
    company.write(async (ops) => {
      const held = await ops.getAccount();
      if (held === null || partVersionsOf(held).deploy !== partVersionsOf(account).deploy) return held;
      const deploy = { ...sent, accountId: account.id, address, foundingKey: opening.foundingKey };
      if (!(await ops.recordAccountDeploy({ ...deploy, recordedAt: now().toISOString() }))) return false;
      await ops.writeDeploy({ contractAddress: address, addressSource: 'chain' }, partVersionsOf(account).deploy);
      return true;
    });

  const sendTheRecordedDeployAgain = async (
    company: CompanyWritesAt,
    answer: Answer,
    account: SealedAccount,
    opening: AccountOpeningRecord,
    recorded: AccountDeploy,
    body: { data: { deploy: string; insert: string } },
    renewed: Claim['renewed']
  ): Promise<void> => {
    if (!sameAsRecorded(recorded, body.data.deploy, body.data.insert)) {
      await answer(409, {
        nothingWasSent: true,
        error:
          "this company's account was already created from another deploy, and a company has one account. Nothing was sent.",
        account: recorded.address
      });
      return;
    }
    if ((await standingOf(company, recorded)) !== 'deploy-sent') {
      await answer(200, { account: recorded.address, state: await standingOf(company, recorded) });
      return;
    }
    if (await cannotBeSent(recorded.deploy)) {
      await answer(
        409,
        forTime({
          state: 'deploy-expired',
          account: recorded.address,
          error: `the deploy recorded for this company ${RUN_OUT_SOON}`
        })
      );
      return;
    }
    const again = await send(
      answer,
      account.id,
      "creating the company's account, again",
      new Uint8Array(Buffer.from(recorded.deploy, 'base64')),
      deployCheck(opening),
      undefined,
      renewed
    );
    if (again === null) return;
    await answer(200, { account: recorded.address, state: 'deploy-sent', txRef: again.ref });
    return;
  };

  r.post(
    '/api/accounts/:id/creation',
    ...guard,
    oneSendAtATime(async (req, company, answer, renewed) => {
      const body = await deployAndInsertOf(req, answer);
      if (body === null) return;
      const account = await accountOf(company);
      const opening = await company.read((rows) => rows.getAccountOpening());
      if (opening === null) {
        await answer(409, {
          nothingWasSent: true,
          error:
            "this company was not created from its founding signer's browser, so there is nothing its account can be read against. Nothing was sent."
        });
        return;
      }
      const recorded = await company.read((rows) => rows.getAccountDeploy());
      /* A retry sends what was recorded the first time, whatever it carries now. */
      if (recorded !== null) {
        await sendTheRecordedDeployAgain(company, answer, account, opening, recorded, body, renewed);
        return;
      }
      /* Both read before either is recorded or sent: nothing is paid for until both are exactly what they must be. */
      const read = await readBoth(opening, body.data.deploy, body.data.insert);
      if ('refusal' in read) {
        await answer(422, { nothingWasSent: true, error: read.refusal });
        return;
      }
      if (!(await bothCanBeSent(answer, body.data.deploy, body.data.insert))) return;
      const address = read.address;
      const kept = HEX64.test(address) && (await recordTheDeploy(company, account, opening, address as Hex, body.data));
      if (kept !== true) {
        await answer(409, {
          nothingWasSent: true,
          error:
            kept === false
              ? 'an account at that address is already recorded for a company. Nothing was sent.'
              : "this company's account changed while this deploy was checked, so it was not recorded. Nothing was sent.",
          ...(kept === false ? {} : { account: kept?.contractAddress ?? null })
        });
        return;
      }
      await deps.register(account.id, address);
      const sent = await send(
        answer,
        account.id,
        "creating the company's account",
        new Uint8Array(Buffer.from(body.data.deploy, 'base64')),
        deployCheck(opening),
        undefined,
        renewed
      );
      if (sent === null) return;
      await answer(201, { account: address, state: 'deploy-sent', txRef: sent.ref });
    })
  );

  /*
   * A deploy that ran out before it landed, carried again in its place: only once the recorded one can no longer land and the
   * chain shows nothing at its address, and only the same deploy with the founding signer's signed second step.
   */
  r.post(
    '/api/accounts/:id/creation/again',
    ...guard,
    oneSendAtATime(async (req, company, answer, renewed) => {
      const body = await deployAndInsertOf(req, answer);
      if (body === null) return;
      const account = await accountOf(company);
      const opening = await company.read((rows) => rows.getAccountOpening());
      const recorded = await company.read((rows) => rows.getAccountDeploy());
      if (opening === null || recorded === null) {
        await answer(409, {
          nothingWasSent: true,
          error: "this company's account has not been sent, so there is nothing to send again. Nothing was sent."
        });
        return;
      }
      const standing = await standingOf(company, recorded);
      /* Replaced once it has run out, and once it has too little life left to be sent: nobody sends it from here. */
      if (standing !== 'deploy-expired' && !(standing === 'deploy-sent' && (await mayBeReplaced(recorded.deploy)))) {
        await answer(409, {
          nothingWasSent: true,
          state: standing,
          error:
            'the deploy recorded for this company can still land, or already has, so it is not replaced. Nothing was sent.'
        });
        return;
      }
      const read = await readBoth(opening, body.data.deploy, body.data.insert);
      if ('refusal' in read) {
        await answer(422, { nothingWasSent: true, error: read.refusal });
        return;
      }
      if (read.address !== fold(recorded.address)) {
        await answer(422, {
          nothingWasSent: true,
          error:
            "this deploy creates another account than the one recorded for this company, and its founding signer's wallet signed for that one. Nothing was sent."
        });
        return;
      }
      if (!(await bothCanBeSent(answer, body.data.deploy, body.data.insert))) return;
      const again = {
        ...recorded,
        deploy: body.data.deploy,
        insert: body.data.insert,
        recordedAt: now().toISOString()
      };
      if (!(await replacedOn(company, answer, again, versionOf(recorded), 'the deploy'))) return;
      const sent = await send(
        answer,
        account.id,
        "creating the company's account, carried again",
        new Uint8Array(Buffer.from(body.data.deploy, 'base64')),
        deployCheck(opening),
        undefined,
        renewed
      );
      if (sent === null) return;
      await answer(200, { account: recorded.address, state: 'deploy-sent', txRef: sent.ref });
    })
  );

  /** Sends the company's recorded second step once the chain shows its account unchanged since it was made. */
  const sendTheSecondStep = async (
    answer: Answer,
    account: SealedAccount,
    opening: AccountOpeningRecord,
    recorded: AccountDeploy,
    renewed: Claim['renewed']
  ): Promise<void> => {
    const read = await readContractAuthority((a) => deps.contractState(a as Hex), recorded.address);
    if (read.state !== 'read') {
      await answer(503, {
        nothingWasSent: true,
        error: `the chain could not be asked who holds the company's account (${read.why}). Nothing was sent; try again.`
      });
      return;
    }
    if (read.authority.counter !== 0n) {
      await answer(409, {
        nothingWasSent: true,
        error:
          "the company's account was changed before its second step landed, so the step recorded for it can never land and " +
          'the account cannot be finished. Create the company again. Nothing was sent.'
      });
      return;
    }
    const sent = await send(
      answer,
      account.id,
      "finishing the company's account",
      new Uint8Array(Buffer.from(recorded.insert, 'base64')),
      insertCheck(opening, recorded.address),
      undefined,
      renewed
    );
    if (sent === null) return;
    await answer(200, { account: recorded.address, state: 'finish-sent', txRef: sent.ref });
  };

  /** Reads and records a second step carried again in the place of the recorded one; undefined once refused. */
  const secondStepCarriedAgain = async (
    company: CompanyWritesAt,
    answer: Answer,
    opening: AccountOpeningRecord,
    recorded: AccountDeploy,
    body: { data: { insert: string } },
    standing: CompanyCreationState,
    owedButShort: boolean
  ): Promise<AccountDeploy | undefined> => {
    if (standing !== 'finish-expired' && !owedButShort) {
      await answer(409, {
        nothingWasSent: true,
        state: standing,
        error: 'the second step recorded for this company can still land, so it is not replaced. Nothing was sent.'
      });
      return;
    }
    let refused: string | null;
    try {
      refused = await insertCheck(
        opening,
        recorded.address
      )(await deps.readers.proven(new Uint8Array(Buffer.from(body.data.insert, 'base64'))));
    } catch (e) {
      refused = `what was sent could not be read as a transaction: ${messageOf(e)}. Nothing was sent.`;
    }
    const forItsTime = refused === null && (await cannotBeSent(body.data.insert));
    if (forItsTime) refused = `this second step ${RUN_OUT_SOON}`;
    if (refused !== null) {
      await answer(422, forItsTime ? forTime({ error: refused }) : { nothingWasSent: true, error: refused });
      return;
    }
    const replaced = { ...recorded, insert: body.data.insert, recordedAt: now().toISOString() };
    return (await replacedOn(company, answer, replaced, versionOf(recorded), 'the second step')) ? replaced : undefined;
  };

  r.post(
    '/api/accounts/:id/creation/finish',
    ...guard,
    oneSendAtATime(async (req, company, answer, renewed) => {
      const body = z
        .object({ insert: z.string().min(1).max(TX_LIMIT).optional() })
        .strict()
        .safeParse(req.body ?? {});
      if (!body.success) {
        await answer(400, {
          nothingWasSent: true,
          error: "this request carries something other than the account's second step. Nothing was sent."
        });
        return;
      }
      const account = await accountOf(company);
      const opening = await company.read((rows) => rows.getAccountOpening());
      let recorded = await company.read((rows) => rows.getAccountDeploy());
      if (opening === null || recorded === null) {
        await answer(409, {
          nothingWasSent: true,
          error:
            "this company's account has not been created from its founding signer's browser, so there is nothing to finish. Nothing was sent."
        });
        return;
      }
      let standing = await standingOf(company, recorded);
      if (standing === 'finished' || standing === 'pay-key-owed') {
        await answer(200, { account: recorded.address, state: standing });
        return;
      }
      /* A second step with too little life left is one that ran out, for sending: it is carried again, never sent. */
      const owedButShort = standing === 'finish-owed' && (await mayBeReplaced(recorded.insert));
      if (standing === 'finish-owed' && (await cannotBeSent(recorded.insert))) standing = 'finish-expired';
      if (standing === 'finish-expired' && body.data.insert === undefined) {
        await answer(
          409,
          forTime({
            state: standing,
            error:
              'the second step recorded for this company ran out before it was sent. Carry it again: the same signature, in a fresh transaction. Nothing was sent.'
          })
        );
        return;
      }
      if (standing !== 'finish-owed' && standing !== 'finish-expired') {
        await answer(409, {
          nothingWasSent: true,
          state: standing,
          error:
            standing === 'deploy-sent' || standing === 'deploy-expired'
              ? "the chain does not show the company's account yet, so its second step cannot be sent. Nothing was sent; try again when it does."
              : "the chain could not be asked about the company's account. Nothing was sent; try again."
        });
        return;
      }
      if (body.data.insert !== undefined && body.data.insert !== recorded.insert) {
        /* The same signed step, carried again: read as the first was, and recorded in its place before it is sent. */
        const replaced = await secondStepCarriedAgain(
          company,
          answer,
          opening,
          recorded,
          { data: { insert: body.data.insert } },
          standing,
          owedButShort
        );
        if (replaced === undefined) return;
        recorded = replaced;
      }
      await sendTheSecondStep(answer, account, opening, recorded, renewed);
    })
  );

  payKeyRoutes(r, deps, { guard, accountOf, standingOf, send });

  return r;
}
