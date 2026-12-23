/** The service's last payroll doors: withdrawing an invitation and handing out sealed payslips. */
import type { SealedPayslip } from 'vaults-core/core/payslip-open.js';
import type { Invite } from 'vaults-core/core/types.js';

import type { CompanyAtStore } from '../db/company-at.js';
import { VersionMoved, versionOf } from '../db/company-store/versioned.js';
import type { PostgresStore } from '../db/postgres-store.js';
import type { CompanyWriteScopeOf } from '../db/scopes.js';
import { companyUnderLabel } from './company-address.js';
export { canonicalPeriod, runLegOf } from 'vaults-core/core/run-legs.js';

export class PayrollService {
  constructor(private store: CompanyAtStore & Pick<PostgresStore, 'runsUnderLabel' | 'accountUnderLabel'>) {}

  /**
   * Withdraws a person's invitation, so its link no longer opens or sets an address; the roster entry is untouched.
   * @throws when the person has no invitation on record.
   */
  async revokeInvite(scope: CompanyWriteScopeOf, employeeId: string): Promise<Invite> {
    const at = this.store.at(scope);
    const invite = (await at.read((r) => r.listInvites())).find((i) => i.subjectId === employeeId);
    if (!invite) {
      throw new Error(
        `there is no invitation on record for ${employeeId}, so there is no link to take ` +
          'back. Somebody added as a payee from their own sign-in has no invitation.'
      );
    }
    /* A second withdrawal is not an error, and the first moment is the one kept. */
    if (invite.revokedAt) return invite;
    const revoked: Invite = { ...invite, revokedAt: new Date().toISOString() };
    try {
      await at.write((ops) => ops.putInvite(revoked, versionOf(invite)));
    } catch (e) {
      /* Lost to a withdrawal made at the same moment: that one's time is the one kept, and is the answer. */
      const now = (await at.read((r) => r.listInvites())).find((i) => i.token === invite.token);
      if (e instanceof VersionMoved && now?.revokedAt) return now;
      throw e;
    }
    return revoked;
  }

  /**
   * Every sealed payslip of a company's runs for one month, naming nobody: only a payee's own key opens one.
   * @param label the company label a payee's payslip key was worked out from.
   */
  async payslipsOf(label: string, period: string): Promise<SealedPayslip[]> {
    const out: SealedPayslip[] = [];
    for (const run of (await this.store.runsUnderLabel(label, period)).sort((a, b) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    )) {
      for (const p of run.payslips ?? []) {
        out.push({
          runId: run.id,
          period: run.period,
          status: run.status,
          settledAt: run.settledAt ?? null,
          wiring: run.wiring ?? null,
          wrapped: p.wrapped,
          slip: p.slip,
          receipt: p.receipt ?? null
        });
      }
    }
    return out;
  }

  /** The chain account of the company carrying this label (null where none was deployed), read before a wallet gives its key. */
  async payslipAddressesOf(label: string): Promise<{ label: string; account: string | null }[]> {
    const now = await companyUnderLabel(this.store, label.toLowerCase());
    return now === null ? [] : [{ label: now.label, account: now.account }];
  }
}
