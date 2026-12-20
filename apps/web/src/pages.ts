import {
  Activity01Icon,
  Analytics01Icon,
  ArrowDataTransferHorizontalIcon,
  Building03Icon,
  CheckListIcon,
  CloudServerIcon,
  CreditCardIcon,
  DocumentValidationIcon,
  File01Icon,
  Folder01Icon,
  GridViewIcon,
  Home01Icon,
  Invoice01Icon,
  Key01Icon,
  LanguageSquareIcon,
  MailSend01Icon,
  MoneyReceive01Icon,
  Notification01Icon,
  PaintBoardIcon,
  PolicyIcon,
  Rocket01Icon,
  SafeIcon,
  Settings01Icon,
  ShieldKeyIcon,
  ShieldUserIcon,
  Store01Icon,
  UserAccountIcon,
  UserGroupIcon,
  UserIcon
} from '@hugeicons/core-free-icons';
import type { IconSvgElement } from '@hugeicons/react';
import { type ComponentType, createElement, lazy, type ReactNode } from 'react';
import { type useText, WithMessages } from 'vaults-ui';

import type { CompanyRecords } from './adapters/company-records.js';
import { FAULT, Fault } from './faults.js';
import { wordsFor } from './languages.js';
import { proposalsWaiting } from './records/counts.js';
import { Landing } from './screens/landing.js';
import { Settings } from './screens/settings.js';

/** Every page of the application in one list, read by the menu, command bar, shortcuts, Settings and router alike. */

/** The phrase for a key, in the language shown, as `useText` gives it. */
export type Text = ReturnType<typeof useText>;

/** Who may open a page: `everyone` signed in or not, `visitor` only when not signed in, `reader` with read keys released this visit, `company` and `employee` by view. */
export type Audience = 'everyone' | 'visitor' | 'signed-in' | 'company' | 'employee' | 'reader';

/** The groups of the left menu, in the order it shows them. The first and the last have no heading. */
export const MENU_GROUPS = {
  top: null,
  money: (t: Text) => t('menu.group.money'),
  people: (t: Text) => t('menu.group.people'),
  compliance: (t: Text) => t('menu.group.compliance'),
  bottom: null
} as const satisfies Record<string, ((t: Text) => string) | null>;

export type MenuGroup = keyof typeof MENU_GROUPS;

/** A screen, shown at its page's address; a screen that holds other pages shows the one opened inside it. */
export type Screen = ComponentType<{ children?: ReactNode }>;

/** The values a page's address stands for, by name: a run's page stands for its run, named run. */
export type Params = Readonly<Record<string, string>>;

/** A screen loaded the first time its page is opened, and how to load it without drawing it. */
export type OnDemand = Screen & { readonly load: () => Promise<Screen>; readonly screenName: string };

const isScreen = (value: unknown): value is Screen => typeof value === 'function';

/** A screen loaded when its page is first opened; its words, `locales/pages/<words>/`, come in before it is drawn. */
export function onDemand(load: () => Promise<Record<string, unknown>>, screenName: string, words: string): OnDemand {
  const screen = async (): Promise<Screen> => {
    const found = (await load())[screenName];
    if (!isScreen(found)) throw new Fault(FAULT.noScreenInModule);
    return found;
  };
  const wordsOfTheScreen = wordsFor(words);
  const withWords = async (): Promise<{ default: Screen }> => {
    const [found, more] = await Promise.all([screen(), wordsOfTheScreen()]);
    return { default: (props) => createElement(WithMessages, { more }, createElement(found, props)) };
  };
  return Object.assign(lazy(withWords), { load: screen, screenName });
}

export interface Page {
  /** The address the page is reached at. Written the same in every language, and never shown as wording. */
  path: string;
  /** Its name, as the menu, the command bar and the page's own heading say it. */
  name: (t: Text) => string;
  /** Other words the command bar finds it by, such as "theme" for Appearance. */
  words?: (t: Text) => string;
  icon: IconSvgElement;
  /** The menu group it sits in; null when it is reached another way (a section's page, the landing page). */
  group: MenuGroup | null;
  /** The id of the page it is shown inside, such as Settings for Appearance. The list's test holds it to a page in the list. */
  inside?: string;
  audience: Audience;
  /** Its screen, or, while it is not built, what it will be, and the part of it already built when there is one. */
  shows: { screen: Screen } | { screen?: undefined; comingSoon: (t: Text) => string; already?: Screen };
  /** A shortcut of its own, from the table in `shortcuts.ts`. */
  shortcut?: string;
  /** A count the menu shows beside its name, read from the shown company's records; null while it cannot be said. */
  count?: (records: CompanyRecords) => number | null;
  /** Shown as one full page with no menu, for a task done start to end; `exit` names the way back, offered across the top. */
  focused?: { exit: (t: Text) => string };
  /** The page an invitation link opens: its address's `#` carries the token the page needs, which the router holds in memory. */
  holdsLinkToken?: true;
}

