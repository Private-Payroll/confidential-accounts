/* The entries sent with a filing: signed before anything is sent, kept on this page only once the service answered it as
   filed, and signed by no seat that is leaving. */
import { newSigningKeypair } from 'vaults-core/core/crypto.js';
import { type ManifestEntryBody, signManifestEntry } from 'vaults-core/midnight/record-manifest.js';
import { afterEach, describe, expect, it } from 'vitest';

import {
  enteredOnThisPage,
  filedWithItsEntries,
  letGoOfEntered,
  type ManifestService,
  recordsEnteredFor,
  SeatFilesNothingNow
} from './record-entered-here.js';

const COMPANY = 'acc_kept';
const SEAT = newSigningKeypair();
const FILED: ManifestEntryBody = {
  store: 'vault',
  kind: 'pool',
  id: 'ab'.repeat(32),
  version: 3,
  digest: 'cd'.repeat(32)
};
/** A manifest that takes no entry: what is filed is never entered by a request of its own. */
const NEVER: ManifestService = {
  newest: async (_company, names) => names.map(() => 0),
  enter: async () => {
    throw new Error('an entry was sent in a request of its own');
  }
};
const keptHere = () => enteredOnThisPage(COMPANY).map((e) => [e.id, e.version]);

describe('THE ENTRIES OF A FILING', () => {
  afterEach(() => {
    letGoOfEntered(COMPANY, () => true);
  });

  it('go with it, and are kept on this page once it is answered as filed', async () => {
    const entered = recordsEnteredFor(NEVER, COMPANY, SEAT.secret);
    const sent = await filedWithItsEntries(entered, [FILED], async (entries) => {
      /* RED WHEN: a filing not answered yet is kept as filed. */
      expect(keptHere()).toEqual([]);
      return entries;
    });
    expect(sent).toEqual([signManifestEntry(COMPANY, FILED, SEAT.secret)]);
    /* RED WHEN: this page forgets what it filed, so a service that hides the entry has other bytes entered in its place. */
    expect(keptHere()).toEqual([[FILED.id, 3]]);
  });

  it('are not kept for a filing the service refused', async () => {
    const entered = recordsEnteredFor(NEVER, COMPANY, SEAT.secret);
    const refused = filedWithItsEntries(entered, [FILED], () => Promise.reject(new Error('refused')));
    await expect(refused).rejects.toThrow('refused');
    /* RED WHEN: an entry of a filing nobody holds is kept, so every anchor this page makes stops at it. */
    expect(keptHere()).toEqual([]);
  });

  it('are signed by no seat that is leaving, and nothing is sent', async () => {
    const entered = recordsEnteredFor(NEVER, COMPANY, SEAT.secret, async () => 'a removal of this seat is approved');
    let sent = 0;
    const leaving = filedWithItsEntries(entered, [FILED], async () => {
      sent += 1;
    });
    await expect(leaving).rejects.toBeInstanceOf(SeatFilesNothingNow);
    await expect(leaving).rejects.toThrow(
      /a removal of this seat is approved\. Nothing was filed\. A signer who stays files it/u
    );
    /* RED WHEN: a seat whose removal is approved files one more record, past the last version its removal keeps. */
    expect(sent).toBe(0);
  });
});
