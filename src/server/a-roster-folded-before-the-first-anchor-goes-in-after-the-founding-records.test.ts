/* A roster the founding device folds before the company's first anchor is entered after its first state and roster, so
   the first anchor holds them below it, and that anchor is made. */
import { identityFromSecret } from 'midnight-identity';
import { signRecordsKey } from 'midnight-identity/profile/records-key';
import { sealAccount } from 'vaults-core/core/account.js';
import { type Hex, toHex } from 'vaults-core/core/crypto.js';
import type { Account } from 'vaults-core/core/types.js';
import { manifestFollowing, recordsEnteredFor } from 'vaults-web-shared/record-entered-here.js';
import { type Folded, foldOffersHere, offerVaultKeysHere } from 'vaults-web-shared/roster-filed-here.js';
import { type RosterDoors } from 'vaults-web-shared/roster-here.js';
import { viewOver } from 'vaults-web-shared/testing/writes-over-a-send.js';
import { describe, expect, it } from 'vitest';

import {
  acmeReads,
  aCompanyOfTwoSeats,
  ADA,
  ADDRESS,
  apiAs,
  chains,
  CO,
  entriesHeld,
  headersHeld,
  keptNow,
  KEY,
  LABEL,
  store
} from './a-company-of-two-seats.test-support.js';
import { signerRoutes } from './signer-routes.js';

/** What the manifest held, and what the fold came to, just before the first anchor. */
let before: { readonly entries: readonly string[]; readonly folded: Folded | Error } | null = null;
let outcome: { readonly anchored: number } | Error | null = null;

/* One view read, filed and entered through, as a step holds one. */
const adasView = viewOver(apiAs('ada'), CO);
const adasDevice: RosterDoors = {
  view: adasView,
  accountId: CO,
  viewingKey: KEY,
  signingSecret: ADA.signingSecret as Hex,
  label: LABEL,
  account: ADDRESS,
  reads: acmeReads,
  entered: recordsEnteredFor(manifestFollowing(adasView), CO, ADA.signingSecret as Hex)
};

aCompanyOfTwoSeats(
  (app, deps) => {
    app.get('/api/accounts/:id', deps.signedIn, deps.member, async (req, res) => {
      const id = String(req.params.id);
      res.json({
        ...(await keptNow.at(id).read((r) => r.getAccount())),
        roster: await keptNow.at(id).read((reads) => reads.newestRoster())
      });
    });
    app.use(
      signerRoutes({
        signedIn: deps.signedIn,
        member: deps.member,
        store: store(),
        records: () => deps.records,
        directoryOf: deps.directoryOf,
        ledger: { status: async () => null, holdsSigner: async (_a, seat) => String(seat) === ADA.seat }
      })
    );
  },
  {
    beforeTheAnchor: async () => {
      /* Acme's account sealed under its key, as a page opens it, with Ada's founding seat. */
      const signer: Account['signers'][number] = {
        id: 'sig_ada',
        leafCommitment: ADA.seat,
        userId: 'ada',
        name: 'ada',
        status: 'active',
        signingPublicKey: ADA.statement.signingKey,
        wrappingPublicKey: 'ab'.repeat(32),
        role: 'admin'
      };
      const account: Account = {
        id: CO,
        name: 'Acme',
        createdAt: 'now',
        signers: [signer],
        policy: { limitsByRole: {} },
        wrappedKeys: [],
        recovery: { signerIds: [], threshold: 1 },
        contractAddress: ADDRESS,
        companyLabel: LABEL
      };
      await keptNow.account({ ...sealAccount(account, KEY, [], 0), memberUserIds: ['ada', 'bo'] });
      await offerVaultKeysHere(
        CO,
        {
          signerId: 'sig_ada',
          signingSecret: ADA.signingSecret as Hex,
          committeeKey: ADA.committeeKey,
          companyKey: toHex(new Uint8Array(32).fill(ADA.n + 100)) as Hex,
          recordsKey: signRecordsKey(
            identityFromSecret(new Uint8Array(32).fill(ADA.n)),
            LABEL,
            ADDRESS,
            new Uint8Array(32).fill(ADA.n + 100),
            ADA.seat
          ),
          entry: ADA.statement,
          viewingKey: KEY as Hex
        },
        viewOver(apiAs('ada'), CO)
      );
      const folded = await foldOffersHere(adasDevice).catch((e: unknown) =>
        e instanceof Error ? e : new Error(String(e))
      );
      before = { entries: (await entriesHeld(CO)).map((e) => `${e.kind}@${e.version}`), folded };
    },
    anchored: (o) => {
      outcome = o;
    }
  }
);

describe('A ROSTER FOLDED BEFORE THE FIRST ANCHOR', () => {
  it("is entered after the company's first state and first roster, and the first anchor holds all three", async () => {
    expect(chains.has(CO)).toBe(true);
    expect(before!.folded).not.toBeInstanceOf(Error);
    /* RED WHEN: a roster folded before the first anchor is entered alone, leaving the founding roster below it for good. */
    expect(before!.entries).toEqual(['state@1', 'roster@1', 'roster@2']);
    expect(outcome).not.toBeInstanceOf(Error);
    const first = (await headersHeld(CO))[0]!;
    expect(first.changes.filter((c) => c.leaf.kind === 'roster').map((c) => c.leaf.version)).toEqual([1, 2]);
  });
});