/** The list, in the menu's order within each group and the order a section lists its pages in. */
export const PAGES = {
  landing: {
    path: '/',
    name: (t) => t('page.landing.name'),
    icon: Home01Icon,
    group: null,
    audience: 'everyone',
    shows: { screen: Landing }
  },
  join: {
    path: '/join/:id',
    name: (t) => t('page.join.name'),
    icon: MailSend01Icon,
    group: null,
    audience: 'everyone',
    holdsLinkToken: true,
    shows: { screen: onDemand(() => import('./screens/join.js'), 'Join', 'join') }
  },
  readerSignUp: {
    path: '/read/:id/:label/:account',
    name: (t) => t('page.readerSignUp.name'),
    icon: Key01Icon,
    group: null,
    audience: 'everyone',
    shows: { screen: onDemand(() => import('./screens/reader.js'), 'ReaderSignUp', 'reader') }
  },
  reader: {
    path: '/reader/:id/:label/:account',
    name: (t) => t('page.reader.name'),
    icon: Invoice01Icon,
    group: null,
    audience: 'reader',
    shows: { screen: onDemand(() => import('./screens/reader.js'), 'Reader', 'reader') }
  },
  superAdminsByLink: {
    path: '/super-admins/:id/:label/:account',
    name: (t) => t('page.superAdminsByLink.name'),
    words: (t) => t('page.superAdminsByLink.words'),
    icon: ShieldKeyIcon,
    group: null,
    audience: 'signed-in',
    shows: { screen: onDemand(() => import('./screens/super-admins.js'), 'SuperAdminsByLink', 'super-admins') }
  },
  setup: {
    path: '/setup',
    name: (t) => t('page.setup.name'),
    words: (t) => t('page.setup.words'),
    icon: Rocket01Icon,
    group: null,
    audience: 'signed-in',
    focused: { exit: (t) => t('page.setup.exit') },
    shows: { screen: onDemand(() => import('./screens/setup.js'), 'Setup', 'setup') }
  },

  home: {
    path: '/home',
    name: (t) => t('page.home.name'),
    icon: Home01Icon,
    group: 'top',
    audience: 'company',
    shows: { screen: onDemand(() => import('./screens/home.js'), 'Home', 'home') }
  },
  proposals: {
    path: '/proposals',
    name: (t) => t('page.proposals.name'),
    words: (t) => t('page.proposals.words'),
    icon: CheckListIcon,
    group: 'top',
    audience: 'company',
    count: proposalsWaiting,
    shows: { screen: onDemand(() => import('./screens/proposals.js'), 'Proposals', 'proposals') }
  },
  payroll: {
    path: '/payroll',
    name: (t) => t('page.payroll.name'),
    icon: Invoice01Icon,
    group: 'money',
    audience: 'company',
    shows: { screen: onDemand(() => import('./screens/payroll.js'), 'Payroll', 'payroll') }
  },
  run: {
    path: '/payroll/:run',
    name: (t) => t('page.run.name'),
    icon: Invoice01Icon,
    group: null,
    inside: 'payroll',
    audience: 'company',
    shows: { screen: onDemand(() => import('./screens/run.js'), 'Run', 'run') }
  },
  vaults: {
    path: '/vaults',
    name: (t) => t('page.vaults.name'),
    icon: SafeIcon,
    group: 'money',
    audience: 'company',
    shows: { screen: onDemand(() => import('./screens/vaults.js'), 'Vaults', 'vaults') }
  },
  vault: {
    path: '/vaults/:vault',
    name: (t) => t('page.vault.name'),
    icon: SafeIcon,
    group: null,
    inside: 'vaults',
    audience: 'company',
    shows: { screen: onDemand(() => import('./screens/vault.js'), 'Vault', 'vault') }
  },
  transactions: {
    path: '/transactions',
    name: (t) => t('page.transactions.name'),
    icon: ArrowDataTransferHorizontalIcon,
    group: 'money',
    audience: 'company',
    shows: { comingSoon: (t) => t('page.transactions.soon') }
  },
  reports: {
    path: '/reports',
    name: (t) => t('page.reports.name'),
    icon: Analytics01Icon,
    group: 'money',
    audience: 'company',
    shows: { comingSoon: (t) => t('page.reports.soon') }
  },
  people: {
    path: '/people',
    name: (t) => t('page.people.name'),
    icon: UserGroupIcon,
    group: 'people',
    audience: 'company',
    shows: { screen: onDemand(() => import('./screens/people.js'), 'People', 'people') }
  },
  vendors: {
    path: '/vendors',
    name: (t) => t('page.vendors.name'),
    icon: Store01Icon,
    group: 'people',
    audience: 'company',
    shows: { screen: onDemand(() => import('./screens/vendors.js'), 'Vendors', 'vendors') }
  },
  invitations: {
    path: '/invitations',
    name: (t) => t('page.invitations.name'),
    icon: MailSend01Icon,
    group: 'people',
    audience: 'company',
    shows: { screen: onDemand(() => import('./screens/invitations.js'), 'Invitations', 'invitations') }
  },
  disclosures: {
    path: '/disclosures',
    name: (t) => t('page.disclosures.name'),
    icon: DocumentValidationIcon,
    group: 'compliance',
    audience: 'company',
    shows: { comingSoon: (t) => t('page.disclosures.soon') }
  },
  policies: {
    path: '/policies',
    name: (t) => t('page.policies.name'),
    icon: PolicyIcon,
    group: 'compliance',
    audience: 'company',
    shows: { screen: onDemand(() => import('./screens/policies.js'), 'Policies', 'policies') }
  },
  activity: {
    path: '/activity',
    name: (t) => t('page.activity.name'),
    icon: Activity01Icon,
    group: 'compliance',
    audience: 'company',
    shows: { comingSoon: (t) => t('page.activity.soon') }
  },
  apps: {
    path: '/apps',
    name: (t) => t('page.apps.name'),
    icon: GridViewIcon,
    group: 'bottom',
    audience: 'company',
    shows: { screen: onDemand(() => import('./screens/apps.js'), 'Apps', 'apps') }
  },
  settings: {
    path: '/settings',
    name: (t) => t('page.settings.name'),
    icon: Settings01Icon,
    group: 'bottom',
    audience: 'company',
    shows: { screen: Settings }
  },
  settingsCompany: {
    path: '/settings/company',
    name: (t) => t('page.settingsCompany.name'),
    icon: Building03Icon,
    group: null,
    inside: 'settings',
    audience: 'company',
    shows: {
      comingSoon: (t) => t('page.settingsCompany.soon'),
      already: onDemand(() => import('./screens/settings-sections.js'), 'CompanyCreated', 'settings-sections')
    }
  },
  settingsSigners: {
    path: '/settings/signers',
    name: (t) => t('page.settingsSigners.name'),
    icon: ShieldUserIcon,
    group: null,
    inside: 'settings',
    audience: 'company',
    shows: { screen: onDemand(() => import('./screens/settings-sections.js'), 'SignersBuilt', 'settings-sections') }
  },
  settingsRoles: {
    path: '/settings/roles',
    name: (t) => t('page.settingsRoles.name'),
    icon: Key01Icon,
    group: null,
    inside: 'settings',
    audience: 'company',
    shows: { screen: onDemand(() => import('./screens/roles.js'), 'Roles', 'roles') }
  },
  settingsSuperAdmins: {
    path: '/settings/super-admins',
    name: (t) => t('page.settingsSuperAdmins.name'),
    icon: ShieldKeyIcon,
    group: null,
    inside: 'settings',
    audience: 'company',
    shows: { screen: onDemand(() => import('./screens/super-admins.js'), 'SuperAdmins', 'super-admins') }
  },
  settingsRecovery: {
    path: '/settings/recovery',
    name: (t) => t('page.settingsRecovery.name'),
    icon: Folder01Icon,
    group: null,
    inside: 'settings',
    audience: 'company',
    shows: { screen: onDemand(() => import('./screens/recovery.js'), 'Recovery', 'recovery') }
  },
  settingsService: {
    path: '/settings/service',
    name: (t) => t('page.settingsService.name'),
    icon: CloudServerIcon,
    group: null,
    inside: 'settings',
    audience: 'company',
    shows: { screen: onDemand(() => import('./screens/service.js'), 'Service', 'service') }
  },
  settingsAppearance: {
    path: '/settings/appearance',
    name: (t) => t('page.settingsAppearance.name'),
    words: (t) => t('page.settingsAppearance.words'),
    icon: PaintBoardIcon,
    group: null,
    inside: 'settings',
    audience: 'company',
    shows: { screen: onDemand(() => import('./screens/appearance.js'), 'Appearance', 'appearance') }
  },
  settingsLanguage: {
    path: '/settings/language',
    name: (t) => t('page.settingsLanguage.name'),
    words: (t) => t('page.settingsLanguage.words'),
    icon: LanguageSquareIcon,
    group: null,
    inside: 'settings',
    audience: 'company',
    shows: { screen: onDemand(() => import('./screens/language.js'), 'LanguageSettings', 'language') }
  },
  settingsAccount: {
    path: '/settings/account',
    name: (t) => t('page.settingsAccount.name'),
    icon: UserAccountIcon,
    group: null,
    inside: 'settings',
    audience: 'company',
    shows: { comingSoon: (t) => t('page.settingsAccount.soon') }
  },
  settingsNotifications: {
    path: '/settings/notifications',
    name: (t) => t('page.settingsNotifications.name'),
    icon: Notification01Icon,
    group: null,
    inside: 'settings',
    audience: 'company',
    shows: { comingSoon: (t) => t('page.settingsNotifications.soon') }
  },
  settingsBilling: {
    path: '/settings/billing',
    name: (t) => t('page.settingsBilling.name'),
    icon: CreditCardIcon,
    group: null,
    inside: 'settings',
    audience: 'company',
    shows: { comingSoon: (t) => t('page.settingsBilling.soon') }
  },

  payHome: {
    path: '/pay',
    name: (t) => t('page.payHome.name'),
    icon: Home01Icon,
    group: 'top',
    audience: 'employee',
    shows: { comingSoon: (t) => t('page.payHome.soon') }
  },
  payslips: {
    path: '/pay/payslips',
    name: (t) => t('page.payslips.name'),
    icon: File01Icon,
    group: 'top',
    audience: 'employee',
    shows: { comingSoon: (t) => t('page.payslips.soon') }
  },
  paymentsReceived: {
    path: '/pay/payments',
    name: (t) => t('page.paymentsReceived.name'),
    icon: MoneyReceive01Icon,
    group: 'top',
    audience: 'employee',
    shows: { comingSoon: (t) => t('page.paymentsReceived.soon') }
  },
  myDetails: {
    path: '/pay/details',
    name: (t) => t('page.myDetails.name'),
    icon: UserIcon,
    group: 'top',
    audience: 'employee',
    shows: { comingSoon: (t) => t('page.myDetails.soon') }
  },
  documents: {
    path: '/pay/documents',
    name: (t) => t('page.documents.name'),
    icon: Folder01Icon,
    group: 'top',
    audience: 'employee',
    shows: { comingSoon: (t) => t('page.documents.soon') }
  },
  paySettings: {
    path: '/pay/settings',
    name: (t) => t('page.settings.name'),
    icon: Settings01Icon,
    group: 'bottom',
    audience: 'employee',
    shows: { screen: Settings }
  },
  payAppearance: {
    path: '/pay/settings/appearance',
    name: (t) => t('page.settingsAppearance.name'),
    words: (t) => t('page.settingsAppearance.words'),
    icon: PaintBoardIcon,
    group: null,
    inside: 'paySettings',
    audience: 'employee',
    shows: { screen: onDemand(() => import('./screens/appearance.js'), 'Appearance', 'appearance') }
  },
  payLanguage: {
    path: '/pay/settings/language',
    name: (t) => t('page.settingsLanguage.name'),
    words: (t) => t('page.settingsLanguage.words'),
    icon: LanguageSquareIcon,
    group: null,
    inside: 'paySettings',
    audience: 'employee',
    shows: { screen: onDemand(() => import('./screens/language.js'), 'LanguageSettings', 'language') }
  },
  payAccount: {
    path: '/pay/settings/account',
    name: (t) => t('page.settingsAccount.name'),
    icon: UserAccountIcon,
    group: null,
    inside: 'paySettings',
    audience: 'employee',
    shows: { comingSoon: (t) => t('page.settingsAccount.soon') }
  },
  payNotifications: {
    path: '/pay/settings/notifications',
    name: (t) => t('page.settingsNotifications.name'),
    icon: Notification01Icon,
    group: null,
    inside: 'paySettings',
    audience: 'employee',
    shows: { comingSoon: (t) => t('page.settingsNotifications.soon') }
  }
} as const satisfies Record<string, Page>;

