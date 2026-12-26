import type { SealedAccount } from 'vaults-core/core/types.js';
import { payKeyCircuitsHere } from 'vaults-core/midnight/pay-key-commitment.js';
import { accountAddressFrom, companyLabelFrom } from 'vaults-core/testing/branded-ids.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as CompanyKeyHere from './company-key-here.js';
import type { HoldersOnPage } from './company-view-judges.js';
import type { viewingKeyFor } from './keyring.js';
import type * as PurposeWraps from './purpose-wraps.js';
import type { RecordWrite } from './records-source.js';
import type { VaultBuilderClient } from './vault-worker-client.js';

/*
 * A page load reads a company without asking the wallet: a copy of a changed company's pay key opens only in the wallet,
 * so a read made for a page opening must not open the wallet's window for it; a press still may.
 */
interface KeyDoors {
  payKeyOpened: (copy: { seat: string; sealed: string }, ask: boolean) => Promise<string | null>;
  revoked?: () => Promise<number | null>;
}
const t = vi.hoisted(() => ({
  asked: 0,
  opened: [] as boolean[],
  held: null as string | null,
  keyDoors: [] as { doors: KeyDoors; options: unknown }[],
  notOpened: [] as number[]
}));
vi.mock('./company-key-here.js', async (real) => ({
  ...(await real<typeof CompanyKeyHere>()),
  companyKeyHere: async (doors: KeyDoors, options: unknown = {}) => {
    t.keyDoors.push({ doors, options });
    return { epoch: 0, key: 'aa'.repeat(32), newest: 1, notOpened: t.notOpened };
  }
}));

/* The read grants as a seat's device judges them: the key epoch a taking-away was filed at, and what it was asked with. */
const g = vi.hoisted(() => ({
  revokedAt: null as number | null,
  asked: [] as { accountId: string; versions: () => Promise<unknown>; released: () => Promise<unknown> }[]
}));
vi.mock('./purpose-wraps.js', async (real) => ({
  ...(await real<typeof PurposeWraps>()),
  revokedAtHere: async (doors: {
    accountId: string;
    versions: () => Promise<unknown>;
    released: () => Promise<unknown>;
  }) => {
    g.asked.push(doors);
    return g.revokedAt;
  }
}));

const { companyJudges } = await import('./company-judges.js');
const { CompanyKeyNotOpened } = await import('./company-key-here.js');
const { RosterNotBelieved } = await import('./roster-here.js');
const { companyViewFor } = await import('./company-view.js');
const { serviceSource } = await import('./records-source.js');
const { aService, aViewDoors, NO_HELD, seated } = await import('./company-view.test-support.js');
const { treeKeptInMemory } = await import('./tree-kept-here.js');
const { standIn } = await import('./vault-operation.test-support.js');

const CO = 'acc_changed';
const LABEL = companyLabelFrom(`co_${'a7'.repeat(32)}`);
const ACCOUNT = accountAddressFrom('b7'.repeat(32));
const sealed = standIn<SealedAccount>({ id: CO, companyLabel: LABEL, contractAddress: ACCOUNT, wrappedKeys: [] });
const rotation = {
  version: 1,
  change: {
    kind: 'rotate',
    epoch: 1,
    keyCheck: 'cc'.repeat(32),
    wraps: [{ seat: 'ab'.repeat(32), sealed: '01' }],
    previous: 'dd',
    waiting: []
  }
};
const COPY = { seat: 'ab'.repeat(32), sealed: '01' };

type JudgeDoors = Parameters<typeof companyJudges>[0];

/* Who holds the company as the chain answers it, read on the page for `account`. */
const holdersOnPage = (account: HoldersOnPage['account'] = ACCOUNT): HoldersOnPage =>
  standIn<HoldersOnPage>({ ...seated(), account });

const viewOver = (filings: readonly unknown[], holders: HoldersOnPage = holdersOnPage()) =>
  companyViewFor(
    serviceSource(aService(filings).call, CO),
    aViewDoors(async () => holders),
    NO_HELD
  );

const judges = (
  open: (keys: NonNullable<Parameters<JudgeDoors['openAccount']>[4]>) => Promise<null> = async () => null,
  filings: readonly unknown[] = [rotation],
  more: Partial<JudgeDoors> = {}
) =>
  companyJudges({
    payKeyCircuits: payKeyCircuitsHere,
    /* A fresh view for each read, so each read asks the service in memory as it stands. */
    view: () => viewOver(filings),
    indexer: async () => null,
    builder: async () => standIn<VaultBuilderClient>({}),
    keysFor: () => ({ signerId: 's1', signingPublicKey: 'ab'.repeat(32) }),
    servedKeyFor: () => 'ee'.repeat(32),
    released: () => t.held,
    askReleased: async () => {
      t.asked += 1;
      return null;
    },
    payKeyOpened: async (_id, _copy, ask) => {
      t.opened.push(ask);
      return null;
    },
    treeKept: () => treeKeptInMemory(),
    openAccount: (_rec, _h, _a, _l, keys) => open(keys!),
    seatsAdmittedFor: async () => new Set<string>(),
    noAccount: () => {
      throw new Error('no account');
    },
    ...more
  });

