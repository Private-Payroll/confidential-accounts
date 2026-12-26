/**
 * The entries of what a test's device files, kept here and sent nowhere: for tests that mount no manifest route. A test
 * that mounts one enters through the company's own source (`recordsEnteredFor` over `manifestServiceOf(serviceSource(...))`).
 */
import type { Hex } from 'vaults-core/core/crypto.js';
import { type ManifestEntry, runEntry, signManifestEntry } from 'vaults-core/midnight/record-manifest.js';
import type { Filed, RecordsEntered } from 'vaults-web-shared/record-entered-here.js';

/** Who signs an entry no route of a test checks. */
const STAND_IN = { accountId: 'acc_stand_in', signingSecret: 'e5'.repeat(32) as Hex };

/**
 * A filing call whose every entry goes to `enter`: one made on its own as it is asked, and one sent with its filing once
 * that is answered as kept, each as it was given to be filed.
 */
export const enteringInto = (
  enter: RecordsEntered['enter'],
  as: { readonly accountId: string; readonly signingSecret: Hex } = STAND_IN
): RecordsEntered => {
  const givenAs = new Map<ManifestEntry, Filed>();
  return {
    enter,
    signed: async (filed) =>
      filed.map((f) => {
        if ('filedBy' in f) {
          const { filedBy: _signed, ...body } = f;
          givenAs.set(f, body);
          return f;
        }
        const entry = signManifestEntry(
          as.accountId,
          'run' in f ? runEntry(as.accountId, f.run, 1) : f,
          as.signingSecret
        );
        givenAs.set(entry, f);
        return entry;
      }),
    kept: (entries) => {
      void enter(entries.map((e) => givenAs.get(e) ?? e));
    }
  };
};

/** The one filing call as a test watches it: every filing entered, in the order it was entered. */
export const enteredHere = (): RecordsEntered & { readonly filed: Filed[][] } => {
  const filed: Filed[][] = [];
  return {
    filed,
    ...enteringInto(async (f) => {
      filed.push([...f]);
    })
  };
};
