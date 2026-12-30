// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { KitProvider, languagesFrom, publicAmount } from 'vaults-ui';
import type * as keyringModule from 'vaults-web-shared/keyring.js';
import type * as serviceTransportModule from 'vaults-web-shared/service-transport.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ProverSaid } from '../adapters/company-prover.js';
import type * as companyRecordsModule from '../adapters/company-records.js';
import type { ProposalRow, RunLeg, RunRow } from '../adapters/company-rows.js';
import type * as companyVaultsReadModule from '../adapters/company-vaults-read.js';
import type * as filingJudgeModule from '../adapters/filing-judge.js';
import type * as sessionModule from '../adapters/session.js';
import { privateAddressHere, publicAddressHere } from '../addresses-here.test-support.js';
import { ENGLISH } from '../english.test-support.js';
import { VIEWS } from '../pages.js';
import { DEFAULT_PREFERENCES } from '../preferences.js';

const LABEL = `co_${'c1'.repeat(32)}`;
const VAULT = 'ab'.repeat(32);
const AT = 'https://prover.example.com';
// Each press that can pay while a proving service is in force, over the real adapters and wallet wrapper, the wallet and
// the records stood in: the line, the box, what is sent, and what an end that may still be paid says.
vi.hoisted(() => {
  vi.stubEnv('VITE_WALLET_ORIGIN', 'http://wallet.localhost:5180');
});
const kr = vi.hoisted(() => ({
  acts: [] as Record<string, string>[],
  ended: { of: 'done', steps: 1 } as unknown,
  company: null as unknown,
  reads: 0
}));
vi.mock('../adapters/filing-judge.js', async (real) => ({ ...(await real<typeof filingJudgeModule>()) }));
vi.mock('vaults-web-shared/keyring.js', async (real) => ({
  ...(await real<typeof keyringModule>()),
  currentUser: () => ({ id: 'u1' }),
  forgetLocally: () => undefined,
  resumeSession: async () => null,
  actOnACompanyInTheWallet: async (intent: Record<string, string>) => {
    kr.acts.push(intent);
    return kr.ended;
  }
}));
vi.mock('vaults-web-shared/service-transport.js', async (real) =>
  (await import('../adapters/service-in-memory.test-support.js')).withTheView({
    ...(await real<typeof serviceTransportModule>()),
    api: async () => ({ companyLabel: LABEL, contractAddress: 'c0'.repeat(32) })
  })
);
vi.mock('../adapters/company-records.js', async (real) => ({
  ...(await real<typeof companyRecordsModule>()),
  readCompany: async () => {
    kr.reads += 1;
    return kr.company;
  }
}));
vi.mock('../adapters/company-vaults-read.js', async (real) => ({
  ...(await real<typeof companyVaultsReadModule>()),
  readVaultName: async () => null
}));
vi.mock('../adapters/session.js', async (real) => ({
  ...(await real<typeof sessionModule>()),
  companyNamesFor: async () => new Map()
}));

const { PayRun } = await import('./pay-run.js');
const { Approve } = await import('./approve.js');
const { OneOffPayment } = await import('./one-off.js');
const { SessionProvider } = await import('../session.js');
const { PanelProvider, RightPanel } = await import('../shell/right-panel.js');
const { CompanyRecordsProvider } = await import('../records/company-records.js');
const { assets } = await import('vaults-core/core/assets.js');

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
const words = (key: string, values: Record<string, string | number> = {}): string => {
  const count = values['count'];
  const form = count === undefined ? EN[key] : (EN[`${key}_${count === 1 ? 'one' : 'other'}`] ?? EN[key]);
  return Object.entries(values).reduce((s, [k, v]) => s.replaceAll(`{${k}}`, String(v)), form ?? key);
};

