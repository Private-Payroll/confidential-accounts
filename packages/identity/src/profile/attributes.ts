import type { AttributeDefinition, AttributeName } from './definition.js';
import { define } from './definition.js';

/**
 * The details a page may ask for, named here and nowhere else. A name once used stays in people's histories, so
 * the list is short; and it is the wallet's own, so no page can add to it or set a rule.
 */

export const GIVEN_NAME: AttributeName = 'given-name';
export const FAMILY_NAME: AttributeName = 'family-name';
export const EMAIL: AttributeName = 'email';
/** The shielded address of the subwallet chosen on the approval screen, worked out there and never kept. */
export const RECEIVING_ADDRESS: AttributeName = 'receiving-address';
/** The public address of that subwallet, for money that has no private form and cannot reach a shielded one. */
export const PUBLIC_RECEIVING_ADDRESS: AttributeName = 'public-receiving-address';

/* Loose on purpose: it refuses what is surely no address. Only sending to one proves it, and a strict pattern
 * refuses real ones. */
const EMAIL_PATTERN = '[^@\\s]+@[^@\\s.]+(?:\\.[^@\\s.]+)+';

/* Catches a public address where a shielded one belongs. Whether it can be paid is for `wallet/address.ts`, which
 * reads its checksum. */
const SHIELDED_ADDRESS_PATTERN = 'mn_shield-addr_[a-z0-9]+1[a-z0-9]{40,}';

/* Catches a shielded address where a public one belongs. A mainnet address has no network part, so that is
 * optional. */
const PUBLIC_ADDRESS_PATTERN = 'mn_addr(?:_[a-z0-9]+)?1[a-z0-9]{40,}';

const DEFINITIONS: readonly AttributeDefinition[] = Object.freeze([
  define({
    name: GIVEN_NAME,
    version: 1,
    source: 'stated',
    validate: { of: 'text', minLength: 1, maxLength: 100 },
    selfAssertable: true,
    acceptedIssuers: null,
    /* A legal name and a trading name. */
    multiple: true,
    sensitivity: 'ordinary',
    render: {
      label: 'First name',
      hint: 'The name you are called by. You can hold more than one.',
      abbreviate: 'none'
    },
    provable: []
  }),
  define({
    name: FAMILY_NAME,
    version: 1,
    source: 'stated',
    validate: { of: 'text', minLength: 1, maxLength: 100 },
    selfAssertable: true,
    acceptedIssuers: null,
    multiple: true,
    sensitivity: 'ordinary',
    render: { label: 'Last name', hint: '', abbreviate: 'none' },
    provable: []
  }),
  define({
    name: EMAIL,
    version: 1,
    source: 'stated',
    validate: {
      of: 'text',
      minLength: 3,
      maxLength: 254,
      pattern: EMAIL_PATTERN,
      patternSays: 'An email address looks like name@example.com.'
    },
    selfAssertable: true,
    acceptedIssuers: null,
    /* A work address and a personal one. */
    multiple: true,
    sensitivity: 'ordinary',
    render: {
      label: 'Email',
      hint: 'Where a company would write to you. You can hold more than one.',
      abbreviate: 'domain'
    },
    provable: []
  }),
  define({
    name: RECEIVING_ADDRESS,
    version: 1,
    /* Worked out by the wallet, so nobody states it or issues it; `define` refuses the entry otherwise. */
    source: 'derived',
    validate: {
      of: 'text',
      minLength: 40,
      maxLength: 200,
      pattern: SHIELDED_ADDRESS_PATTERN,
      patternSays:
        'A receiving address is a shielded one (mn_shield-addr_…), because it has to say ' +
        'who may READ the payment as well as who may spend it.'
    },
    selfAssertable: false,
    acceptedIssuers: null,
    multiple: false,
    /* Sensitive: it says which address a company pays, which the chain itself does not show. */
    sensitivity: 'sensitive',
    render: {
      label: 'Receiving address',
      hint:
        'Where this company would pay you. It comes from the wallet you choose below, ' +
        'and it changes if you choose a different one.',
      /* Both ends, since all addresses of a network begin alike. */
      abbreviate: 'middle'
    },
    provable: []
  }),
  define({
    name: PUBLIC_RECEIVING_ADDRESS,
    version: 1,
    /* DERIVED, exactly as the shielded one is: nobody states it, nobody issues it. */
    source: 'derived',
    validate: {
      of: 'text',
      minLength: 40,
      maxLength: 200,
      pattern: PUBLIC_ADDRESS_PATTERN,
      patternSays:
        'A public receiving address is an unshielded one, starting mn_addr, because this ' +
        'money has no private form and cannot be paid to a shielded address.'
    },
    selfAssertable: false,
    acceptedIssuers: null,
    multiple: false,
    /* Sensitive: every payment to it is on a record anyone can read. */
    sensitivity: 'sensitive',
    render: {
      label: 'Public receiving address',
      hint:
        'Where this company would pay you, in money that is only ever paid publicly. It ' +
        'comes from the wallet you choose below, and it changes if you choose a different one.',
      abbreviate: 'middle'
    },
    provable: []
  })
]);

/**
 * The vocabulary as a value that is handed to whatever needs it, so a test can drive the wallet with one more
 * entry.
 */
export interface Registry {
  /** In the order a form shows them. */
  readonly all: readonly AttributeDefinition[];
  /** `null` for a name this vocabulary does not know — never a throw at a
   * boundary a requester controls, and never a guess. */
  definitionOf(name: AttributeName): AttributeDefinition | null;
  knows(name: AttributeName): boolean;
}

export function registryOf(definitions: readonly AttributeDefinition[]): Registry {
  const byName = new Map<string, AttributeDefinition>();
  for (const definition of definitions) {
    const existing = byName.get(definition.name);
    if (existing) {
      throw new Error(
        `'${definition.name}' is defined twice in one registry (versions ` +
          `${existing.version} and ${definition.version}). A registry holds ONE definition ` +
          'per name; a new version REPLACES the entry and the values already stored under ' +
          'the old one stay readable by the version they record.'
      );
    }
    byName.set(definition.name, definition);
  }
  const all = Object.freeze([...definitions]);
  return Object.freeze({
    all,
    definitionOf: (name: AttributeName) => byName.get(name) ?? null,
    knows: (name: AttributeName) => byName.has(name)
  });
}

/** The vocabulary this wallet ships with. */
export const REGISTRY: Registry = registryOf(DEFINITIONS);
