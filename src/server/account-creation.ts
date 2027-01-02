/**
 * Records a company's account: the deploy its founding signer's wallet built and the later steps that wallet signed,
 * all checked before they are kept. The wallet sends every transaction; this service sends nothing of a creation.
 */
import express from 'express';
import type { CompanyCreationState } from 'vaults-core/core/company-founding.js';
import { type Hex, HEX64 } from 'vaults-core/core/crypto.js';
import type { AccountDeploy, AccountOpeningRecord, SealedAccount } from 'vaults-core/core/types.js';
import type { SubmittedTransaction } from 'vaults-core/midnight/account-deploy.js';
import { CREATION_STEPS } from 'vaults-core/midnight/deferral.js';
import type { CommitteeKey } from 'vaults-core/midnight/vault-committee.js';
import { z } from 'zod';

import type { CompanyWritesAt } from '../db/company-at.js';
import { partVersionsOf, type PostgresStore, VersionMoved, versionOf } from '../db/postgres-store.js';
import { creationChecks, fold } from './account-creation-checks.js';
import { creationLife } from './account-creation-life.js';
import { companyScopeOf } from './request-scope.js';

const TX_LIMIT = 1_000_000;

const DEPLOY_AND_INSERTS = z
  .object({
    deploy: z.string().min(1).max(TX_LIMIT),
    inserts: z.array(z.string().min(1).max(TX_LIMIT)).length(CREATION_STEPS.length - 1)
  })
  .strict();

