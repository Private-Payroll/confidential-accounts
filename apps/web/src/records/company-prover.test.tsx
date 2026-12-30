// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { KitProvider, languagesFrom } from 'vaults-ui';
import type * as keyringModule from 'vaults-web-shared/keyring.js';
import type * as serviceTransportModule from 'vaults-web-shared/service-transport.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ProverSaid } from '../adapters/company-prover.js';
import type * as companyRecordsModule from '../adapters/company-records.js';
import type * as companyVaultsReadModule from '../adapters/company-vaults-read.js';
import type * as filingJudgeModule from '../adapters/filing-judge.js';
import type * as sessionModule from '../adapters/session.js';
import { ENGLISH } from '../english.test-support.js';
import { untilPageShown } from '../page-shown.test-support.js';
import { VIEWS } from '../pages.js';
import { DEFAULT_PREFERENCES } from '../preferences.js';

const LABEL = `co_${'c1'.repeat(32)}`;
const VAULT = 'ab'.repeat(32);
const RETIRED = 'cd'.repeat(32);
const AT = 'https://prover.example.com';
// Where payments are proved, over the real adapter and wallet wrapper, the wallet and the records stood in: what Settings
// and Home say in each state, what each press asks, and the words after each answer.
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

const { CompanyProverSection } = await import('./company-prover.js');
const { MINUTES_FOR_ONE_CALL } = await import('../adapters/company-prover.js');
const { Home } = await import('../screens/home.js');
const { SessionProvider } = await import('../session.js');
const { PanelProvider, RightPanel } = await import('../shell/right-panel.js');
const { CompanyRecordsProvider } = await import('./company-records.js');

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