const AT_ = AT;
const NIGHT = assets.enabled()[0]!;
const SEAT = 'ab12cd34'.padEnd(64, '0');
const ADDRESS = publicAddressHere(0x44);
const OWN = { prover: 'own', at: AT_ } as const;
const served = (over: Partial<ProverSaid> = {}): ProverSaid => ({
  inForce: { choice: OWN, seat: SEAT },
  notUsed: null,
  waiting: null,
  unread: null,
  mayFile: true,
  you: null,
  mayChoose: false,
  before: async () => ({ servedBefore: [], earlierUnread: false }),
  ...over
});
const DEVICE = served({ inForce: null });
const LEG: RunLeg = {
  code: `${NIGHT.code}:shielded`,
  asset: NIGHT.code,
  symbol: 'NIGHT',
  paid: 'privately',
  vault: VAULT,
  payees: 1,
  proposal: 'prop_0001',
  form: 'shielded',
  list: 'employees',
  people: 1,
  total: 5_000_000n,
  pays: [{ name: 'Ana', address: ADDRESS, amount: publicAmount(5_000_000n, 6, 'NIGHT') }]
};
const RUN: RunRow = { id: 'run_1', period: '2026-10', payees: [], currencies: [], legs: [], unrecognised: 0 };
const ROW: ProposalRow = {
  id: 'prop_0001',
  kind: 'transfer',
  status: 'open',
  raisedBy: 'Sam',
  approvals: 1,
  needed: 2,
  raisedAt: '2026-10-21T00:00:00.000Z',
  pays: null,
  asks: { vault: VAULT, token: NIGHT.code, amount: '2500000', payee: ADDRESS, reason: 'Invoice 118' }
};
const company = (prover: ProverSaid | undefined) => ({
  of: 'open',
  id: 'c-1',
  name: 'Northwind',
  signers: [],
  approvalsNeeded: { of: 'read', value: 2 },
  proposals: { of: 'read', value: [ROW] },
  runs: { of: 'read', value: [] },
  people: { of: 'read', value: [] },
  invitations: { of: 'read', value: [] },
  vaults: { of: 'read', value: [{ vault: VAULT, recordedAt: null, standing: 'held-by-committee', adopted: true }] },
  vendorsBelief: {
    of: 'read',
    value: {
      vendors: [],
      notBelieved: [],
      notPayable: [],
      rows: [{ id: 'ven_aa', name: 'Vee', address: ADDRESS, standing: 'active', notPayable: null }]
    }
  },
  prover
});
const session = () => ({
  person: { id: 'u1', name: 'Priya' },
  companies: [],
  company: 'c-1',
  chooseCompany: vi.fn(),
  viewer: { signedIn: true, view: VIEWS.company, signs: true },
  chooseView: vi.fn(),
  preferences: DEFAULT_PREFERENCES,
  choose: vi.fn(),
  signOut: vi.fn(),
  mac: true,
  companiesChanged: vi.fn(async () => undefined)
});
const settle = async () => {
  for (let i = 0; i < 4; i += 1)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
};
const draw = async (prover: ProverSaid | undefined, screen: ReactElement) => {
  kr.company = company(prover);
  render(
    <KitProvider languages={LANGUAGES} pick="en">
      <SessionProvider session={session()}>
        <CompanyRecordsProvider>
          <PanelProvider>
            {screen}
            <RightPanel />
          </PanelProvider>
        </CompanyRecordsProvider>
      </SessionProvider>
    </KitProvider>
  );
  await settle();
};
const at = (selector: string): HTMLElement | null => document.querySelector<HTMLElement>(selector);
const text = (): string => document.body.textContent ?? '';
const press = async (selector: string): Promise<void> => {
  fireEvent.click(at(selector)!);
  await settle();
};
const fill = (field: string, value: string): void => {
  fireEvent.change(at(`[data-field="${field}"]`)!, { target: { value } });
};
const line = (form: 'private' | 'public'): string =>
  words(`proving.line.${form}`, { service: words('proving.service.own', { at: AT }) });

/* The three presses that can pay, each with what is filled in and pressed. */
const PRESSES = [
  {
    name: 'a run',
    screen: <PayRun run={RUN} leg={LEG} vaultName="Payroll" />,
    pay: () => press('[data-action="pay-run"]'),
    form: 'private' as const
  },
  {
    name: 'an approval that pays, in its panel',
    screen: <Approve row={ROW} inPanel />,
    pay: () => press('[data-action="approve"]'),
    form: 'public' as const
  },
  {
    name: 'a single payment',
    screen: <OneOffPayment vault={VAULT} vendor="ven_aa" />,
    pay: async () => {
      fill('amount', '1');
      fill('reason', 'Invoice 9');
      await press('[data-action="raise-one-off"]');
    },
    form: 'public' as const,
    typed: true
  }
];

beforeEach(() => {
  kr.acts.length = 0;
  kr.ended = { of: 'done', steps: 1 };
});
afterEach(cleanup);

