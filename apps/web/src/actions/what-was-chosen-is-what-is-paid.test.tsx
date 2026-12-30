// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { KitProvider, languagesFrom, publicAmount } from 'vaults-ui';
import type * as keyringModule from 'vaults-web-shared/keyring.js';
import type * as serviceTransportModule from 'vaults-web-shared/service-transport.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Company, CompanyRecords, VendorRow } from '../adapters/company-records.js';
import type * as companyRecordsModule from '../adapters/company-records.js';
import type { VaultRow } from '../adapters/company-rows.js';
import type * as companyVaultsReadModule from '../adapters/company-vaults-read.js';
import type * as creationStandingModule from '../adapters/creation-standing.js';
import type * as filingJudgeModule from '../adapters/filing-judge.js';
import type * as handoverStateModule from '../adapters/handover-state.js';
import type * as sessionModule from '../adapters/session.js';
import type * as vaultPrivateMoneyModule from '../adapters/vault-private-money.js';
import type * as vaultRowsModule from '../adapters/vault-rows.js';
import { privateAddressHere, publicAddressHere } from '../addresses-here.test-support.js';
import { ENGLISH } from '../english.test-support.js';
import { untilPageShown } from '../page-shown.test-support.js';

const LABEL = `co_${'c1'.repeat(32)}`;
// Pay someone and New run while the company is read again under them: a payee, a vault and a currency stay the ones
// chosen, or the form says why not and asks the wallet nothing; and a payment that may have been sent is not pressed again.
vi.hoisted(() => {
  vi.stubEnv('VITE_WALLET_ORIGIN', 'http://wallet.localhost:5180');
});
const kr = vi.hoisted(() => ({
  acts: [] as Record<string, string>[],
  ended: { of: 'done', steps: 1 } as unknown,
  hold: null as Promise<void> | null,
  company: null as unknown,
  waits: null as Promise<void> | null,
  user: { id: 'u1' } as { id: string } | null,
  released: new Set<(accountId: string) => void>()
}));
/* The page's own judges and view, kept as one module across each load of the code under test, so a view a test opens is the one it reads. */
vi.mock('../adapters/filing-judge.js', async (real) => ({
  ...(await real<typeof filingJudgeModule>())
}));
vi.mock('vaults-web-shared/keyring.js', async (real) => ({
  ...(await real<typeof keyringModule>()),
  currentUser: () => kr.user,
  forgetLocally: () => undefined,
  resumeSession: async () => null,
  watchCompanyKeyReleased: (watch: (accountId: string) => void) => {
    kr.released.add(watch);
    return () => {
      kr.released.delete(watch);
    };
  },
  actOnACompanyInTheWallet: async (intent: Record<string, string>) => {
    kr.acts.push(intent);
    if (kr.hold !== null) await kr.hold;
    return kr.ended;
  }
}));
vi.mock('vaults-web-shared/service-transport.js', async (real) =>
  (await import('../adapters/service-in-memory.test-support.js')).withTheView({
    ...(await real<typeof serviceTransportModule>()),
    api: async () => ({ companyLabel: LABEL, contractAddress: 'c0'.repeat(32) })
  })
);
vi.mock('../adapters/creation-standing.js', async (real) => ({
  ...(await real<typeof creationStandingModule>()),
  creationOf: async () => ({
    company: 'c-1',
    standing: null,
    awaitingSecondPress: false,
    kept: false,
    confirmedFinished: false,
    mark: null
  })
}));
vi.mock('../adapters/company-records.js', async (real) => ({
  ...(await real<typeof companyRecordsModule>()),
  readCompany: async () => {
    if (kr.waits !== null) await kr.waits;
    return kr.company;
  }
}));
vi.mock('../adapters/company-vaults-read.js', async (real) => ({
  ...(await real<typeof companyVaultsReadModule>()),
  readVaultPublicMoney: async () => ({ amounts: [publicAmount(4_000_000n, 6, 'NIGHT')], unrecognised: 0 }),
  readVaultName: async () => null
}));
vi.mock('../adapters/handover-state.js', async (real) => ({
  ...(await real<typeof handoverStateModule>()),
  readHandover: async () => ({ of: 'held' })
}));
vi.mock('../adapters/vault-private-money.js', async (real) => ({
  ...(await real<typeof vaultPrivateMoneyModule>()),
  readVaultPrivateMoney: async () => ({ of: 'nothing-yet' })
}));
vi.mock('../adapters/vault-rows.js', async (real) => ({
  ...(await real<typeof vaultRowsModule>()),
  readVaultRows: async () => []
}));
vi.mock('../adapters/session.js', async (real) => ({
  ...(await real<typeof sessionModule>()),
  companyNamesFor: async () => new Map()
}));