beforeEach(() => {
  t.asked = 0;
  t.opened = [];
  t.held = null;
  t.keyDoors.length = 0;
  t.notOpened = [];
  g.revokedAt = null;
  g.asked.length = 0;
});

describe("THE COMPANY'S KEY AS EVERY DEVICE FINDS IT KNOWS A READ GRANT TAKEN AWAY", () => {
  it('ITS DOORS READ THE GRANTS THE SERVICE SERVES FOR THIS COMPANY, WITH THE KEY THE WALLET RELEASED, AND ANSWER THE EPOCH A TAKING-AWAY WAS FILED AT', async () => {
    t.held = 'ff'.repeat(32);
    g.revokedAt = 0;
    await judges().companyKeysFor(CO, sealed, { signingPublicKey: 'ab'.repeat(32) }, 'not-opened');
    const { doors } = t.keyDoors[0]!;
    /* RED WHEN: the company key every device seals with is found with no read of the grants, so it seals on after a taking-away. */
    expect(await doors.revoked?.()).toBe(0);
    expect(g.asked[0]!.accountId).toBe(CO);
    expect(await g.asked[0]!.released()).toBe(t.held);
    expect(await g.asked[0]!.versions()).toEqual([]);
  });

  it('A PRESS ON A COMPANY WHOSE KEY NEVER CHANGED ASKS THE WALLET FOR THE KEY THE GRANTS OPEN WITH; A QUIET READ DOES NOT, AND PAUSES WITHOUT IT', async () => {
    await judges(undefined, []).companyKeysFor(CO, sealed, { signingPublicKey: 'ab'.repeat(32) });
    await t.keyDoors[0]!.doors.revoked?.();
    /* RED WHEN: sealing is asked on a company whose key never changed and the grants are judged with no released key, read as nothing taken away. */
    await g.asked[0]!.released();
    expect(t.asked).toBe(1);
    await judges(undefined, []).companyKeysFor(CO, sealed, { signingPublicKey: 'ab'.repeat(32) }, 'not-opened');
    await t.keyDoors[1]!.doors.revoked?.();
    expect(await g.asked[1]!.released()).toBeNull();
    expect(t.asked).toBe(1);
  });
});

describe('A COMPANY WHOSE KEY WAS CHANGED, READ FOR A PAGE', () => {
  it("A QUIET READ NEVER ASKS THE WALLET: NOT FOR THE FILINGS' KEYS, NOT FOR THE COMPANY'S KEY", async () => {
    await judges().companyKeysFor(CO, sealed, { signingPublicKey: 'ab'.repeat(32) }, 'not-opened');
    const { doors, options } = t.keyDoors[0]!;
    /* RED WHEN: a page load opens the wallet's window to read a company whose key was changed. */
    expect(t.opened).toEqual([false]);
    await doors.payKeyOpened(COPY, false);
    expect(t.opened).toEqual([false, false]);
    expect(options).toEqual({ unreleased: 'not-opened' });
  });

  it("A PRESS MAY ASK THE WALLET: THE DEFAULT READ ASKS FOR THE FILINGS' KEYS AND THE COMPANY'S KEY", async () => {
    await judges().companyKeysFor(CO, sealed, { signingPublicKey: 'ab'.repeat(32) });
    const { doors, options } = t.keyDoors[0]!;
    await doors.payKeyOpened(COPY, true);
    /* RED WHEN: an action no longer lets the wallet be asked for the company's pay key. */
    expect(t.opened).toEqual([true, true]);
    expect(options).toEqual({});
  });

  it('A DEVICE THAT HOLDS NO SEAT OPENS NO COPY OF A PAY KEY', async () => {
    const reader = judges(undefined, [rotation], { payKeyOpened: undefined });
    await reader.companyKeysFor(CO, sealed, { signingPublicKey: 'ab'.repeat(32) });
    /* RED WHEN: a judge with no door for a seat's copies asks anything of one. */
    expect(await t.keyDoors[0]!.doors.payKeyOpened(COPY, true)).toBeNull();
  });
});