export type PageId = keyof typeof PAGES;

const isPageId = (key: string): key is PageId => Object.hasOwn(PAGES, key);
const IDS = Object.keys(PAGES).filter(isPageId);
const isSelfNamed = (names: Readonly<Record<string, string>>): names is { readonly [Id in PageId]: Id } =>
  IDS.every((id) => names[id] === id);
const named = Object.fromEntries(IDS.map((id) => [id, id]));
if (!isSelfNamed(named)) throw new Fault(FAULT.pageListNotSelfNamed);

/** Every page's id, by itself, so a screen names a page it links to by the list's own id and never by writing it. */
export const PAGE = named;

/** Every page, with its id, in the list's order. */
export const EVERY_PAGE: readonly (Page & { id: PageId })[] = IDS.map((id) => ({ id, ...PAGES[id] }));

/** The two views a signed-in person can be in: their company's, or their own pay. */
export const VIEWS = { company: 'company', employee: 'employee' } as const;

export type View = (typeof VIEWS)[keyof typeof VIEWS];

/** Where each view begins; the landing page, where a visitor signs in and a signed-in person chooses a company; and the setup wizard. */
export const HOME = {
  company: 'home',
  employee: 'payHome',
  visitor: 'landing',
  setup: 'setup'
} as const satisfies Record<View | 'visitor' | 'setup', PageId>;

