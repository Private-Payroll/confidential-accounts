/** The company's people read as written: each person read whole, or refused. */
import { identityFromSecret } from 'midnight-identity';
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import { signJoinCode } from 'midnight-identity/profile/join-code';
import { describe, expect, it } from 'vitest';

import { PAIR_NETWORK } from '../midnight/network.js';
import { payeeFor } from './payees.js';
import { servedPeopleOf } from './people-as-written.js';

const ADDRESS = payeeFor('41'.repeat(32), PAIR_NETWORK);
const CODE = signJoinCode(identityFromSecret(new Uint8Array(32).fill(7)), drawCompanyLabel(), 'emp_41', {
  kind: 'payee',
  address: ADDRESS.bech32,
  payslipKey: 'cd'.repeat(32)
});
const asServed = (value: object): object => {
  const served: unknown = JSON.parse(JSON.stringify(value));
  if (typeof served !== 'object' || served === null) throw new Error('an object is served as an object');
  return served;
};

const written = (over: object = {}) => ({
  id: 'emp_41',
  accountId: 'acc_x',
  name: 'Payee 41',
  email: null,
  title: 'Eng',
  asset: 'ab'.repeat(32),
  baseAmount: 10000n,
  startDate: '2026-11-01',
  status: 'active',
  wrappingPublicKey: 'cd'.repeat(32),
  handedOverBy: CODE.committeeKey.value,
  admittedBy: null,
  admittedAt: null,
  selfRaised: false,
  payeeCode: asServed(CODE),
  address: asServed(ADDRESS),
  ...over
});

describe('THE PEOPLE A TEST READS ARE READ WHOLE', () => {
  it('reads a person with the address their record names and the code their wallet signed', () => {
    const [read] = servedPeopleOf([written()]);
    /* RED WHEN: the served address is taken as it came, not read again from the address it names. */
    expect(read?.address).toEqual(ADDRESS);
    expect(read?.payeeCode).toEqual(CODE);
  });

  it('refuses a person whose address is served as another kind than the one it is', () => {
    /* RED WHEN: the served kind is not compared with the address's own. */
    expect(() => servedPeopleOf([written({ address: { ...asServed(ADDRESS), kind: 'unshielded' } })])).toThrow(
      'the address is shielded, not unshielded as served'
    );
  });

  it('refuses a code that is not signed over what it carries', () => {
    /* RED WHEN: a code is read without checking its signature. */
    expect(() => servedPeopleOf([written({ payeeCode: { ...asServed(CODE), person: 'emp_42' } })])).toThrow(
      'the join code is not signed by the wallet it names'
    );
  });

  it('reads the key the address itself names, not a key served beside it', () => {
    const [read] = servedPeopleOf([written({ address: { ...asServed(ADDRESS), coinPublicKey: '00'.repeat(32) } })]);
    /* RED WHEN: the served coin key is kept over the one the address names. */
    expect(read?.address).toEqual(ADDRESS);
  });

  it("refuses a code whose parts do not read as a code's parts", () => {
    /* RED WHEN: a code's parts are taken as served, not read as payee, reader or signer parts. */
    expect(() => servedPeopleOf([written({ payeeCode: { ...asServed(CODE), parts: { kind: 'nobody' } } })])).toThrow(
      "a join code's parts does not read as one"
    );
  });
});