const { PageView } = await import('../app.js');
const { Shell } = await import('../shell/shell.js');
const { SessionProvider } = await import('../session.js');
const { DEFAULT_PREFERENCES } = await import('../preferences.js');
const { addressOf } = await import('../router.js');
const { VIEWS } = await import('../pages.js');
const { assets } = await import('vaults-core/core/assets.js');

/* The pages the tests open load on demand; loaded here, once, so no test waits on that load. */
await Promise.all([import('../screens/vault.js'), import('../screens/vendors.js'), import('../screens/payroll.js')]);

(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
  observe() {
    return undefined;
  }
  unobserve() {
    return undefined;
  }
  disconnect() {
    return undefined;
  }
};
Element.prototype.scrollIntoView ??= function scrollIntoView() {
  return undefined;
};
Element.prototype.hasPointerCapture ??= function hasPointerCapture() {
  return false;
};
const EN = ENGLISH;
const LANGUAGES = languagesFrom({ './locales/en.json': EN });
const words = (key: string, values: Record<string, string | number> = {}): string =>
  Object.entries(values).reduce((s, [k, v]) => s.replaceAll(`{${k}}`, String(v)), EN[key] ?? key);

const VAULT = 'ab'.repeat(32);
const NIGHT = assets.enabled()[0]!;
const PRIVATE_ADDRESS = privateAddressHere(0x33);
const PUBLIC_ADDRESS = publicAddressHere(0x44);
const SECOND = 'cd'.repeat(32);
const ELSEWHERE = privateAddressHere(0x55);

const vault = (at: string, over: Partial<VaultRow> = {}): VaultRow => ({
  vault: at,
  recordedAt: '2026-09-01T00:00:00.000Z',
  standing: 'held-by-committee',
  adopted: true,
  ...over
});
const vendor = (over: Partial<VendorRow> = {}): VendorRow => ({
  id: 'ven_aa',
  name: 'Vee',
  address: PUBLIC_ADDRESS,
  standing: 'active',
  handedOver: false,
  termsKind: 'one-off',
  asset: null,
  monthly: null,
  paid: 'publicly',
  startedAt: '2026-02-01',
  endDate: null,
  admittedAt: null,
  admitBy: 'fingerprint',
  notPayable: null,
  ...over
});
const vendorsOf = (rows: VendorRow[]): CompanyRecords['vendorsBelief'] => ({
  of: 'read',
  value: { vendors: rows, notBelieved: [], notPayable: [], rows }
});
const company = (over: Partial<CompanyRecords> = {}): Company => ({
  of: 'open',
  id: 'c-1',
  name: 'Northwind',
  signers: [{ id: 's1', name: 'Priya' }],
  approvalsNeeded: { of: 'read', value: 2 },
  proposals: { of: 'read', value: [] },
  runs: { of: 'read', value: [] },
  people: { of: 'read', value: [] },
  vaults: { of: 'read', value: [vault(VAULT)] },
  invitations: { of: 'read', value: [] },
  vendorsBelief: vendorsOf([vendor()]),
  ...over
});