/** Where each view's own settings are. */
export const SETTINGS_OF = { company: 'settings', employee: 'paySettings' } as const satisfies Record<View, PageId>;

/** Who is looking: whether they are signed in, which view they are in, and whether they sign for a company. */
export interface Viewer {
  signedIn: boolean;
  view: View;
  /** They sign for at least one company, so the company view is theirs. */
  signs: boolean;
  /** The companies whose records this person's wallet released read keys for on this visit; a reader's page opens only with one. */
  reads?: readonly string[];
}

/** Whether `viewer` may open `page`: the one answer the router, menu, command bar and shortcuts all ask. */
export function mayOpen(page: Pick<Page, 'audience'>, viewer: Viewer): boolean {
  if (page.audience === 'everyone') return true;
  if (page.audience === 'visitor') return !viewer.signedIn;
  if (!viewer.signedIn) return false;
  if (page.audience === 'signed-in') return true;
  if (page.audience === 'company') return viewer.view === 'company' && viewer.signs;
  if (page.audience === 'reader') return (viewer.reads ?? []).length > 0;
  return viewer.view === 'employee' || !viewer.signs;
}

/** The view a person is shown: the company's when they sign for one and have not switched to their pay. */
export function viewFor(signs: boolean, chosen: View): View {
  return signs ? chosen : VIEWS.employee;
}