describe('A COMPANY THAT CANNOT BE OPENED BECAUSE A COPY OF ITS KEY IS NOT OPENED YET', () => {
  it('IS TOLD AS `CompanyKeyNotOpened`, NOT AS WHATEVER THE MISSING KEY BROKE', async () => {
    t.notOpened = [1];
    const quiet = judges(async (keys) => {
      await keys(sealed);
      throw new CompanyKeyNotOpened();
    });
    /* RED WHEN: a company whose key is not opened is shown as unreadable, with nothing to say what to do. */
    await expect(quiet.openedQuietlyHere(sealed)).rejects.toBeInstanceOf(CompanyKeyNotOpened);
    expect(t.asked).toBe(0);
  });

  it('IS TOLD ALSO WHEN `CompanyKeyNotOpened` IS THE CAUSE OF WHAT THE OPENING THREW', async () => {
    t.notOpened = [1];
    const quiet = judges(async (keys) => {
      await keys(sealed);
      throw new Error('the directory could not be read', { cause: new CompanyKeyNotOpened() });
    });
    /* RED WHEN: a company whose key is not opened is shown as unreadable when the opening wrapped the typed refusal. */
    await expect(quiet.openedQuietlyHere(sealed)).rejects.toBeInstanceOf(CompanyKeyNotOpened);
  });

  it('IS TOLD AS ITSELF WHEN A ROSTER THE DEVICE DOES NOT BELIEVE BROKE THE READ, WHATEVER COPY IS LEFT UNOPENED', async () => {
    t.notOpened = [1];
    const alarm = new RosterNotBelieved('the roster is not believed');
    const quiet = judges(async (keys) => {
      await keys(sealed);
      throw alarm;
    });
    /* RED WHEN: the alarm that a company's roster is not believed is shown as "not opened yet" because some epoch was left unopened. */
    await expect(quiet.openedQuietlyHere(sealed)).rejects.toBe(alarm);
  });

  it('IS TOLD AS WHAT BROKE WHEN NO COPY IS LEFT UNOPENED', async () => {
    const quiet = judges(async (keys) => {
      await keys(sealed);
      throw new Error('the roster is not believed');
    });
    await expect(quiet.openedQuietlyHere(sealed)).rejects.toThrow('the roster is not believed');
  });
});

describe('A JUDGE ASKED ABOUT ANOTHER ACCOUNT THAN THE ONE ITS VIEW READS IS REFUSED', () => {
  it('answers who holds the account its view reads, and refuses any other', async () => {
    let asked: Parameters<JudgeDoors['seatsAdmittedFor']>[1] | null = null;
    const j = judges(undefined, [], {
      view: () => viewOver([], holdersOnPage(ACCOUNT)),
      keysFor: () => null,
      released: () => null,
      askReleased: async () => null,
      seatsAdmittedFor: async (_rec, holders) => {
        asked = holders;
        return new Set<string>();
      }
    });
    await j.seatsAdmittedOn(sealed);
    await expect(asked!(LABEL, ACCOUNT)).resolves.toMatchObject({ account: ACCOUNT });
    /* RED WHEN: a judge asked about one account is answered with who holds another, the one its view reads. */
    await expect(asked!(LABEL, accountAddressFrom('c8'.repeat(32)))).rejects.toThrow(/a judge asked about account/u);
  });
});

describe('A SEAT AN INVITATION TOOK IS ASKED OF THE CHAIN ONCE FOR A READ OF THE COMPANY, AND AGAIN AFTER A CALL REACHED THE CHAIN', () => {
  it("KEEPS THE ANSWER AMONG THE VIEW'S READS OF THE CHAIN, SO A WRITE THAT SENDS NOTHING TO THE CHAIN KEEPS IT", async () => {
    let asked = 0;
    const view = viewOver([]);
    const j = judges(undefined, undefined, {
      view: () => view,
      indexer: async () => ({ indexerUri: 'https://indexer.example', indexerWsUri: 'wss://indexer.example' }),
      builder: async () =>
        standIn<VaultBuilderClient>({
          invitedSeats: async (i) => {
            asked += 1;
            return Object.fromEntries(i.proposals.map((p) => [p, null]));
          }
        })
    });
    const read = j.invitedSeatsFor(LABEL, ACCOUNT, CO);
    await read(['p1']);
    await read(['p1']);
    expect(asked).toBe(1);
    const filed: RecordWrite = { to: 'vault-record', vault: 'v1', record: 'pool', version: 1, body: {} };
    await view.write([filed]);
    await read(['p1']);
    /* RED WHEN: a write that sends nothing to the chain makes the seats invitations took be asked of the chain again. */
    expect(asked).toBe(1);
    await view.write([{ to: 'committee-change', body: { u: 1 } }]);
    await read(['p1']);
    /* RED WHEN: a proposal read as having taken no seat is still served after a call reached the chain, so a seat it took reads as not taken. */
    expect(asked).toBe(2);
  });
});

describe('THE COMPANY KEY SERVED TO A SEAT IS ASKED OF A SEALED ACCOUNT AS IT IS TYPED', () => {
  it('takes the wrapped keys as wrapped keys, and nothing else', () => {
    const served: JudgeDoors['servedKeyFor'] = () => 'ee'.repeat(32);
    /* RED WHEN: the key is asked of anything with an id, its wrapped keys unchecked, so a wrong shape reaches the unwrapping untyped. */
    // @ts-expect-error a number is not a key wrapped to a seat
    expect(served({ id: 'c1', wrappedKeys: [1] })).toBe('ee'.repeat(32));
    /* RED WHEN: the page's own served key takes anything with an id, its wrapped keys unchecked. */
    // @ts-expect-error a number is not a key wrapped to a seat
    const onThePage: Parameters<typeof viewingKeyFor>[0] = { id: 'c1', wrappedKeys: [1] };
    expect(onThePage.id).toBe('c1');
  });
});