const settle = async () => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 10));
  });
};
/** The company read again under the page, as when another action ends or the wallet gives a key: `now` is what it holds then. */
const readAgain = async (now: Partial<CompanyRecords>) => {
  kr.company = company(now);
  await act(async () => {
    for (const told of kr.released) told('c-1');
  });
  await settle();
};
async function draw(page: 'vault' | 'vendors' | 'payroll') {
  const params: Record<string, string> = page === 'vault' ? { vault: VAULT } : {};
  window.history.replaceState(null, '', addressOf(page, params));
  const session = {
    person: { id: 'u1', name: 'Priya' },
    companies: [{ id: 'c-1', createdAt: '2026-09-01T00:00:00.000Z', signers: 1 }],
    company: 'c-1',
    chooseCompany: vi.fn(),
    viewer: { signedIn: true, view: VIEWS.company, signs: true },
    chooseView: vi.fn(),
    preferences: DEFAULT_PREFERENCES,
    choose: vi.fn(),
    signOut: vi.fn(),
    mac: true,
    companiesChanged: vi.fn(async () => undefined)
  };
  const view = render(
    <KitProvider languages={LANGUAGES} pick="en">
      <SessionProvider session={session}>
        <Shell current={page}>
          <PageView id={page} params={params} />
        </Shell>
      </SessionProvider>
    </KitProvider>
  );
  await untilPageShown(view.container);
  await settle();
}
const q = (sel: string): HTMLElement | null => document.body.querySelector(sel);
const panel = (sel: string): HTMLElement | null => q(`[data-panel] ${sel}`);
const button = (sel: string): HTMLButtonElement | null =>
  document.body.querySelector<HTMLButtonElement>(`[data-panel] ${sel}`);
const input = (sel: string): HTMLInputElement | null =>
  document.body.querySelector<HTMLInputElement>(`[data-panel] ${sel}`);
