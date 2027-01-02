/**
 * The apps this wallet answers, and what each may ask for. Each app has one entry here, and a build setting gives its
 * address.
 */
import { COMPANY_FIELDS } from './act-ask.js';
import { type AskKind, RequestError } from './ask-types.js';
import { buildSetting, embedderFrom, relyingPartyIdFor, sharedSite, SiteRefusal, usableOrigin } from './origin.js';

const PLUG_IN = 'speak to a plug-in';
const PUBLIC_BALANCES = 'see your public balances';
const PRIVATE_BALANCES = 'see your private balances';
const PRIVATE_ADDRESS = 'see your private address';

/* Permission to see balances does not include permission to see an address. */
type Permission = typeof PLUG_IN | typeof PUBLIC_BALANCES | typeof PRIVATE_BALANCES | typeof PRIVATE_ADDRESS;

interface App {
  /** The build setting that names the app's address. */
  readonly setting: string;
  readonly may: readonly Permission[];
  /** The actions that belong to this app alone. Only it may ask a person to approve them. */
  readonly approves: readonly string[];
}

/**
 * Payroll's address alone decides the name the wallet's passkeys are made for. Every other app's address must share
 * that name.
 */
const PAYROLL: App = {
  setting: 'VITE_APP_ORIGIN',
  may: [PLUG_IN, PUBLIC_BALANCES, PRIVATE_BALANCES, PRIVATE_ADDRESS],
  approves: []
};
const CONVERTER: App = {
  setting: 'VITE_CONVERTER_ORIGIN',
  may: [PUBLIC_BALANCES, PRIVATE_BALANCES],
  approves: ['wrap', 'unwrap']
};
const APPS: readonly App[] = [PAYROLL, CONVERTER];

/** What each kind of ask needs its app to be allowed. A kind with no entry is refused to every app. */
const NEEDS: Readonly<Partial<Record<AskKind, readonly Permission[]>>> = {
  disclosure: [PLUG_IN],
  'sign-in': [PLUG_IN],
  unlock: [PLUG_IN],
  join: [PLUG_IN],
  keyring: [PLUG_IN],
  committee: [PLUG_IN],
  'records-key': [PLUG_IN],
  holders: [PLUG_IN],
  creation: [PLUG_IN],
  'join-code': [PLUG_IN],
  'addresses-and-balances': [PUBLIC_BALANCES, PRIVATE_BALANCES, PRIVATE_ADDRESS],
  act: [PLUG_IN]
};

/** What an ask for balances needs when its answer leaves the private address out. */
const BALANCES_ALONE: readonly Permission[] = [PUBLIC_BALANCES, PRIVATE_BALANCES];

/**
 * The parts of an ask that decide whether it is allowed: its kind, the address the browser saw, the action's name, and
 * whether the address is left out.
 */
export interface AskToAllow {
  readonly kind: string;
  readonly requester: { readonly origin: string };
  readonly intent?: { readonly name: string };
  readonly withoutAddress?: boolean;
}

const isNamed = (kind: string): kind is AskKind => Object.hasOwn(NEEDS, kind);

function mayAsk(app: App, ask: AskToAllow, sent: object): boolean {
  if (COMPANY_FIELDS.some((field) => field in sent) && !app.may.includes(PLUG_IN)) return false;
  const action = ask.kind === 'act' ? ask.intent?.name : undefined;
  if (action !== undefined && APPS.some(({ approves }) => approves.includes(action))) {
    return app.approves.includes(action);
  }
  const isAddressLeftOut = ask.kind === 'addresses-and-balances' && ask.withoutAddress === true;
  if (!isNamed(ask.kind)) return false;
  const needs = isAddressLeftOut ? BALANCES_ALONE : NEEDS[ask.kind];
  return needs !== undefined && needs.every((permission) => app.may.includes(permission));
}

/**
 * Refuses an ask its page is not allowed: any ask from an address no setting of this build names, and any outside its app's entry.
 *
 * @param sent - The message as the page sent it, whose company fields count by being there at all.
 * @throws RequestError `not-for-this-app`.
 */