describe.each(PRESSES)('$name while a service is in force', ({ screen, pay, form, typed }) => {
  const shown = async (prover: ProverSaid | undefined) => {
    await draw(prover, screen);
    /* The single payment says how it pays only once its amount gives it a form. */
    if (typed) fill('amount', '1');
    await settle();
  };

  /* RED WHEN: the line says what another form's service would see, or is missing. */
  it('says what the service sees of this payment', async () => {
    await shown(served());
    expect(at('[data-proving-line]')?.textContent).toBe(line(form));
    expect(at('[data-field="on-device"]')?.getAttribute('aria-checked')).toBe('false');
  });

  /* RED WHEN: the box sends nothing, or a press with it off names the device. */
  it('sends the device only with the box ticked', async () => {
    await shown(served());
    await pay();
    expect(kr.acts).toHaveLength(1);
    expect(kr.acts[0]).not.toHaveProperty('provedOn');
    cleanup();
    kr.acts.length = 0;
    await shown(served());
    await press('[data-field="on-device"]');
    expect(at('[data-proving-line]')).toBeNull();
    await pay();
    expect(kr.acts).toEqual([expect.objectContaining({ provedOn: 'device' })]);
  });

  it('says nothing where the device proves, and says so where the choice was not read', async () => {
    await shown(DEVICE);
    expect(at('[data-proving]')).toBeNull();
    cleanup();
    await shown(served({ inForce: null, unread: 'held back' }));
    expect(text()).toContain(words('proving.line.unread'));
    expect(at('[data-field="on-device"]')).toBeNull();
  });

  /* RED WHEN: the page says this device proves and lets the wallet find a server, or names one before any read. */
  it('sends the device where it says so, and nothing while the choice is read', async () => {
    await shown(served({ inForce: null, unread: 'held back' }));
    await pay();
    expect(kr.acts).toEqual([expect.objectContaining({ provedOn: 'device' })]);
    cleanup();
    kr.acts.length = 0;
    await shown(undefined);
    await pay();
    expect(kr.acts).toHaveLength(1);
    expect(kr.acts[0]).not.toHaveProperty('provedOn');
  });

  /* RED WHEN: what the wallet tells of a service holding the payment is not said, or is said where it tells nothing. */
  it('warns of paying twice where the wallet tells that a service holds the payment', async () => {
    const stopped = { of: 'stopped', step: 1, steps: 3, unconfirmed: 0, why: 'step-failed' };
    kr.ended = { ...stopped, outcome: { heldByAService: 1 } };
    /* Told even where the page read no service: the wallet reads the choice for itself. */
    await shown(DEVICE);
    await pay();
    expect(text()).toContain(words('proving.sent'));
    cleanup();
    kr.ended = { ...stopped, unconfirmed: 1, outcome: { heldByAService: 0 } };
    await shown(served());
    await pay();
    expect(text()).not.toContain(words('proving.sent'));
  });
});

describe('a payment that ends done while a service holds it', () => {
  /* RED WHEN: an act that ends with somebody owed says nothing of the service, or one seen landed warns of it. */
  it.each([
    [{ state: 'partly', paid: 0, owed: 1, unseen: 0, heldByAService: 1 }, true],
    [{ state: 'partly', paid: 0, owed: 1, unseen: 0 }, false],
    [{ state: 'paid', paid: 1, owed: 0, unseen: 0, heldByAService: 0 }, false]
  ])('warns as the wallet tells it (%#)', async (outcome, warns) => {
    kr.ended = { of: 'done', steps: 3, outcome };
    await draw(served(), <PayRun run={RUN} leg={LEG} vaultName="Payroll" />);
    await press('[data-action="pay-run"]');
    expect(text().includes(words('proving.sent'))).toBe(warns);
  });
});

describe('an approval that pays, on a list', () => {
  /* RED WHEN: a press that can pay under a service asks the wallet from a list row, before anything said what it sees. */
  it('opens its panel first, and asks the wallet only from there', async () => {
    await draw(served(), <Approve row={ROW} size="sm" />);
    await press('[data-action="approve"]');
    expect(kr.acts).toEqual([]);
    expect(at('[data-action="approve-pay-panel"]')).not.toBeNull();
    expect(at('[data-panel] [data-proving-line]')?.textContent).toBe(line('public'));
  });

  /* RED WHEN: two such rows open panels that read the same, or the press that may pay does not say it may. */
  it('says who is paid, how much, from which vault, and that the approval may pay', async () => {
    await draw(served(), <Approve row={ROW} size="sm" />);
    await press('[data-action="approve"]');
    const panel = at('[data-action="approve-pay-panel"]')!;
    expect(panel.querySelector('[data-fact="payee"]')?.textContent).toBe(words('oneOff.pay.payee', { payee: ADDRESS }));
    expect(panel.querySelector('[data-fact="amount"]')?.textContent).toContain('2.5');
    expect(panel.querySelector('[data-fact="vault"]')?.textContent).toBe(
      words('oneOff.from', { vault: words('vaults.tile.name', { number: 1 }) })
    );
    expect(text()).toContain(words('proposal.act.alsoPays'));
  });

  /* RED WHEN: a private payment's approval says nothing of the vault's secret. */
  it("names the vault's secret for a private payment", async () => {
    const hidden = { ...ROW, asks: { ...ROW.asks, payee: privateAddressHere(0x45) } };
    await draw(served(), <Approve row={hidden} size="sm" />);
    await press('[data-action="approve"]');
    expect(at('[data-panel] [data-proving-line]')?.textContent).toBe(line('private'));
  });

  /* RED WHEN: the line stays beside a payment already handed over, as if it were still to be chosen. */
  it('takes the line away once a single payment may be sent', async () => {
    kr.ended = { of: 'stopped', step: 1, steps: 3, unconfirmed: 1, why: 'step-failed' };
    await draw(served(), <OneOffPayment vault={VAULT} vendor="ven_aa" />);
    fill('amount', '1');
    fill('reason', 'Invoice 9');
    await press('[data-action="raise-one-off"]');
    expect(at('[data-may-be-sent]')).not.toBeNull();
    expect(at('[data-proving]')).toBeNull();
  });

  it('asks the wallet at once where the device proves', async () => {
    await draw(DEVICE, <Approve row={ROW} size="sm" />);
    await press('[data-action="approve"]');
    expect(kr.acts).toHaveLength(1);
  });
});
