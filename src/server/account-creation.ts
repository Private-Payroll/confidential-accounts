/**
 * A company's account, created by its founding signer's device and paid for here: this service builds nothing and holds no
 * key. The deploy and its signed later steps are recorded before anything is sent and never written over.
 */
import express from 'express';
import type { CompanyCreationState } from 'vaults-core/core/company-founding.js';
import { type Hex, HEX64 } from 'vaults-core/core/crypto.js';
import { saysNothingWasSent } from 'vaults-core/core/jobs.js';
import type { Ledger } from 'vaults-core/core/ledger.js';
import { accountDeployDigest } from 'vaults-core/core/stored-keys.js';
import type { AccountDeploy, AccountOpeningRecord, SealedAccount } from 'vaults-core/core/types.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import type { SubmittedTransaction } from 'vaults-core/midnight/account-deploy.js';
import { CREATION_STEPS } from 'vaults-core/midnight/deferral.js';
import { readContractAuthority } from 'vaults-core/midnight/ledger.js';
import { feeAnswerCodeOf } from 'vaults-core/midnight/sponsor.js';
import type { CommitteeKey } from 'vaults-core/midnight/vault-committee.js';
import { z } from 'zod';

import type { CompanyWritesAt } from '../db/company-at.js';
import { partVersionsOf, type PostgresStore, VersionMoved, versionOf } from '../db/postgres-store.js';
import { creationChecks, fold } from './account-creation-checks.js';
import { creationLife } from './account-creation-life.js';
import { foundingSealRoute } from './founding-seal-route.js';
import { companyScopeOf } from './request-scope.js';
import { type Answer, answerHeld, answerOnceReleased, type Claim, claimed } from './send-claims.js';

const TX_LIMIT = 1_000_000;

const DEPLOY_AND_INSERTS = z
  .object({
    deploy: z.string().min(1).max(TX_LIMIT),
    inserts: z.array(z.string().min(1).max(TX_LIMIT)).length(CREATION_STEPS.length - 1)
  })
  .strict();

/** How long past a recorded transaction's time to live it counts as unable to land: a margin for a clock behind the chain's. */

