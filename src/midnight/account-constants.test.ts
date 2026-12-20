import { readFileSync } from 'node:fs';

import { assert as runtimeAssert, MAX_FIELD as RUNTIME_MAX_FIELD } from '@midnight-ntwrk/compact-runtime';
import { describe, expect, it } from 'vitest';

import { ProposalKind } from '../../contracts/managed/contract/index.js';
import {
  NOT_ENOUGH_APPROVALS,
  notEnoughApprovalsYet
} from '../../packages/web-shared/src/proposal-approved-on-device.js';
import { MAX_FIELD, PROPOSAL_KIND } from './account-constants.js';

describe('the account values held without the runtime', () => {
  /* RED WHEN: the field bound held here is not the runtime's own. */
  it("holds the runtime's MAX_FIELD", () => {
    expect(MAX_FIELD).toBe(RUNTIME_MAX_FIELD);
  });

  /* RED WHEN: a proposal kind held here is not the contract's own value for that name. */
  it("holds the contract's ProposalKind values", () => {
    expect(PROPOSAL_KIND).toEqual({ governance: ProposalKind.governance, run: ProposalKind.run });
  });

  /* RED WHEN: the refusal the page matches is not the account's own assert, as the runtime throws it. */
  it("matches the account's refusal of too few approvals, as the runtime throws it", () => {
    const source = readFileSync(new URL('../../contracts/src/ConfidentialAccount.compact', import.meta.url), 'utf8');
    const said = [...source.matchAll(/assert\(hasApprovals\([^;]*?, "([^"]+)"\);/gu)].map((m) => m[1]);
    expect(said.length).toBeGreaterThan(0);
    for (const text of said) expect(`failed assert: ${text}`).toBe(NOT_ENOUGH_APPROVALS);
    const thrown = (() => {
      try {
        runtimeAssert(false, said[0]!);
        return null;
      } catch (e) {
        return e;
      }
    })();
    expect(notEnoughApprovalsYet(new Error('the call was not built', { cause: thrown }))).toBe(true);
    expect(notEnoughApprovalsYet(new Error(NOT_ENOUGH_APPROVALS))).toBe(false);
  });
});
