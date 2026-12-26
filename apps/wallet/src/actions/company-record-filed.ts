/**
 * One sealed company record filed by this seat with its entry through the step's view, in the act's own words when it is
 * not: another signer filed that version meanwhile (`filed-meanwhile`), or it was refused (`not-filed`).
 */
import type { Hex } from 'vaults-core/core/crypto.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import type { SealedCompanyRecord } from 'vaults-core/midnight/sealed-record-wire.js';
import { VaultPoolVersionAlreadyFiled } from 'vaults-core/midnight/vault-pool.js';
import { HttpCompanyRecordStore } from 'vaults-web-shared/http-company-record-store.js';
import { readsJoinedIn } from 'vaults-web-shared/sealed-store-reach.js';

import { type CompanyReach } from './company-reach.js';
import { codeOfError, StepRefused, type Words } from './definition.js';
import { stopsFor } from './leaving-read-in-the-wallet.js';
import { ActionStopped } from './run.js';

export async function companyRecordFiledHere(
  r: CompanyReach,
  rec: SealedCompanyRecord,
  why: (key: string, values?: Readonly<Record<string, string | number>>) => Words
): Promise<void> {
  const store = new HttpCompanyRecordStore(
    r.accountId,
    readsJoinedIn(r.stepView, stopsFor(r)),
    r.seat.signingSecret as Hex,
    r.judges.filingJudgeFor(r.accountId, r.label, r.account, r.companyKeys, r.roster)
  );
  try {
    await store.put(rec);
  } catch (e) {
    if (e instanceof ActionStopped) throw e;
    if (e instanceof VaultPoolVersionAlreadyFiled) throw new StepRefused(why('filed-meanwhile'), codeOfError(e));
    throw new StepRefused(why('not-filed', { says: messageOf(e) }), codeOfError(e));
  }
}