export function refuseUnlessAllowed(ask: AskToAllow, sent: object): void {
  const { origin } = ask.requester;
  const app = APPS.find(({ setting }) => buildSetting(setting) === origin);
  if (app !== undefined && mayAsk(app, ask, sent)) return;
  throw new RequestError(
    'not-for-this-app',
    `Nothing in your wallet has changed. ${origin} asked for something this wallet does not let that page ask for, and ` +
      'was told no. Go back to that page.'
  );
}

/** One app this build may be opened from: its address, and the setting that named it. */
export interface ListedApp {
  readonly setting: string;
  readonly origin: string;
}

/** Checks another app's address against payroll's. It must be a different address, under the same site. */
function checkBeside(payroll: ListedApp, { setting, origin }: ListedApp): void {
  if (origin === payroll.origin) {
    throw new SiteRefusal(
      `${setting} and ${payroll.setting} are both set to ${origin}, so this wallet could not tell which of the ` +
        'two is asking. Give each its own address.'
    );
  }
  try {
    sharedSite(new URL(payroll.origin).hostname, new URL(origin).hostname);
  } catch (e) {
    if (!(e instanceof SiteRefusal)) throw e;
    throw new SiteRefusal(`${setting} is set to ${origin}, and ${e.message}`);
  }
}

/**
 * The apps this build may be opened from, payroll first; none for a wallet that stands alone.
 *
 * @param refused - Told why an app beside payroll is left out; by default that refusal is thrown.
 * @throws SiteRefusal when payroll's own address is not one to trust, or another app's is set without it.
 */
export function listedApps(
  refused: (why: SiteRefusal) => void = (why) => {
    throw why;
  }
): readonly ListedApp[] {
  const origin = embedderFrom(buildSetting(PAYROLL.setting));
  const others = APPS.filter((app) => app !== PAYROLL && (buildSetting(app.setting) ?? '') !== '');
  if (origin === null) {
    if (others[0] === undefined) return [];
    /* The passkeys' name comes from payroll's address, so without it this wallet's passkeys would be made under another name. */
    throw new SiteRefusal(
      `${others[0].setting} is set and ${PAYROLL.setting} is not. This wallet's passkeys take their name from ` +
        `${PAYROLL.setting}, so set it as well.`
    );
  }
  const payroll = { setting: PAYROLL.setting, origin };
  const listed = [payroll];
  for (const { setting } of others) {
    try {
      const its = buildSetting(setting);
      if (!usableOrigin(its)) {
        throw new SiteRefusal(`${setting} is set to ${String(its)}, which is not the secure address of one page.`);
      }
      const app = { setting, origin: its };
      checkBeside(payroll, app);
      listed.push(app);
    } catch (e) {
      if (!(e instanceof SiteRefusal)) throw e;
      refused(e);
    }
  }
  return listed;
}

/** What a wallet served from one host uses: the name its passkeys are made for, and the apps it answers. */
export interface AppsAnswered {
  readonly passkeyName: string;
  readonly apps: readonly ListedApp[];
}

/**
 * The apps this wallet answers where it is served, and its passkeys' name, worked out from payroll's address alone. An app
 * that would give another name is left out, so nothing said of a second app can move the name or stop the wallet.
 *
 * @param say - Told in one sentence of each app left out.
 * @throws SiteRefusal when payroll's own address is missing beside another app's, or is not one to trust.
 */
export function appsAnsweredAt(ownHost: string, say: (why: string) => void): AppsAnswered {
  const leaveOut = (why: string): void =>
    say(`${why} Until that is put right this wallet does not answer that page; everything else goes on as before.`);
  const listed = listedApps((why) => leaveOut(why.message));
  const passkeyName = relyingPartyIdFor(ownHost, listed[0]?.origin ?? null);
  const apps = listed.filter(({ setting, origin }) => {
    const other = sharedSite(ownHost, new URL(origin).hostname);
    if (other === passkeyName) return true;
    leaveOut(
      `${setting} is set to ${origin}, which shares the name ${other} with this wallet, and its passkeys are made for ` +
        `${passkeyName}. Serve that page under ${passkeyName}.`
    );
    return false;
  });
  return { passkeyName, apps };
}
