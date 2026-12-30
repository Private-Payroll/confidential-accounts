import type { SignInCarried } from 'vaults-web-shared/keyring.js';

/* What a reload of the tab brings back, kept in the tab's own storage until the tab closes: the address signed in as, the company
 * picked and those the saved keys hold a seat in. An id and an address open nothing. */

/** Where each is kept in the tab's own storage. */
export const KEPT = {
  signIn: 'private-vaults.signed-in-as',
  company: 'private-vaults.company-picked',
  seats: 'private-vaults.seats-read'
} as const;

type Fields = Readonly<Record<string, unknown>>;

/** What is kept under `name`, or nothing when it is not the JSON this file writes. */
export function keptUnder(storage: Pick<Storage, 'getItem'> | null, name: string): Fields {
  try {
    const text = storage?.getItem(name) ?? null;
    if (text === null) return {};
    const kept: unknown = JSON.parse(text);
    return typeof kept === 'object' && kept !== null ? { ...kept } : {};
  } catch {
    return {};
  }
}

export const isId = (value: unknown): value is string => typeof value === 'string' && value !== '';

/** The sign-in kept in `storage`, or null when there is none or what is kept is not one. */
export function readSignIn(storage: Pick<Storage, 'getItem'> | null): SignInCarried | null {
  const { personId, address } = keptUnder(storage, KEPT.signIn);
  return isId(personId) && isId(address) ? { personId, address } : null;
}

/** Keep `value` under `name`, or forget what is kept there when it is null. A browser that refuses keeps nothing. */
export function keep(
  storage: Pick<Storage, 'setItem' | 'removeItem'> | null,
  name: string,
  value: Fields | null
): void {
  try {
    if (value === null) storage?.removeItem(name);
    else storage?.setItem(name, JSON.stringify(value));
  } catch {
    /* kept for this page only, which is nothing after a reload */
  }
}

/** Keep `signIn` in `storage`, or forget what is kept when it is null. */
export const keepSignIn = (
  storage: Pick<Storage, 'setItem' | 'removeItem'> | null,
  signIn: SignInCarried | null
): void => {
  keep(storage, KEPT.signIn, signIn === null ? null : { personId: signIn.personId, address: signIn.address });
};

/** The company `personId` last picked in this tab, or null when none is kept for them. */
export function readCompanyPicked(storage: Pick<Storage, 'getItem'> | null, personId: string): string | null {
  const { personId: whose, company } = keptUnder(storage, KEPT.company);
  return whose === personId && isId(company) ? company : null;
}

/** Keep the company `personId` picked, or forget it when it is null. */
export const keepCompanyPicked = (
  storage: Pick<Storage, 'setItem' | 'removeItem'> | null,
  personId: string,
  company: string | null
): void => {
  keep(storage, KEPT.company, company === null ? null : { personId, company });
};