export interface AccountCreationDeps {
  readonly signedIn: express.RequestHandler;
  readonly member: express.RequestHandler;
  readonly store: Pick<PostgresStore, 'at'>;
  readonly ledger: Pick<Ledger, 'sendVault' | 'wiring'>;
  /** The account's contract state as the indexer serves it, or null when there is none. */
  readonly contractState: (address: Hex) => Promise<unknown | null>;
  /** Where a company's account address is recorded, so the ledger finds it. */
  readonly register: (accountId: string, address: string) => Promise<void>;
  readonly readers: { proven(bytes: Uint8Array): Promise<SubmittedTransaction> };
  /** What this service builds itself to read a creation against. */
  readonly expected: {
    /** The account's whole state at deploy, from what was recorded when the company was made, serialized. */
    stateOf(opening: AccountOpeningRecord): Promise<Uint8Array>;
    /** The first step's circuits' verifying keys, as this build compiled them. */
    firstKeys(): Promise<ReadonlyMap<string, Uint8Array>>;
    /** The verifying keys of the circuits named, as this build compiled them. */
    allKeys(circuits: readonly string[]): Promise<ReadonlyMap<string, Uint8Array>>;
    /** Whether an account's state holds the founding seat's sealing key and a pay key sealed to it. */
    foundingSealed(state: unknown, foundingLeaf: string): Promise<boolean>;
    /** The bytes a signer signs, of a later step (by its index in the steps) this service builds itself for an account. */
    insertDataToSign(account: string, step: number): Promise<Uint8Array>;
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

  const { ranOut, cannotBeSent, mayBeReplaced, forTime } = creationLife(deps, now);
  const { deployCheck, insertCheck, readAll, owedStepIn } = creationChecks(deps);

  /* The recorded later step the chain shows owed now, or the first when the chain cannot say. */
  const owedInsertOf = async (record: AccountDeploy): Promise<string> => {
    let owed: number | null = 1;
    try {
      owed = await owedStepIn(await deps.contractState(record.address));
    } catch {
      /* An unread chain sends nothing here: the first step's life only decides whether it may be replaced. */
    }
    return record.inserts[(owed ?? 1) - 1] ?? '';
  };

  /** Whether the step recorded for where the company stands may be replaced: it ran out, or has too little life left. */
  const replaceableAt = async (record: AccountDeploy, state: CompanyCreationState): Promise<boolean> =>
    state === 'deploy-expired' || state === 'finish-expired'
      ? true
      : state === 'deploy-sent'
        ? mayBeReplaced(record.deploy)
        : state === 'finish-owed'
          ? mayBeReplaced(await owedInsertOf(record))
          : false;
  const RUN_OUT_SOON =
    'has run out already, or is about to, so it was not recorded or sent. Build it again: the same signature, in a fresh transaction. Nothing was sent.';
  /** Refuses a deploy or a later step with too little life left to be sent; false once refused. */
  const allCanBeSent = async (answer: Answer, deploy: string, inserts: readonly string[]): Promise<boolean> => {
    if (await cannotBeSent(deploy)) {
      await answer(422, forTime({ error: `this deploy ${RUN_OUT_SOON}` }));
      return false;
    }
    for (const [i, insert] of inserts.entries()) {
      if (await cannotBeSent(insert)) {
        await answer(422, forTime({ error: `step ${i + 2} ${RUN_OUT_SOON}` }));
        return false;
      }
    }
    return true;
  };
  /** A request's deploy and signed later steps, or null once refused for carrying anything else. */
  const deployAndInsertsOf = async (req: express.Request, answer: Answer) => {
    const body = DEPLOY_AND_INSERTS.safeParse(req.body);
    if (!body.success) {
      await answer(400, {
        nothingWasSent: true,
        error: "this request does not carry the account's deploy and its signed later steps. Nothing was sent."
      });
      return null;
    }
    return body;
  };

  /* Where a creation stands, from its record and the chain: finished only when every circuit has this build's key and the founding seat's seal is on it. */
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
    const owed = await owedStepIn(state);
    if (owed !== null) return (await ranOut(record.inserts[owed - 1] ?? '')) ? 'finish-expired' : 'finish-owed';
    let finished: boolean;
    try {
      const opening = await company.read((rows) => rows.getAccountOpening());
      finished = opening !== null && (await deps.expected.foundingSealed(state, opening.foundingLeaf));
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

  /** Whether a device's deploy and later steps are the ones recorded, by their bytes or, once finished, their digests. */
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

  const sameAsRecorded = (record: AccountDeploy, deploy: string, inserts: readonly string[]): boolean =>
    record.deployDigest !== undefined && record.insertDigests !== undefined
      ? record.deployDigest === accountDeployDigest(deploy) &&
        record.insertDigests.join() === inserts.map((i) => accountDeployDigest(i)).join()
      : record.deploy === deploy && record.inserts.join() === inserts.join();

  /** `after`, when given, is said after the error of a send that failed, for what was done before it. */
  const send = async (
    answer: Answer,
    accountId: string,
    what: string,
    bytes: Uint8Array,
    check: (tx: SubmittedTransaction) => string | null | Promise<string | null>,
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
    sent: { readonly deploy: string; readonly inserts: string[] }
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
    body: { data: { deploy: string; inserts: string[] } },
    renewed: Claim['renewed']
  ): Promise<void> => {
    if (!sameAsRecorded(recorded, body.data.deploy, body.data.inserts)) {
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
      const body = await deployAndInsertsOf(req, answer);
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
      const read = await readAll(opening, body.data.deploy, body.data.inserts);
      if ('refusal' in read) {
        await answer(422, { nothingWasSent: true, error: read.refusal });
        return;
      }
      if (!(await allCanBeSent(answer, body.data.deploy, body.data.inserts))) return;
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
   * chain shows nothing at its address, and only the same deploy with the founding signer's signed later steps.
   */
  r.post(
    '/api/accounts/:id/creation/again',
    ...guard,
    oneSendAtATime(async (req, company, answer, renewed) => {
      const body = await deployAndInsertsOf(req, answer);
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
      const read = await readAll(opening, body.data.deploy, body.data.inserts);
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
      if (!(await allCanBeSent(answer, body.data.deploy, body.data.inserts))) return;
      const again = {
        ...recorded,
        deploy: body.data.deploy,
        inserts: body.data.inserts,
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

  /** Sends the company's recorded later step `owed` once the chain shows its account unchanged since it was made. */
  const sendTheOwedStep = async (
    answer: Answer,
    account: SealedAccount,
    opening: AccountOpeningRecord,
    recorded: AccountDeploy,
    owed: number,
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
    if (read.authority.counter !== BigInt(owed - 1)) {
      await answer(409, {
        nothingWasSent: true,
        error:
          "the company's account was changed before its creation was finished, so the step recorded for it can never land " +
          'and the account cannot be finished. Create the company again. Nothing was sent.'
      });
      return;
    }
    const sent = await send(
      answer,
      account.id,
      "finishing the company's account",
      new Uint8Array(Buffer.from(recorded.inserts[owed - 1] ?? '', 'base64')),
      insertCheck(opening, recorded.address, owed),
      undefined,
      renewed
    );
    if (sent === null) return;
    await answer(200, { account: recorded.address, state: 'finish-sent', txRef: sent.ref });
  };

  /** Reads and records the owed later step carried again in the place of the recorded one; undefined once refused. */
  const owedStepCarriedAgain = async (
    company: CompanyWritesAt,
    answer: Answer,
    opening: AccountOpeningRecord,
    recorded: AccountDeploy,
    body: { data: { insert: string; owed: number } },
    standing: CompanyCreationState,
    owedButShort: boolean
  ): Promise<AccountDeploy | undefined> => {
    if (standing !== 'finish-expired' && !owedButShort) {
      await answer(409, {
        nothingWasSent: true,
        state: standing,
        error: 'the step recorded for this company can still land, so it is not replaced. Nothing was sent.'
      });
      return;
    }
    let refused: string | null;
    try {
      refused = await insertCheck(
        opening,
        recorded.address,
        body.data.owed
      )(await deps.readers.proven(new Uint8Array(Buffer.from(body.data.insert, 'base64'))));
    } catch (e) {
      refused = `what was sent could not be read as a transaction: ${messageOf(e)}. Nothing was sent.`;
    }
    const forItsTime = refused === null && (await cannotBeSent(body.data.insert));
    if (forItsTime) refused = `step ${body.data.owed + 1} ${RUN_OUT_SOON}`;
    if (refused !== null) {
      await answer(422, forItsTime ? forTime({ error: refused }) : { nothingWasSent: true, error: refused });
      return;
    }
    const inserts = recorded.inserts.map((i, at) => (at === body.data.owed - 1 ? body.data.insert : i));
    const replaced = { ...recorded, inserts, recordedAt: now().toISOString() };
    return (await replacedOn(company, answer, replaced, versionOf(recorded), 'the step')) ? replaced : undefined;
  };

  /** Sends the later step the chain shows owed, carried again first when the device hands in a fresh copy of it; a
   * step recorded for later is refused until the one before it lands, and one already landed sends nothing. */
  const finishTheOwedStep = async (
    company: CompanyWritesAt,
    answer: Answer,
    held: { account: SealedAccount; opening: AccountOpeningRecord; recorded: AccountDeploy },
    asked: { owed: number; standing: CompanyCreationState; insert?: string },
    renewed: Claim['renewed']
  ): Promise<void> => {
    let { recorded } = held;
    let { standing } = asked;
    const owedInsert = recorded.inserts[asked.owed - 1] ?? '';
    const at = asked.insert === undefined ? -1 : recorded.inserts.indexOf(asked.insert);
    if (at !== -1 && at !== asked.owed - 1) {
      await answer(at < asked.owed - 1 ? 200 : 409, {
        nothingWasSent: true,
        account: recorded.address,
        state: standing,
        ...(at < asked.owed - 1
          ? {}
          : {
              error:
                'the step before this one has not landed yet, so this one is not sent. Nothing was sent; try again when it has.'
            })
      });
      return;
    }
    /* A step with too little life left is one that ran out, for sending: it is carried again, never sent. */
    const owedButShort = standing === 'finish-owed' && (await mayBeReplaced(owedInsert));
    if (standing === 'finish-owed' && (await cannotBeSent(owedInsert))) standing = 'finish-expired';
    if (standing === 'finish-expired' && asked.insert === undefined) {
      await answer(
        409,
        forTime({
          state: standing,
          error:
            'the step recorded for this company ran out before it was sent. Carry it again: the same signature, in a fresh transaction. Nothing was sent.'
        })
      );
      return;
    }
    if (asked.insert !== undefined && asked.insert !== owedInsert) {
      /* The same signed step, carried again: read as the first was, and recorded in its place before it is sent. */
      const replaced = await owedStepCarriedAgain(
        company,
        answer,
        held.opening,
        recorded,
        { data: { insert: asked.insert, owed: asked.owed } },
        standing,
        owedButShort
      );
      if (replaced === undefined) return;
      recorded = replaced;
    }
    await sendTheOwedStep(answer, held.account, held.opening, recorded, asked.owed, renewed);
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
          error: "this request carries something other than one of the account's later steps. Nothing was sent."
        });
        return;
      }
      const account = await accountOf(company);
      const opening = await company.read((rows) => rows.getAccountOpening());
      const recorded = await company.read((rows) => rows.getAccountDeploy());
      if (opening === null || recorded === null) {
        await answer(409, {
          nothingWasSent: true,
          error:
            "this company's account has not been created from its founding signer's browser, so there is nothing to finish. Nothing was sent."
        });
        return;
      }
      const standing = await standingOf(company, recorded);
      if (standing === 'finished' || standing === 'pay-key-owed') {
        await answer(200, { account: recorded.address, state: standing });
        return;
      }
      if (standing !== 'finish-owed' && standing !== 'finish-expired') {
        await answer(409, {
          nothingWasSent: true,
          state: standing,
          error:
            standing === 'deploy-sent' || standing === 'deploy-expired'
              ? "the chain does not show the company's account yet, so its later steps cannot be sent. Nothing was sent; try again when it does."
              : "the chain could not be asked about the company's account. Nothing was sent; try again."
        });
        return;
      }
      const owed = (await owedStepIn(await deps.contractState(recorded.address))) ?? 1;
      const asked = { owed, standing, ...(body.data.insert === undefined ? {} : { insert: body.data.insert }) };
      await finishTheOwedStep(company, answer, { account, opening, recorded }, asked, renewed);
    })
  );

  foundingSealRoute(r, deps.store, { guard, accountOf, standingOf, send });

  return r;
}