const press = async (sel: string) => {
  fireEvent.click(q(sel)!);
  await settle();
};
const type = async (sel: string, value: string) => {
  fireEvent.change(panel(sel)!, { target: { value } });
  await settle();
};
/** Chooses, in the select marked `field`, the option that reads `named`. */
const choose = async (field: string, named: string) => {
  fireEvent.pointerDown(panel(`[data-field=${field}]`)!, { button: 0, ctrlKey: false, pointerType: 'mouse' });
  await settle();
  fireEvent.click([...document.body.querySelectorAll('[role=option]')].find((o) => o.textContent === named)!);
  await settle();
};
/** Presses the form's own button, and submits the form as Enter in a field does. */
const pay = async () => {
  if (button('[data-action=raise-one-off]') !== null) await press('[data-panel] [data-action=raise-one-off]');
  if (panel('[data-action=one-off-panel]') !== null) fireEvent.submit(panel('[data-action=one-off-panel]')!);
  await settle();
};
const paid = () => kr.acts.map((a) => ({ vault: a['vault'], payee: a['payee'], vendor: a['vendor'] }));
const vaultNamed = (number: number): string => words('vaults.tile.name', { number });
const stopped = (over: Record<string, unknown> = {}) => ({
  of: 'stopped',
  step: 2,
  steps: 4,
  unconfirmed: 0,
  why: 'step-failed',
  ...over
});

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  kr.acts = [];
  kr.hold = null;
  kr.waits = null;
  kr.user = { id: 'u1' };
  kr.company = company();
  kr.ended = { of: 'done', steps: 5, outcome: { state: 'raised', approvals: 1, needed: 2 } };
  window.sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the vendor chosen in Pay someone, after an address was typed', () => {
  /** An address typed first, then the vendor chosen, then the amount and the reason. */
  const chooseTheVendor = async () => {
    await draw('vault');
    await press('[data-screen=vault] [data-action=pay-someone]');
    await type('[data-field=payee]', ELSEWHERE);
    await choose('payee-choice', 'Vee');
    await type('[data-field=amount]', '7');
    await type('[data-field=reason]', 'March invoice');
  };

  /* RED WHEN: a vendor gone from the list turns into the address typed earlier, or the form does not say so. */
  it('is not swapped for that address when the vendor is gone', async () => {
    await chooseTheVendor();
    await readAgain({ vendorsBelief: vendorsOf([]) });
    await pay();
    expect(paid()).toEqual([]);
    expect(panel('[data-problem=payee-choice]')?.textContent).toBe(words('oneOff.payee.gone', { vendor: 'Vee' }));
    expect(panel('[data-field=payee]')).toBeNull();
  });

  /* RED WHEN: the vendor's address changed under the form is paid with no word. */
  it('is not paid at an address changed since, until the person chooses the vendor again', async () => {
    await chooseTheVendor();
    await readAgain({ vendorsBelief: vendorsOf([vendor({ address: PRIVATE_ADDRESS })]) });
    await pay();
    expect(paid()).toEqual([]);
    expect(panel('[data-problem=payee-choice]')?.textContent).toBe(words('oneOff.payee.changed', { vendor: 'Vee' }));
    /* RED WHEN: the address the vendor no longer has is still shown as the one that would be paid. */
    expect(panel('[data-one-off-vendor-address]')).toBeNull();
    await choose('payee-choice', 'Vee');
    expect(panel('[data-problem=payee-choice]')).toBeNull();
    await press('[data-panel] [data-action=raise-one-off]');
    expect(paid()).toEqual([{ vault: VAULT, payee: PRIVATE_ADDRESS, vendor: 'ven_aa' }]);
  });

  /* RED WHEN: a vendor whose entry now names somebody else is paid with no word. */
  it('is not paid under a name changed since, until the person chooses the vendor again', async () => {
    await chooseTheVendor();
    await readAgain({ vendorsBelief: vendorsOf([vendor({ name: 'Vera' })]) });
    await pay();
    expect(paid()).toEqual([]);
    expect(panel('[data-problem=payee-choice]')?.textContent).toBe(words('oneOff.payee.changed', { vendor: 'Vee' }));
  });

  /* RED WHEN: a list never read leaves the press off, or on and doing nothing, with no word of why. */
  it('is told when no list was ever read, with one press that reads them again', async () => {
    kr.company = company({ vendorsBelief: { of: 'unreadable' } });
    await draw('vault');
    await press('[data-screen=vault] [data-action=pay-someone]');
    kr.company = company({ vendorsBelief: { of: 'unreadable' }, vaults: { of: 'unreadable' } });
    await readAgain({ vendorsBelief: { of: 'unreadable' }, vaults: { of: 'unreadable' } });
    expect(panel('[data-problem=vault]')?.textContent).toBe(EN['chosen.vault.unread']);
    expect(button('[data-action=raise-one-off]')?.disabled).toBe(true);
    expect(document.body.querySelectorAll('[data-panel] [data-action=read-again]')).toHaveLength(1);
  });

  /* RED WHEN: a vendor list that could not be read turns the vendor into the address typed earlier, or is told as the vendor gone. */
  it('waits when the vendor list could not be read, and is the same choice once it is', async () => {
    await chooseTheVendor();
    await readAgain({ vendorsBelief: { of: 'unreadable' } });
    await pay();
    expect(paid()).toEqual([]);
    expect(panel('[data-problem=payee-choice]')?.textContent).toBe(EN['oneOff.payee.unread']);
    await press('[data-panel] [data-action=read-again]');
    expect(paid()).toEqual([]);
    kr.company = company();
    await press('[data-panel] [data-action=read-again]');
    expect(panel('[data-problem=payee-choice]')).toBeNull();
    await press('[data-panel] [data-action=raise-one-off]');
    expect(paid()).toEqual([{ vault: VAULT, payee: PUBLIC_ADDRESS, vendor: 'ven_aa' }]);
  });

  /* RED WHEN: a press made while the company is being read pays the address typed earlier. */
  it('waits while the company is being read', async () => {
    await chooseTheVendor();
    await readAgain({ vendorsBelief: { of: 'unreadable' } });
    let release = (): void => undefined;
    kr.waits = new Promise<void>((r) => {
      release = r;
    });
    kr.company = company();
    await press('[data-panel] [data-action=read-again]');
    await pay();
    expect(paid()).toEqual([]);
    expect(panel('[data-problem=payee-choice]')).toBeNull();
    expect(panel('[data-why-off]')?.textContent).toBe(EN['records.stillReading']);
    release();
    await settle();
    await press('[data-panel] [data-action=raise-one-off]');
    expect(paid()).toEqual([{ vault: VAULT, payee: PUBLIC_ADDRESS, vendor: 'ven_aa' }]);
  });
});

