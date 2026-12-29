/** The saved keys are written whole each time, so companies left unfinished must never fill them: a new one is refused
 * while a seat or a key given later can still be kept. */
import { identityFromSecret, newSecret } from 'midnight-identity/keys/derivation';
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import type { KeyringRequest } from 'midnight-identity/profile/request';
import { seal, toHex, unseal } from 'vaults-core/core/crypto.js';
import {
  A_BUILT_CREATION_ADDS,
  KEPT_FREE_FOR_OTHER_WRITES,
  MOST_SAVED_KEYS_BYTES
} from 'vaults-core/core/saved-keys-room.js';
import { accountAddressFrom } from 'vaults-core/testing/branded-ids.js';
import { type Keyring, openKeyring, sealKeyring, withCreation } from 'vaults-web-shared/keyring-blob.js';
import { describe, expect, it } from 'vitest';

import { foundTheCompanyInTheWallet, NotFoundedHere } from './found-company.js';
import type { KeyringMark, KeyringMarks } from './keyring-marks.js';
import { keyringSealKeyFor } from './seal-key.js';

const identity = identityFromSecret(newSecret());
const PAGE = { origin: 'https://app.payroll.example', name: 'Payroll', rdns: 'example.payroll' };
const KEY = toHex(
  keyringSealKeyFor(identity, {
    requester: PAGE,
    person: 'usr_a'
  })
);
const askOver = (sealed: Keyring | null): KeyringRequest => ({
  schema: 'midnight-identity/disclosure-request/v1',
  kind: 'keyring',
  requester: PAGE,
  purpose: 'x',
  nonce: 'k1',
  expiresAt: Date.now() + 600_000,
  person: 'usr_a',
  signedInAs: null,
  company: null,
  account: null,
  drawLabel: true,
  founding: { name: 'Acme Ltd', signer: { name: 'Priya', role: 'admin' } },
  keyring: { sealed: sealed === null ? null : sealKeyring(sealed, KEY).sealed, version: 1 }
});
const noMarks = (): KeyringMarks => {
  let seen: KeyringMark | null = null;
  return {
    markOf: () => seen,
    raise: (_person, mark) => {
      seen = mark;
    }
  };
};
const started = async (over: Keyring | null) => {
  const done = await foundTheCompanyInTheWallet({
    identity,
    request: askOver(over),
    label: drawCompanyLabel(),
    marks: noMarks()
  });
  return { id: done.accountId, kept: openKeyring(done.sealed, KEY).keyring };
};
/** The company's transactions kept to be sent again, at the most a built one is counted as adding. */
const built = (k: Keyring, id: string): Keyring =>
  withCreation(k, {
    ...k.creations![id]!,
    deploy: {
      account: accountAddressFrom('c0'.repeat(32)),
      tx: 'A'.repeat(A_BUILT_CREATION_ADDS / 2 - 400),
      builtAt: 1
    },
    signed: [{ tx: 'QUFB', signature: { tag: 'schnorr', value: '5a'.repeat(64) }, builtAt: 1 }]
  });
const sizeOf = (k: Keyring): number => JSON.stringify({ keyBundle: sealKeyring(k, KEY).sealed, ifVersion: 9 }).length;

/** Starts companies until the wallet refuses one, building each before the next or leaving every one unbuilt. */
const startedUntilRefused = async (buildEach: boolean) => {
  let kept: Keyring | null = null;
  const ids: string[] = [];
  for (let i = 0; i < 12; i++) {
    try {
      const next = await started(kept);
      ids.push(next.id);
      kept = buildEach ? built(next.kept, next.id) : next.kept;
    } catch (refused) {
      return { refused, kept: kept!, ids };
    }
  }
  throw new Error('no company was refused');
};

describe('COMPANIES LEFT UNFINISHED NEVER FILL THE SAVED KEYS', () => {
  it('REFUSES ONE MORE COMPANY BEFORE THE ROOM FOR A SEAT OR A KEY GIVEN LATER IS GONE', async () => {
    const { refused, kept, ids } = await startedUntilRefused(true);
    /* RED WHEN: a company is started that leaves too little room, so a seat or a key given later is never saved. */
    expect(refused).toBeInstanceOf(NotFoundedHere);
    expect(String(refused)).toMatch(/Finish one of those companies, or start one again/u);
    expect(sizeOf(kept)).toBeLessThanOrEqual(MOST_SAVED_KEYS_BYTES - KEPT_FREE_FOR_OTHER_WRITES);
    /* RED WHEN: a person with a few companies under way can start no other. */
    expect(ids.length).toBeGreaterThanOrEqual(3);
  });

  it('COUNTS A COMPANY STARTED AND NOT YET BUILT AT THE SIZE IT GROWS TO', async () => {
    const { kept, ids } = await startedUntilRefused(false);
    const allBuilt = ids.reduce((k, id) => built(k, id), kept);
    /* RED WHEN: companies only started are taken as small, and building them then fills the saved keys. */
    expect(sizeOf(allBuilt)).toBeLessThanOrEqual(MOST_SAVED_KEYS_BYTES - KEPT_FREE_FOR_OTHER_WRITES + 400);
  });

  it("KEEPS NONE OF THIS BUILD'S KEYS WITH A COMPANY: THOSE KEPT BY AN EARLIER BUILD GO WITH THE NEXT WRITE", async () => {
    const { id, kept } = await started(null);
    const older = built(kept, id);
    const deploy = { ...older.creations![id]!.deploy!, insert: [{ circuit: 'payout', key: 'S0VZ' }] };
    /* Sealed as that build wrote them: this build's own seal would already leave the keys out. */
    const asItWrote = { ...older, creations: { [id]: { ...older.creations![id]!, deploy } }, counter: 3 };
    const done = await foundTheCompanyInTheWallet({
      identity,
      request: { ...askOver(null), keyring: { sealed: seal(JSON.stringify(asItWrote), KEY), version: 1 } },
      label: drawCompanyLabel(),
      marks: noMarks()
    });
    const text = unseal(done.sealed, KEY);
    expect(text).not.toContain('S0VZ');
    /* RED WHEN: a company an earlier build kept is lost, or the keys it kept beside it are still written each time. */
    expect(openKeyring(done.sealed, KEY).keyring.creations![id]!.deploy).toEqual(older.creations![id]!.deploy);
  });
});