/** The pages shown inside `id`, in the list's order. */
export const pagesInside = (id: PageId): (Page & { id: PageId })[] => EVERY_PAGE.filter((p) => p.inside === id);

/** The page `page` is shown inside, or none. */
export const outerOf = (page: Page): PageId | undefined =>
  page.inside !== undefined && isPageId(page.inside) ? page.inside : undefined;

/** The names of the values a page's address stands for, in order; none for most pages. */
export const valuesOf = (page: Pick<Page, 'path'>): string[] =>
  page.path
    .split(/\//)
    .filter((part) => part.startsWith(':'))
    .map((part) => part.slice(1));

/** Whether a page can be gone to by name alone, from the command bar or a shortcut: it stands for no value. */
export const reachedByName = (page: Pick<Page, 'path'>): boolean => valuesOf(page).length === 0;

/** The pages a viewer may open that name a shortcut of their own, by the shortcut's id. */
export function pagesByShortcut(
  pages: readonly (Page & { id: PageId })[],
  viewer: Viewer
): Partial<Record<string, PageId>> {
  const out: Partial<Record<string, PageId>> = {};
  for (const p of pages) if (p.shortcut !== undefined && mayOpen(p, viewer) && reachedByName(p)) out[p.shortcut] = p.id;
  return out;
}

/** Whether a page is built: it has a screen rather than a line on what it will be. */
export const isBuilt = (page: Page): page is Page & { shows: { screen: Screen } } => page.shows.screen !== undefined;
