/**
 * What a company's creation is checked against: the circuits this build compiled, and what was recorded when the
 * company was made.
 */
import { operationsFromContractState, verifierKeysMatch } from 'midnight-identity/profile/contract-keys';
import { bare } from 'vaults-core/core/crypto.js';
import type { AccountOpeningRecord } from 'vaults-core/core/types.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { readAccountDeploy, type SubmittedTransaction } from 'vaults-core/midnight/account-deploy.js';
import { CREATION_STEPS, FIRST_STEP_CIRCUITS, owedCreationStep } from 'vaults-core/midnight/deferral.js';
import { accountCircuitsIn } from 'vaults-core/midnight/vault-circuits.js';
import type { CommitteeKey } from 'vaults-core/midnight/vault-committee.js';
import { refusalForCreationInsert } from 'vaults-core/wiring/deploy-and-handover-submission.js';

/** What this service builds itself to read a creation against. */
export interface CreationExpected {
  /** The account's whole state at deploy, from what was recorded when the company was made, serialized. */
  stateOf(opening: AccountOpeningRecord): Promise<Uint8Array>;
  /** The first step's circuits' verifying keys, as this build compiled them. */
  firstKeys(): Promise<ReadonlyMap<string, Uint8Array>>;
  /** The verifying keys of the circuits named, as this build compiled them. */
  allKeys(circuits: readonly string[]): Promise<ReadonlyMap<string, Uint8Array>>;
  /** The bytes a signer signs, of a later step (by its index in the steps) this service builds itself for an account. */
  insertDataToSign(account: string, step: number): Promise<Uint8Array>;
  /** Whether a signature verifies under a key, by the ledger's own check. */
  verifier(): Promise<(key: CommitteeKey, data: Uint8Array, signature: { tag: string; value: string }) => boolean>;
}

export { bare as fold };

/* Here a creation is only recorded, not sent, so its refusals say nothing about sending. */
const NO_ENDING = '';

/** The reads of a creation's deploy and later steps, each answering why it is refused or null. */
export const creationChecks = (deps: {
  readonly expected: CreationExpected;
  readonly readers: { proven(bytes: Uint8Array): Promise<SubmittedTransaction> };
}) => {
  const deployCheck =
    (opening: AccountOpeningRecord) =>
    async (tx: SubmittedTransaction): Promise<string | null> => {
      const verdict = readAccountDeploy(tx, {
        foundingKey: opening.foundingKey,
        verifierKeys: await deps.expected.firstKeys(),
        circuits: FIRST_STEP_CIRCUITS,
        expectedState: await deps.expected.stateOf(opening)
      });
      return 'refusal' in verdict ? verdict.refusal : null;
    };
  const insertCheck =
    (opening: AccountOpeningRecord, account: string, step: number, after?: string) =>
    async (tx: SubmittedTransaction): Promise<string | null> =>
      refusalForCreationInsert(
        tx,
        {
          account,
          step,
          foundingKey: opening.foundingKey,
          expectedDataToSign: await deps.expected.insertDataToSign(account, step),
          verify: await deps.expected.verifier()
        },
        after
      );

  /**
   * Checks a deploy and every later step against what was recorded when the company was made. Gives the account they
   * make, or why they are refused; a refusal says nothing about sending, because nothing here was being sent.
   */
  const readAll = async (
    opening: AccountOpeningRecord,
    deploy: string,
    inserts: readonly string[]
  ): Promise<{ address: string } | { refusal: string }> => {
    try {
      const verdict = readAccountDeploy(
        await deps.readers.proven(new Uint8Array(Buffer.from(deploy, 'base64'))),
        {
          foundingKey: opening.foundingKey,
          verifierKeys: await deps.expected.firstKeys(),
          circuits: FIRST_STEP_CIRCUITS,
          expectedState: await deps.expected.stateOf(opening)
        },
        NO_ENDING
      );
      if ('refusal' in verdict) return { refusal: verdict.refusal };
      const address = bare(verdict.vault);
      if (inserts.length !== CREATION_STEPS.length - 1)
        return {
          refusal: 'this does not carry one signed update for each later step of the creation.'
        };
      for (const [i, insert] of inserts.entries()) {
        const refused = await insertCheck(
          opening,
          address,
          i + 1,
          NO_ENDING
        )(await deps.readers.proven(new Uint8Array(Buffer.from(insert, 'base64'))));
        if (refused !== null) return { refusal: refused };
      }
      return { address };
    } catch (e) {
      return {
        refusal: `what was sent could not be read as transactions: ${messageOf(e)}.`
      };
    }
  };

  /* The first later step of a creation whose circuits are not all on the account with this build's keys, by the
   * wallet's own rule. An account carrying a circuit or key this build did not compile owes the first later step. */
  const owedStepIn = async (state: unknown): Promise<number | null> => {
    const circuits = accountCircuitsIn(state);
    const keys = await deps.expected.allKeys(circuits);
    const expected = new Map(
      circuits.map((c) => {
        const key = keys.get(c);
        return [c, key === undefined ? [] : [key]] as const;
      })
    );
    const read = verifierKeysMatch(operationsFromContractState(state, "this company's account"), expected);
    const exact = new Set(read.mismatched.length + read.onChainOnly.length === 0 ? read.matched : []);
    return owedCreationStep((c) => exact.has(c));
  };

  return { deployCheck, insertCheck, readAll, owedStepIn };
};
