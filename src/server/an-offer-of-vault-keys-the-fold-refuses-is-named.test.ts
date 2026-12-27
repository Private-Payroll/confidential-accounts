/**
 * An offer of vault keys is folded into the roster by the real fold a seat's upkeep runs, and one the fold refuses is named.
 * The founding seat's offer is folded; an offer from a seat the roster does not hold is handed back with its seat and why.
 */
import { identityFromSecret } from 'midnight-identity';
import { signRecordsKey } from 'midnight-identity/profile/records-key';
import { sealAccount } from 'vaults-core/core/account.js';
import { type Hex, toHex } from 'vaults-core/core/crypto.js';
import { openRoster } from 'vaults-core/core/roster-record.js';
import type { Signer } from 'vaults-core/core/types.js';
import { acmeAccountOf } from 'vaults-core/testing/acme-account-of-signers.js';
import { manifestFollowing, recordsEnteredFor } from 'vaults-web-shared/record-entered-here.js';
import { offerVaultKeysHere } from 'vaults-web-shared/roster-filed-here.js';
import { viewOver } from 'vaults-web-shared/testing/writes-over-a-send.js';
import { rosterFollowed } from 'vaults-web-shared/vault-keys-given.js';
import { describe, expect, it } from 'vitest';

import {
  acmeReads,
  aCompanyOfTwoSeats,
  ADA,
  ADDRESS,
  apiAs,
  BO,
  CO,
  keptNow,
  KEY,
  LABEL,
  type Seat,
  store
} from './a-company-of-two-seats.test-support.js';
import { companyScopeOf } from './request-scope.js';
import { signerRoutes } from './signer-routes.js';

const KEYS = {
  epoch: 0,
  newest: 0,
  key: KEY as Hex,
  keyAt: () => KEY as Hex,
  sealing: () => ({ key: KEY as Hex, epoch: 0 })
};
let followed: Awaited<ReturnType<typeof rosterFollowed>> | null = null;
let stopped: unknown = null;

const offerFrom = (seat: Seat, signerId: string) =>
  offerVaultKeysHere(
    CO,
    {
      signerId,
      signingSecret: seat.signingSecret as Hex,
      committeeKey: seat.committeeKey,
      companyKey: toHex(new Uint8Array(32).fill(seat.n + 100)) as Hex,
      recordsKey: signRecordsKey(
        identityFromSecret(new Uint8Array(32).fill(seat.n)),
        LABEL,
        ADDRESS,
        new Uint8Array(32).fill(seat.n + 100),
        seat.seat
      ),
      entry: seat.statement,
      viewingKey: KEY as Hex
    },
    viewOver(apiAs(seat.person), CO)
  );

aCompanyOfTwoSeats(
  (app, deps) => {
    app.get('/api/accounts/:id', deps.signedIn, deps.member, async (_req, res) => {
      const company = store().at(companyScopeOf(res));
      res.json({
        ...(await company.read((reads) => reads.getAccount())),
        roster: await company.read((reads) => reads.newestRoster())
      });
    });
    app.use(
      signerRoutes({
        signedIn: deps.signedIn,
        member: deps.member,
        store: store(),
        records: () => deps.records,
        directoryOf: deps.directoryOf,
        ledger: {
          status: async () => null,
          holdsSigner: async (_a, seat) => [ADA.seat, BO.seat].includes(String(seat))
        }
      })
    );
  },
  {
    beforeTheAnchor: async () => {
      /* Acme's account with Ada's founding seat alone on its roster. */
      const signer: Signer = {
        id: 'sig_ada',
        leafCommitment: ADA.seat,
        userId: 'ada',
        name: 'ada',
        status: 'active',
        signingPublicKey: ADA.statement.signingKey,
        wrappingPublicKey: 'ab'.repeat(32),
        role: 'admin'
      };
      const account = acmeAccountOf(CO, [signer], ADDRESS, LABEL);
      await keptNow.account({ ...sealAccount(account, KEY, [], 0), memberUserIds: ['ada', 'bo'] });
      await offerFrom(ADA, 'sig_ada');
      await offerFrom(BO, 'sig_bo');
      const view = viewOver(apiAs('ada'), CO);
      followed = await rosterFollowed({
        view,
        accountId: CO,
        label: LABEL,
        account: ADDRESS,
        signingSecret: ADA.signingSecret as Hex,
        companyKeys: KEYS,
        reads: acmeReads,
        entered: recordsEnteredFor(manifestFollowing(view), CO, ADA.signingSecret as Hex)
      }).catch((e: unknown) => {
        stopped = e;
        return null;
      });
    }
  }
);

describe("the fold a seat's upkeep runs over the open offers of vault keys", () => {
  /* RED WHEN: the upkeep follows the roster without folding the open offers, so no approver's vault keys reach it. */
  it("folds the founding seat's offer, so the roster then holds its vault keys", async () => {
    expect(stopped).toBeNull();
    expect(followed?.changed).toBe(true);
    const ada = openRoster((await keptNow.at(CO).read((reads) => reads.newestRoster()))!, KEY as Hex).signers.find(
      (s) => s.id === 'sig_ada'
    );
    expect(ada?.vaultKeys?.committeeKey.value.toLowerCase()).toBe(String(ADA.committeeKey.value).toLowerCase());
  });

  /* RED WHEN: an offer the fold refuses is dropped, so the upkeep says done while that seat can sign for no vault. */
  it('hands back an offer from a seat the roster does not hold, with its seat and why', () => {
    expect(stopped).toBeNull();
    const refused = followed?.refused ?? [];
    expect(refused.map((r) => r.seat)).toEqual([BO.seat.toLowerCase()]);
    expect(refused[0]?.why).toMatch(/roster holds/u);
  });
});
