import type { CompanyRecords } from '../adapters/company-records.js';
import type { ProposalRow, RunRow } from '../adapters/company-rows.js';
import { wasRead } from '../adapters/reads.js';

/* The counts the menu and the pages show. Only types are taken from the records' adapter, so the list of pages, which the first
 * download carries, does not carry the code that opens a company's records. */

/** The proposals waiting for approval, which the menu counts beside Proposals; null when they could not be read. */
export const proposalsWaiting = (records: CompanyRecords): number | null =>
  wasRead(records.proposals) ? records.proposals.value.filter((p) => p.status === 'open').length : null;

/** How many of the listed proposals this device could not read: they are listed by their numbers alone, and never counted as waiting. */
export const proposalsNotRead = (rows: readonly ProposalRow[]): number =>
  rows.filter((p) => p.kind === 'unreadable').length;

/** How many of the listed runs this device could not read. */
export const runsNotRead = (runs: readonly RunRow[]): number => runs.filter((r) => r.unread).length;