export interface AccountCreationDeps {
  readonly signedIn: express.RequestHandler;
  readonly member: express.RequestHandler;
  readonly store: Pick<PostgresStore, 'at'>;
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

/** What a request to record a creation is answered with. */
interface Recorded {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

const refusal = (status: number, error: string, more: Record<string, unknown> = {}): Recorded => ({
  status,
  body: { nothingWasSent: true, error: `${error} Nothing was recorded.`, ...more }
});

export function accountCreationRoutes(deps: AccountCreationDeps): express.Router {
  const r = express.Router();
  const now = deps.now ?? (() => new Date());
  const guard = [deps.signedIn, express.json({ limit: '4mb' }), deps.member];

  const accountOf = async (company: CompanyWritesAt): Promise<SealedAccount> => {
    const a = await company.read((rows) => rows.getAccount());
    if (!a) throw new Error('account not found');
    return a;
  };

  const life = creationLife(deps, now);
  const { readAll, owedStepIn } = creationChecks(deps);

  /*
   * Where a creation stands, from its record and the chain. It is finished only when every circuit has this build's key
   * and the founding seat's sealed pay key is on the account.
   */
  const standingOf = async (company: CompanyWritesAt, record: AccountDeploy | null): Promise<CompanyCreationState> => {
    if (record === null) return 'not-created';
    let state: unknown;
    try {
      state = await deps.contractState(record.address);
    } catch {
      return 'unknown';
    }
    if (state === null || state === undefined) {
      /*
       * A finished company keeps only the digests of its deploy. If the chain shows nothing for it now, the state is
       * unknown, never one that asks for the deploy to be sent.
       */
      if (record.deployDigest !== undefined) return 'unknown';
      return (await life.ranOut(record.deploy)) ? 'deploy-expired' : 'deploy-sent';
    }
    const owed = await owedStepIn(state);
    if (owed !== null) return (await life.ranOut(record.inserts[owed - 1] ?? '')) ? 'finish-expired' : 'finish-owed';
    let finished: boolean;
    try {
      const opening = await company.read((rows) => rows.getAccountOpening());
      finished = opening !== null && (await deps.expected.foundingSealed(state, opening.foundingLeaf));
    } catch {
      return 'unknown';
    }
    if (!finished) return 'pay-key-owed';
    /* A finished account's transactions are never sent again, so only their digests are kept. */
    if (record.deployDigest === undefined) {
      try {
        await company.write((ops) => ops.keepOnlyAccountDeployDigests(versionOf(record)));
      } catch (e) {
        /*
         * Another write landed since this read, and it stands. The next read of the finished deploy will remove the
         * transactions.
         */
        if (!(e instanceof VersionMoved)) throw e;
      }
    }
    return 'finished';
  };

  r.get('/api/accounts/:id/creation', ...guard, async (req, res) => {
    const company = deps.store.at(companyScopeOf(res));
    await accountOf(company);
    const record = await company.read((rows) => rows.getAccountDeploy());
    res.json({ state: await standingOf(company, record), account: record?.address ?? null });
  });

  /**
   * Records the deploy and makes its address the company's, in one write, on the account as it was read. Returns false
   * when the address belongs to another company, or the account as it is now when it changed since it was read.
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

  /**
   * Replaces the recorded deploy with the same account built again in fresh transactions. A copy whose deadline is no
   * later changes nothing, so handing in an old copy never hides a newer one that can still land.
   */
  const keptInItsPlace = async (
    company: CompanyWritesAt,
    recorded: AccountDeploy,
    sent: { readonly deploy: string; readonly inserts: string[] }
  ): Promise<Recorded> => {
    const answer = async (record: AccountDeploy | null): Promise<Recorded> => ({
      status: 200,
      body: { account: recorded.address, state: await standingOf(company, record) }
    });
    /* A finished company keeps only digests of its deploy, and nothing of it is sent again. */
    if (recorded.deployDigest !== undefined) return answer(recorded);
    const [ends, held] = await Promise.all([life.expiresAt(sent.deploy), life.expiresAt(recorded.deploy)]);
    if (ends === null || (held !== null && ends.getTime() <= held.getTime())) return answer(recorded);
    const again = { ...recorded, ...sent, recordedAt: now().toISOString() };
    try {
      if (await company.write((ops) => ops.replaceAccountDeploy(again, versionOf(recorded))))
        return await answer(again);
    } catch (e) {
      if (!(e instanceof VersionMoved)) throw e;
    }
    return refusal(409, 'the deploy recorded for this company changed while this one was checked. Try again.', {
      account: recorded.address
    });
  };

  const recordedOrRefused = async (
    company: CompanyWritesAt,
    sent: { readonly deploy: string; readonly inserts: string[] }
  ): Promise<Recorded> => {
    const account = await accountOf(company);
    const opening = await company.read((rows) => rows.getAccountOpening());
    if (opening === null) {
      return refusal(
        409,
        "this company was not created from its founding signer's browser, so there is nothing its account can be read against."
      );
    }
    const read = await readAll(opening, sent.deploy, sent.inserts);
    if ('refusal' in read) return refusal(422, read.refusal);
    const { address } = read;
    const recorded = await company.read((rows) => rows.getAccountDeploy());
    if (recorded !== null) {
      if (address !== fold(recorded.address)) {
        return refusal(
          409,
          "this company's account was already recorded from another deploy, and a company has one account.",
          { account: recorded.address }
        );
      }
      /*
       * Registered again on every record, because a request that ended between the two writes would have left the
       * address unregistered.
       */
      await deps.register(account.id, recorded.address);
      return keptInItsPlace(company, recorded, sent);
    }
    const kept = HEX64.test(address) && (await recordTheDeploy(company, account, opening, address as Hex, sent));
    if (kept === false) return refusal(409, 'an account at that address is already recorded for a company.');
    if (kept !== true) {
      return refusal(409, "this company's account changed while this deploy was checked. Try again.", {
        account: kept?.contractAddress ?? null
      });
    }
    await deps.register(account.id, address);
    return { status: 201, body: { account: address, state: 'deploy-sent' } };
  };

  /*
   * The wallet sends this before it asks any fee payer, because the fee of a creation is judged against what is
   * recorded here.
   */
  r.post('/api/accounts/:id/creation', ...guard, async (req, res) => {
    const body = DEPLOY_AND_INSERTS.safeParse(req.body);
    const answer = body.success
      ? await recordedOrRefused(deps.store.at(companyScopeOf(res)), body.data)
      : refusal(400, "this request does not carry the account's deploy and its signed later steps.");
    res.status(answer.status).json(answer.body);
  });

  return r;
}