describe('a press beside Pay someone', () => {
  const pressBeside = async () => {
    fireEvent.pointerDown(document.body);
    fireEvent.click(document.body);
    await settle();
  };

  /* RED WHEN: an address typed and hidden by a vendor chosen, or the answer of the wallet, is thrown away by a press beside the panel. */
  it('keeps an address the form has hidden, and an answer until it is closed', async () => {
    await draw('vault');
    await press('[data-screen=vault] [data-action=pay-someone]');
    fireEvent.input(input('[data-field=payee]')!, { target: { value: ELSEWHERE } });
    await choose('payee-choice', 'Vee');
    await pressBeside();
    await choose('payee-choice', EN['oneOff.payee.typed']!);
    expect(input('[data-field=payee]')?.value).toBe(ELSEWHERE);
    await type('[data-field=amount]', '7');
    await type('[data-field=reason]', 'Chairs');
    await press('[data-panel] [data-action=raise-one-off]');
    await pressBeside();
    expect(panel('[data-acted]')).not.toBeNull();
    await press('[data-panel] [data-slot=sheet-close]');
    expect(q('[data-panel]')).toBeNull();
  });

  it('closes it when nothing was typed', async () => {
    await draw('vault');
    await press('[data-screen=vault] [data-action=pay-someone]');
    await pressBeside();
    /* RED WHEN: a form nobody typed in holds the panel open. */
    expect(q('[data-panel]')).toBeNull();
  });
});

describe('the vault a payment comes from', () => {
  const payVee = async (vaults: VaultRow[]) => {
    kr.company = company({ vaults: { of: 'read', value: vaults } });
    await draw('vendors');
    await press('[data-screen=vendors] [data-action=pay-vendor]');
    await type('[data-field=amount]', '7');
    await type('[data-field=reason]', 'March invoice');
  };

  /* RED WHEN: with two vaults and one chosen, the one left when the chosen one goes is paid from with no word. */
  it('is never the one left when the one chosen is gone', async () => {
    await payVee([vault(VAULT), vault(SECOND)]);
    await choose('vault', vaultNamed(1));
    await readAgain({ vaults: { of: 'read', value: [vault(VAULT, { retired: true }), vault(SECOND)] } });
    await pay();
    expect(paid()).toEqual([]);
    expect(panel('[data-problem=vault]')?.textContent).toBe(words('chosen.vault.gone', { vault: vaultNamed(1) }));
    await choose('vault', vaultNamed(2));
    await press('[data-panel] [data-action=raise-one-off]');
    expect(paid()).toEqual([{ vault: SECOND, payee: PUBLIC_ADDRESS, vendor: 'ven_aa' }]);
  });

  /* RED WHEN: the company's one vault, filled in for the person, is replaced by another before any press. */
  it('is never another filled in for the one the form was opened with', async () => {
    await payVee([vault(VAULT)]);
    await readAgain({ vaults: { of: 'read', value: [vault(SECOND)] } });
    await pay();
    expect(paid()).toEqual([]);
    expect(panel('[data-problem=vault]')?.textContent).toBe(words('chosen.vault.gone', { vault: vaultNamed(1) }));
  });

  /* RED WHEN: a payment opened from a vault's own page goes on from it once it can no longer pay out, or cannot be moved to another. */
  it('is asked for when the form was opened from a vault that can no longer pay out', async () => {
    await draw('vault');
    await press('[data-screen=vault] [data-action=pay-someone]');
    expect(panel('[data-one-off-from]')).not.toBeNull();
    await type('[data-field=payee]', ELSEWHERE);
    await type('[data-field=amount]', '7');
    await type('[data-field=reason]', 'Chairs');
    await readAgain({ vaults: { of: 'read', value: [vault(VAULT, { retired: true }), vault(SECOND)] } });
    await pay();
    expect(paid()).toEqual([]);
    expect(panel('[data-problem=vault]')?.textContent).toBe(words('chosen.vault.gone', { vault: vaultNamed(1) }));
    await choose('vault', vaultNamed(2));
    await press('[data-panel] [data-action=raise-one-off]');
    expect(paid()).toEqual([{ vault: SECOND, payee: ELSEWHERE, vendor: undefined }]);
  });

  /* RED WHEN: vaults that could not be read are told as the vault gone, or paid from. */
  it('waits when the vaults could not be read', async () => {
    await payVee([vault(VAULT)]);
    await readAgain({ vaults: { of: 'unreadable' } });
    await pay();
    expect(paid()).toEqual([]);
    expect(panel('[data-problem=vault]')?.textContent).toBe(EN['chosen.vault.unread']);
  });
});