const SEAT = 'ab12cd34'.padEnd(64, '0');
const OWN = { prover: 'own', at: AT } as const;
const NOTHING_BEFORE = { servedBefore: [], earlierUnread: false };
const said = (over: Partial<ProverSaid> = {}): ProverSaid => ({
  inForce: null,
  notUsed: null,
  waiting: null,
  unread: null,
  mayFile: true,
  you: null,
  mayChoose: true,
  before: async () => NOTHING_BEFORE,
  ...over
});
const unreadable = { of: 'unreadable' } as const;
const company = (prover: ProverSaid) => ({
  of: 'open',
  id: 'c-1',
  name: 'Northwind',
  signers: [],
  approvalsNeeded: { of: 'read', value: 2 },
  approvalsForSigners: { of: 'read', value: { count: 2, seated: 3 } },
  proposals: unreadable,
  runs: unreadable,
  people: unreadable,
  invitations: unreadable,
  vaults: {
    of: 'read',
    value: [
      { vault: VAULT, recordedAt: null, standing: 'ready', adopted: true },
      { vault: RETIRED, recordedAt: null, standing: 'ready', retired: true }
    ]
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
const draw = async (prover: ProverSaid, screen = <CompanyProverSection />, over: object = {}) => {
  kr.company = { ...company(prover), ...over };
  const view = render(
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
  return view.container;
};
const at = (selector: string): HTMLElement | null => document.querySelector<HTMLElement>(selector);
const text = (): string => document.body.textContent ?? '';
const press = async (selector: string): Promise<void> => {
  fireEvent.click(at(selector)!);
  await settle();
};
const openChange = () => press('[data-action="change-prover"]');
const choose = (pick: string) => press(`[data-choice="${pick}"]`);
const type = async (value: string): Promise<void> => {
  fireEvent.change(at('[data-field="prover-address"]')!, { target: { value } });
  await settle();
};
const submit = () => ({ disabled: at('[data-action="choose-prover"]')!.hasAttribute('disabled') });
const WIRE = { record: 'c-1', company: LABEL, account: 'c0'.repeat(32) };

beforeEach(() => {
  kr.acts.length = 0;
  kr.ended = { of: 'done', steps: 1 };
});
afterEach(cleanup);

describe('the section saying where payments are proved', () => {
  /* RED WHEN: a state of the choice is said as another, or not said. */
  it('says a company that never chose proves on the device of who pays', async () => {
    await draw(said());
    expect(text()).toContain(words('service.prover.inForce.device'));
    expect(text()).toContain(words('service.prover.unchosen'));
  });

  it("says the company's own server, and that the person chose it", async () => {
    await draw(said({ inForce: { choice: OWN, seat: SEAT }, you: SEAT }));
    expect(text()).toContain(words('service.prover.inForce.own', { at: AT }));
    expect(text()).toContain(words('proving.chosenByYou'));
  });

  it('says who else chose, what waits and what is not used', async () => {
    await draw(
      said({
        inForce: { choice: { prover: 'device' }, seat: SEAT },
        waiting: { choice: OWN, seat: SEAT, digest: '00', until: 1 }
      })
    );
    expect(text()).toContain(words('proving.chosenBy', { seat: SEAT.slice(0, 8) }));
    expect(text()).toContain(words('service.prover.waiting.service'));
    cleanup();
    /* A first choice still waiting: nobody is told that no admin has chosen. */
    await draw(said({ waiting: { choice: OWN, seat: SEAT, digest: '00', until: 1 } }));
    expect(at('[data-prover-unchosen]')).toBeNull();
    cleanup();
    await draw(said({ notUsed: { choice: OWN, seat: SEAT, why: 'recorded-too-late' } }));
    expect(text()).toContain(words('service.prover.notUsed.late'));
    expect(text()).not.toContain(words('service.prover.unchosen'));
  });

  it('says a choice that could not be read, and nothing as in force', async () => {
    await draw(said({ unread: 'held back' }));
    expect(text()).toContain(words('service.prover.unread'));
    expect(at('[data-prover-in-force]')).toBeNull();
  });

  /* RED WHEN: a signer who is no admin is offered a change, or an admin is not. */
  it('offers Change to an admin alone', async () => {
    await draw(said());
    expect(at('[data-action="change-prover"]')).not.toBeNull();
    expect(at('[data-prover-admin-only]')).toBeNull();
    cleanup();
    await draw(said({ mayChoose: false }));
    expect(at('[data-action="change-prover"]')).toBeNull();
    expect(text()).toContain(words('service.prover.adminOnly'));
  });

  /* RED WHEN: Change is offered where the choice was not read, or an unread directory is said to mean no admin. */
  it('offers no change where the choice or the directory was not read', async () => {
    await draw(said({ unread: 'held back', mayFile: false }));
    expect(at('[data-action="change-prover"]')).toBeNull();
    cleanup();
    await draw(said({ mayChoose: null }));
    expect(at('[data-action="change-prover"]')).toBeNull();
    expect(at('[data-prover-admin-only]')).toBeNull();
  });
});

describe('the panel that changes it', () => {
  /* RED WHEN: the hosted service with no address can be picked, or a choice loses the lines under it. */
  it("lists three places, four lines under each, and Midnight's cannot be picked", async () => {
    await draw(said());
    await openChange();
    expect(document.querySelectorAll('[data-prover-lines]')).toHaveLength(3);
    expect(document.querySelectorAll('[data-prover-lines] p')).toHaveLength(12);
    expect(at('[data-choice="midnight"]')!.hasAttribute('disabled')).toBe(true);
    expect(text()).toContain(words('service.prover.form.hosted', { name: 'Midnight' }));
  });

  /* RED WHEN: the press is offered for what is already in force, or an address that is no server's reaches the wallet. */
  it('keeps the press off until something differs, and refuses a bad address before the wallet', async () => {
    await draw(said({ inForce: { choice: OWN, seat: SEAT } }));
    await openChange();
    expect(submit().disabled).toBe(true);
    expect(text()).toContain(words('service.prover.press.same'));
    await type('');
    expect(text()).toContain(words('service.prover.press.noAddress'));
    await type('http://nowhere/path');
    await press('[data-action="choose-prover"]');
    expect(text()).toContain(words('service.prover.address.wrong'));
    expect(kr.acts).toEqual([]);
  });

  /* RED WHEN: the panel compares with what is in force, so a waiting service cannot be turned off again. */
  it('lets this device be chosen while a service waits', async () => {
    const waiting = { choice: OWN, seat: SEAT, digest: '00', until: Date.now() + 60_000 };
    await draw(said({ inForce: { choice: { prover: 'device' }, seat: SEAT }, waiting }));
    await openChange();
    await choose('device');
    expect(submit().disabled).toBe(false);
  });

  /* RED WHEN: a choice not read, or a service that waited too long, is taken as already chosen. */
  it('lets this device be chosen over an unread choice, and a lapsed service again', async () => {
    await draw(said({ unread: 'held back' }));
    await openChange();
    expect(submit().disabled).toBe(false);
    cleanup();
    const waited = { choice: OWN, seat: SEAT, digest: '00', until: Date.now() - 1 };
    await draw(said({ waiting: waited }));
    await openChange();
    expect(submit().disabled).toBe(false);
    cleanup();
    await draw(said({ waiting: { ...waited, until: Date.now() + 60_000 } }));
    await openChange();
    expect(submit().disabled).toBe(true);
  });

  /* RED WHEN: the address is drawn away from its own choice, or the press scrolls away with the list. */
  it('puts the address inside its own choice and the press outside the list', async () => {
    await draw(said());
    await openChange();
    await choose('own');
    const field = at('[data-field="prover-address"]')!.closest('[data-slot="field-content"]');
    expect(field?.querySelector('[data-prover-lines]')).not.toBeNull();
    const form = at('[data-action="change-prover-panel"]')!;
    const button = at('[data-action="choose-prover"]')!;
    expect(form.contains(button)).toBe(false);
    expect(button.getAttribute('form')).toBe(form.id);
  });

  /* RED WHEN: the wallet is asked for another choice than the one picked, or an end is said as another. */
  it('sends the choice exactly and says it was recorded', async () => {
    kr.ended = { of: 'done', steps: 1, outcome: { state: 'in-force' } };
    await draw(said());
    await openChange();
    await choose('own');
    await type(AT);
    await press('[data-action="choose-prover"]');
    expect(kr.acts).toEqual([{ name: 'choose-company-prover', ...WIRE, prover: 'own', at: AT }]);
    expect(text()).toContain(words('service.prover.done.inForce'));
  });

  it.each([
    [
      { of: 'stopped', step: 3, steps: 5, unconfirmed: 0, why: 'step-failed', outcome: { state: 'not-recorded' } },
      'done.notRecorded'
    ],
    [
      {
        of: 'stopped',
        step: 3,
        steps: 5,
        unconfirmed: 0,
        why: 'refused',
        refused: 'act.choose-company-prover.why.filed-meanwhile'
      },
      'why.anotherFirst'
    ],
    [
      {
        of: 'stopped',
        step: 3,
        steps: 5,
        unconfirmed: 0,
        why: 'refused',
        refused: 'act.choose-company-prover.why.not-answering'
      },
      'why.notAnswering'
    ],
    [
      {
        of: 'stopped',
        step: 3,
        steps: 5,
        unconfirmed: 0,
        why: 'refused',
        refused: 'act.choose-company-prover.why.role-may-not-file'
      },
      'why.notAdmin'
    ],
    [{ of: 'stopped', step: 3, steps: 5, unconfirmed: 0, why: 'stopped' }, 'why.stopped']
  ])('says each end of the press (%#)', async (ended, key) => {
    kr.ended = ended;
    await draw(said({ inForce: { choice: OWN, seat: SEAT } }));
    await openChange();
    await choose('device');
    await press('[data-action="choose-prover"]');
    expect(kr.acts).toEqual([{ name: 'choose-company-prover', ...WIRE, prover: 'device' }]);
    expect(text()).toContain(words(`service.prover.${key}`));
  });
});

describe('after a service is turned off', () => {
  const OFF = { inForce: { choice: { prover: 'device' }, seat: SEAT } } as const;
  const BEFORE = async () => ({ servedBefore: [OWN], earlierUnread: false });
  const openSecret = async () => {
    await draw(said({ ...OFF, before: BEFORE }));
    await press('[data-action="give-new-secret"]');
  };

  /* RED WHEN: what an old service may still read is not said, whether this device or another service proves now. */
  it('says what each service used before may still read, also while another is in force', async () => {
    await draw(said({ ...OFF, before: BEFORE }));
    expect(text()).toContain(words('service.prover.before', { service: words('proving.service.own', { at: AT }) }));
    cleanup();
    await draw(said({ inForce: { choice: { prover: 'hosted', id: 'midnight' }, seat: SEAT }, before: BEFORE }));
    expect(at('[data-action="give-new-secret"]')).not.toBeNull();
  });

  /* RED WHEN: earlier choices that could not be read are left unsaid. */
  it('says that some earlier choices could not be read', async () => {
    await draw(said({ ...OFF, before: async () => ({ servedBefore: [], earlierUnread: true }) }));
    expect(text()).toContain(words('service.prover.before.unread'));
  });

  /* RED WHEN: the numbers are not the company's own, or the new secret is asked for another vault or without `asked`. */
  it('says what a new secret takes and asks for it for one vault', async () => {
    kr.ended = {
      of: 'done',
      steps: 1,
      outcome: {
        state: 'done',
        vaultsRotated: 1,
        vaultsAwaiting: 0,
        vaultsOwed: 0,
        vaultsWaiting: 0,
        vaultsNotChanged: 0
      }
    };
    await openSecret();
    expect(text()).toContain(
      words('service.prover.secret.says', { count: 2, transactions: 6, minutes: 4 * MINUTES_FOR_ONE_CALL })
    );
    await press('[data-action="new-secret"]');
    expect(kr.acts).toHaveLength(1);
    expect(kr.acts[0]).toMatchObject({ name: 'rotate-vault-secrets', ...WIRE, vault: VAULT, asked: 'yes' });
    expect(at('[data-secret-end="secret"]')).not.toBeNull();
  });

  /* RED WHEN: a retired vault, which may still hold money, is left out. */
  it('lists a retired vault too, and says that it is one', async () => {
    await openSecret();
    const name = words('vaults.tile.name', { number: 2 });
    expect(at(`[data-secret-vault="${RETIRED}"]`)?.textContent).toContain(
      words('service.prover.secret.retired', { vault: name })
    );
  });

  const counts = (awaiting: number) => ({
    state: 'partial',
    vaultsRotated: 0,
    vaultsAwaiting: awaiting,
    vaultsOwed: 0,
    vaultsWaiting: 0,
    vaultsNotChanged: 0
  });
  it.each([
    [{ of: 'done', steps: 1, outcome: counts(1) }, 'raised'],
    [
      {
        of: 'stopped',
        step: 1,
        steps: 2,
        unconfirmed: 0,
        why: 'refused',
        refused: 'act.rotate-vault-secrets.why.already-open'
      },
      'open'
    ],
    [{ of: 'stopped', step: 1, steps: 2, unconfirmed: 1, why: 'stopped' }, 'unfinished']
  ])('says each end of a new secret, naming the vault (%#)', async (ended, of) => {
    kr.ended = ended;
    await openSecret();
    await press('[data-action="new-secret"]');
    const vault = words('vaults.tile.name', { number: 1 });
    expect(at(`[data-secret-end="${of}"]`)?.textContent).toBe(words(`service.prover.secret.${of}`, { vault }));
  });

  it('a retired vault that gets no new secret is not said to be half done', async () => {
    kr.ended = { of: 'stopped', step: 1, steps: 2, unconfirmed: 0, why: 'stopped' };
    await openSecret();
    await press(`[data-secret-vault="${RETIRED}"] [data-action="new-secret"]`);
    const vault = words('service.prover.secret.retired', { vault: words('vaults.tile.name', { number: 2 }) });
    /* RED WHEN: a person is told to press again, for ever, on a retired vault that has no money to keep private. */
    expect(at('[data-secret-end]')?.textContent).toBe(words('service.prover.secret.unfinished.retired', { vault }));
  });
});

describe('Home while a service proves', () => {
  /* No vault: what Home reads of a vault's money is not this test's. */
  const NO_VAULTS = { vaults: { of: 'read', value: [] } };
  /* RED WHEN: a signer is not told a service is on, or a company with none is told something. */
  it('says the service and who chose it, with a way to Settings', async () => {
    await untilPageShown(await draw(said({ inForce: { choice: OWN, seat: SEAT } }), <Home />, NO_VAULTS));
    const line = at('[data-part="proved-by"]')!;
    expect(line.textContent).toContain(words('home.prover.own', { at: AT }));
    expect(line.textContent).toContain(words('proving.chosenBy', { seat: SEAT.slice(0, 8) }));
    expect(line.querySelector('[data-action="see-prover"]')).not.toBeNull();
  });

  it('says nothing where each device proves', async () => {
    await untilPageShown(await draw(said(), <Home />, NO_VAULTS));
    expect(at('[data-part="proved-by"]')).toBeNull();
  });
});
