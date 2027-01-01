import type { Identity } from 'midnight-identity';
import type { NetworkName } from 'midnight-identity/network';
import { PUBLIC_RECEIVING_ADDRESS, RECEIVING_ADDRESS, REGISTRY } from 'midnight-identity/profile/attributes';
import type { AttributeDefinition, AttributeName } from 'midnight-identity/profile/definition';
import { check } from 'midnight-identity/profile/definition';

import type { OwnedAddress } from './owned-address.js';
import { ownedAddressFor } from './owned-address.js';
import { WALLET_ACCOUNTS } from './subwallets.js';

/**
 * Works out the values this wallet makes from its own keys. Each producer takes an `OwnedAddress`, the one the
 * screen shows, so the value sent and the subwallet shown cannot differ.
 */

/** What answers one derived attribute. */
export type Producer = (owned: OwnedAddress) => string;

/**
 * The shielded address answers the receiving address and the unshielded one only the public one; each
 * definition's pattern refuses the other kind.
 */
const PRODUCERS: Readonly<Record<string, Producer>> = Object.freeze({
  [RECEIVING_ADDRESS]: (owned: OwnedAddress) => owned.address.bech32,
  [PUBLIC_RECEIVING_ADDRESS]: (owned: OwnedAddress) => owned.unshieldedBech32
});

/** Whether this wallet can answer a derived attribute at all. */
export const producerFor = (name: AttributeName): Producer | null => PRODUCERS[name] ?? null;

/** Every derived attribute this build can produce, for the test that pairs them with the registry. */
export const DERIVED_ATTRIBUTES: readonly AttributeName[] = Object.freeze(Object.keys(PRODUCERS));

export type Derived = { readonly ok: true; readonly value: string } | { readonly ok: false; readonly says: string };

/**
 * Works out a derived value and checks it by its definition's own rule. A refusal is a sentence for the row and
 * never a throw, which would take the whole approval screen down.
 */
export function derive(definition: AttributeDefinition, owned: OwnedAddress): Derived {
  if (definition.source !== 'derived') {
    return {
      ok: false,
      says:
        `${definition.render.label} is not something this wallet works out. It is ` +
        'something you or somebody else states, and it is held rather than computed.'
    };
  }
  const producer = producerFor(definition.name);
  if (producer === null) {
    return {
      ok: false,
      says:
        `This wallet does not know how to work out ${definition.render.label.toLowerCase()}` +
        ', and it will not invent it. Nothing will be sent for this.'
    };
  }
  const checked = check(definition, producer(owned));
  if (!checked.ok) {
    /* A value that fails its own rule is never shown as where the person is paid: it might be an address that
     * cannot be. */
    return {
      ok: false,
      says:
        `This wallet worked out a ${definition.render.label.toLowerCase()} that is not ` +
        `one: ${checked.says} Nothing will be sent for this.`
    };
  }
  return { ok: true, value: checked.value };
}

/** A shielded address this wallet receives at, and the account it belongs to. */
export interface ReceivesAt {
  readonly account: number;
  readonly address: string;
}

/**
 * Every shielded address this wallet receives at, one for each account; one that cannot be worked out is left
 * out. The public ones are not here: a page could test the answer against every public address on the chain.
 */
export function receivesAt(identity: Identity, network: NetworkName): ReceivesAt[] {
  const definition = REGISTRY.definitionOf(RECEIVING_ADDRESS);
  if (definition === null) return [];
  const held: ReceivesAt[] = [];
  for (const account of WALLET_ACCOUNTS) {
    try {
      const derived = derive(definition, ownedAddressFor(identity, account, {}, network));
      if (derived.ok) held.push({ account, address: derived.value });
    } catch {
      /* not an address this wallet can show */
    }
  }
  return held;
}

export const receivingAddressesOf = (identity: Identity, network: NetworkName): string[] =>
  receivesAt(identity, network).map(({ address }) => address);