describe('the currency of a payment', () => {
  /* RED WHEN: a currency that can no longer be paid in is swapped for another. */
  it('is never swapped for another when it goes from the list', async () => {
    const [first, second] = [NIGHT, { ...NIGHT, code: 'ee'.repeat(32), symbol: 'OTHER', name: 'Other' }];
    const enabled = vi.spyOn(assets, 'enabled').mockReturnValue([first, second]);
    await draw('vault');
    await press('[data-screen=vault] [data-action=pay-someone]');
    await type('[data-field=payee]', ELSEWHERE);
    await choose('currency', 'OTHER');
    await type('[data-field=amount]', '7');
    await type('[data-field=reason]', 'Chairs');
    enabled.mockReturnValue([first]);
    await readAgain({});
    await pay();
    expect(paid()).toEqual([]);
    expect(panel('[data-problem=currency]')?.textContent).toBe(EN['oneOff.problem.no-asset']);
  });
});

describe('a payment opened for a currency', () => {
  /* RED WHEN: Send beside money the form cannot pay in opens it in another currency with no word. */
  it('is never opened in another when that one cannot be paid in', async () => {
    const other = { ...NIGHT, code: 'ee'.repeat(32), symbol: 'OTHER', name: 'Other' };
    vi.spyOn(assets, 'enabled').mockReturnValue([other]);
    await draw('vault');
    await press('[data-screen=vault] [data-action=send]');
    expect(panel('[data-problem=currency]')?.textContent).toBe(EN['oneOff.problem.no-asset']);
    await type('[data-field=payee]', ELSEWHERE);
    await type('[data-field=amount]', '7');
    await type('[data-field=reason]', 'Chairs');
    await pay();
    expect(paid()).toEqual([]);
  });
});

describe('a payment that may already have been sent', () => {
  const payElsewhere = async () => {
    await draw('vault');
    await press('[data-screen=vault] [data-action=pay-someone]');
    await type('[data-field=payee]', ELSEWHERE);
    await type('[data-field=amount]', '7');
    await type('[data-field=reason]', 'Chairs');
    await press('[data-panel] [data-action=raise-one-off]');
  };

  /* RED WHEN: after a stop that may have sent the payment, this form can ask the wallet for it a second time. */
  it.each([
    ['the wallet handed transactions over', stopped({ unconfirmed: 1 })],
    [
      'the wallet says it may be sent',
      stopped({ why: 'check-failed', refused: 'act.one-off-payment.why.raise-may-be-sent' })
    ]
  ])('has no press to pay when %s', async (_when, ended) => {
    kr.ended = ended;
    await payElsewhere();
    expect(kr.acts).toHaveLength(1);
    await pay();
    expect(kr.acts).toHaveLength(1);
    expect(button('[data-action=raise-one-off]')).toBeNull();
    expect(panel('[data-may-be-sent]')?.textContent).toContain(EN['oneOff.maybeSent']);
    expect(panel('[data-action=go-proposals]')?.getAttribute('href')).toBe(addressOf('proposals'));
  });

  /* RED WHEN: starting another payment keeps what the first one held, or does not say the first may still be paid. */
  it('is started again only as another payment, from an empty form', async () => {
    kr.ended = stopped({ unconfirmed: 1 });
    await payElsewhere();
    expect(panel('[data-may-be-sent]')?.textContent).toContain(EN['oneOff.another.note']);
    await press('[data-panel] [data-action=another-payment]');
    for (const field of ['payee', 'amount', 'reason']) expect(input(`[data-field=${field}]`)?.value, field).toBe('');
    expect(button('[data-action=raise-one-off]')).not.toBeNull();
    expect(kr.acts).toHaveLength(1);
  });

  /* RED WHEN: a stop that certainly sent nothing keeps the press away. */
  it('gives the press back when nothing was sent', async () => {
    kr.ended = stopped({ why: 'declined' });
    await payElsewhere();
    expect(panel('[data-may-be-sent]')).toBeNull();
    await press('[data-panel] [data-action=raise-one-off]');
    expect(kr.acts).toHaveLength(2);
  });

  /* RED WHEN: what the form shows of a payment under way follows the records read again, and not what was sent. */
  it('shows the payment as it was sent while the wallet works and after', async () => {
    let release = (): void => undefined;
    kr.hold = new Promise<void>((r) => {
      release = r;
    });
    kr.ended = stopped({ unconfirmed: 1 });
    await draw('vault');
    await press('[data-screen=vault] [data-action=pay-someone]');
    await choose('payee-choice', 'Vee');
    await type('[data-field=amount]', '7');
    await type('[data-field=reason]', 'March invoice');
    await press('[data-panel] [data-action=raise-one-off]');
    await readAgain({ vendorsBelief: vendorsOf([vendor({ address: PRIVATE_ADDRESS })]) });
    const shown = () => [panel('[data-one-off-vendor-address]')?.textContent, panel('[data-problem]')?.textContent];
    const asSent = [words('oneOff.vendor.address', { address: PUBLIC_ADDRESS }), undefined];
    expect(shown()).toEqual(asSent);
    release();
    await settle();
    expect(shown()).toEqual(asSent);
    /* RED WHEN: a person who does not see the screen is not brought to the word that it may have been sent. */
    expect(document.activeElement?.textContent).toBe(EN['oneOff.maybeSent']);
  });
});

