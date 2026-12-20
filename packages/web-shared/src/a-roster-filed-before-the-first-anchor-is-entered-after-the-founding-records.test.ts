/** While nothing is anchored, a roster filed from the founding seat's device is entered after the company's first state
 * and first roster, so the first anchor holds them; from any other seat, or with nothing to read, it goes in alone. */
import { describe, expect, it } from 'vitest';

import { newStateBlinding, sealState } from '../../../src/core/account.js';
import { type Hex, newSigningKeypair, newSymmetricKey } from '../../../src/core/crypto.js';
import { signedFoundingState } from '../../../src/core/founding-state.js';
import { sealRoster } from '../../../src/core/roster-record.js';
import { assetBlindingOf } from '../../../src/midnight/commitments.js';
import { companyRecordEntry } from '../../../src/midnight/record-manifest.js';
import {
  type SealedCompanyRecord,
  signCompanyFiling,
  toCompanyWire
} from '../../../src/midnight/sealed-record-wire.js';
import { bodyField, bodyString } from '../../../src/testing/answer-body.js';
import { readRoutesOver } from '../../../src/testing/service-routes-in-memory.js';
import { viewOver } from '../../../src/testing/writes-over-a-send.js';
import { withTheFoundingFirst } from './roster-here.js';

const CO = 'acc_founded_here';
const KEY = newSymmetricKey();
const FOUNDER = newSigningKeypair();
const ANOTHER = newSigningKeypair();
const rosterBy = (secret: Hex, version: number): SealedCompanyRecord =>
  signCompanyFiling(
    sealRoster(
      CO,
      {
        name: 'Acme',
        signers: [
          {
            id: 'sig_one',
            leafCommitment: 'cd'.repeat(32),
            userId: 'one',
            name: 'one',
            status: 'active',
            signingPublicKey: 'ef'.repeat(32),
            wrappingPublicKey: 'ab'.repeat(32),
            role: 'admin'
          }
        ]
      },
      version,
      0,
      KEY
    ),
    secret
  );
const stateBy = (secret: Hex) =>
  signedFoundingState(
    CO,
    sealState({ entries: [] }, newStateBlinding(assetBlindingOf, `${'2a'.repeat(31)}00`), KEY, 0),
    secret
  );

/** The service as a device's view asks it for every version of a company's state and roster. */
const serving = (kept: readonly SealedCompanyRecord[]) =>
  viewOver(
    readRoutesOver(
      async (path: string, init?: RequestInit) => {
        if (path !== `/api/accounts/${CO}/records/read`) throw new Error(`this device asked the service for ${path}`);
        const asked = bodyField(JSON.parse(String(init?.body)), 'records');
        if (!Array.isArray(asked)) throw new Error('this device asked the service for no records');
        return {
          records: asked.map((a: unknown) => ({
            versions: kept
              .filter((r) => r.kind === bodyString(a, 'kind') && r.id === bodyString(a, 'id'))
              .map(toCompanyWire)
          }))
        };
      },
      { joined: true, directory: 'empty', newest: 'none-entered' }
    ),
    CO
  );

describe('A ROSTER FILED BEFORE THE FIRST ANCHOR', () => {
  const third = companyRecordEntry(rosterBy(FOUNDER.secret, 3));

  it("goes in after the company's first state and first roster while nothing is anchored, from the seat that founded it", async () => {
    const state = stateBy(FOUNDER.secret);
    const first = rosterBy(FOUNDER.secret, 1);
    const d = { view: serving([state, first]), accountId: CO, signingSecret: FOUNDER.secret };
    /* RED WHEN: a later roster is entered alone before the first anchor, leaving the founding roster below it for good. */
    expect(await withTheFoundingFirst(d, true, third)).toEqual([
      companyRecordEntry(state),
      companyRecordEntry(first),
      third
    ]);
    /* RED WHEN: the founding records go in again with every roster filed once the company is anchored. */
    expect(await withTheFoundingFirst(d, false, third)).toEqual([third]);
  });

  it('goes in alone from a seat that did not found the company, and when nothing was founded with it', async () => {
    const d = {
      view: serving([stateBy(ANOTHER.secret), rosterBy(ANOTHER.secret, 1)]),
      accountId: CO,
      signingSecret: FOUNDER.secret
    };
    /* RED WHEN: a seat enters records another seat founded the company with - the service refuses the whole entry. */
    expect(await withTheFoundingFirst(d, true, third)).toEqual([third]);
    expect(await withTheFoundingFirst({ ...d, view: serving([]) }, true, third)).toEqual([third]);
  });

  it('goes in alone when the founding records cannot be read, so the version filed is still entered', async () => {
    const d = {
      view: viewOver(
        readRoutesOver(
          async () => {
            throw Object.assign(new Error('the service did not answer'), { status: 503 });
          },
          { joined: true, directory: 'empty', newest: 'none-entered' }
        ),
        CO
      ),
      accountId: CO,
      signingSecret: FOUNDER.secret
    };
    /* RED WHEN: a read of the founding records that fails leaves the roster just filed out of the company's records, with the service's refusal shown. */
    expect(await withTheFoundingFirst(d, true, third)).toEqual([third]);
  });
});