describe('the vault of a new run', () => {
  const two = { vaults: { of: 'read', value: [vault(VAULT), vault(SECOND)] } } as const;
  const openNewRun = async (over: Partial<CompanyRecords>) => {
    kr.company = company(over);
    await draw('payroll');
    await press('[data-screen=payroll] [data-action=new-run]');
    await press('[data-panel] [data-token]');
  };
  const raise = async () => {
    await press('[data-panel] [data-action=raise-run]');
    fireEvent.submit(panel('[data-action=raise-run-panel]')!);
    await settle();
  };
  const chosen = () =>
    [...document.body.querySelectorAll('[data-panel] [data-field=vault] [data-vault]')]
      .filter((v) => v.getAttribute('aria-checked') === 'true')
      .map((v) => v.getAttribute('data-vault'));

  /* RED WHEN: a run is raised from a vault nobody chose. */
  it('is chosen by the person when the company has several', async () => {
    await openNewRun(two);
    expect(chosen()).toEqual([]);
    await raise();
    expect(kr.acts).toEqual([]);
    expect(panel('[data-why-off]')?.textContent).toBe(EN['oneOff.problem.no-vault']);
    await press(`[data-panel] [data-vault="${SECOND}"]`);
    await raise();
    expect(kr.acts.map((a) => a['vault'])).toEqual([SECOND]);
  });

  /* RED WHEN: the vault chosen for a run goes and another is taken in its place. */
  it('is never the one left when the one chosen is gone', async () => {
    await openNewRun(two);
    await press(`[data-panel] [data-vault="${SECOND}"]`);
    await readAgain({ vaults: { of: 'read', value: [vault(VAULT)] } });
    expect(chosen()).toEqual([]);
    await raise();
    expect(kr.acts).toEqual([]);
    expect(panel('[data-problem=vault]')?.textContent).toBe(words('chosen.vault.gone', { vault: vaultNamed(2) }));
  });

  /* RED WHEN: a company's one vault has to be chosen, or is replaced by another later. */
  it('is the one vault a company has', async () => {
    await openNewRun({});
    expect(chosen()).toEqual([VAULT]);
    await readAgain({ vaults: { of: 'read', value: [vault(SECOND)] } });
    expect(chosen()).toEqual([]);
  });

  /* RED WHEN: a press beside the panel throws away a vault or a currency the person chose for a run. */
  it('is kept, with the rest of the form, on a press beside the panel', async () => {
    await openNewRun(two);
    await press(`[data-panel] [data-vault="${SECOND}"]`);
    fireEvent.pointerDown(document.body);
    fireEvent.click(document.body);
    await settle();
    expect(chosen()).toEqual([SECOND]);
  });
});
