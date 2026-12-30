/** The company's choice of where its payments are proved, sealed as one of its records and opened as no other. */
import { describe, expect, it } from 'vitest';

import { newSymmetricKey, unwrapKey } from '../core/crypto.js';
import { recordsKeypairFrom } from './company-nonce-secret.js';
import {
  COMPANY_PROVER_RECORD,
  type CompanyProver,
  companyProverOf,
  HOSTED_PROVERS,
  ON_THIS_DEVICE,
  openCompanyProver,
  type ProverChoice,
  provingServiceNamed,
  sealCompanyProver
} from './company-prover-record.js';
import { COMPANY_WRAP_ID, openedWithTheCompanyKey, OUR_SERVICE, sealCompanyService } from './company-service-record.js';

const CO = 'acc_prover';
const KEY = newSymmetricKey();
const SEAT = recordsKeypairFrom(new Uint8Array(32).fill(7));
const LEAF = 'a1'.repeat(32);
const keyAt = (epoch: number) => {
  if (epoch !== 0) throw new Error('not held');
  return KEY;
};
const ME = {
  signerId: LEAF,
  keyOf: (w: Parameters<typeof unwrapKey>[0]) => unwrapKey(w, SEAT.secret),
  companyCopy: openedWithTheCompanyKey(CO, keyAt)
};
const OWN: CompanyProver = { prover: 'own', at: 'https://prover.example.com' };
const said = (choice: CompanyProver, over: string | null = null): ProverChoice => ({
  choice,
  signedAt: 1_700_000,
  over
});
const sealedAs = (choice: ProverChoice, version = 1) =>
  sealCompanyProver({
    company: CO,
    version,
    sealing: { key: KEY, epoch: 0 },
    choice,
    signers: [{ id: LEAF, wrappingPublicKey: SEAT.publicKey }]
  });

describe('THE CHOICE OF WHERE PAYMENTS ARE PROVED', () => {
  it('opens as it was signed, for a seat it was sealed to and for a holder of the company key', () => {
    for (const choice of [ON_THIS_DEVICE, OWN, { prover: 'hosted', id: 'midnight' } as const]) {
      const rec = sealedAs(said(choice, 'ab'.repeat(32)));
      /* RED WHEN: the time it was signed at or the version it was made over is left out of what is sealed. */
      expect(openCompanyProver(rec, ME)).toEqual(said(choice, 'ab'.repeat(32)));
      expect(openCompanyProver(rec, { ...ME, signerId: 'b2'.repeat(32) })).toEqual(said(choice, 'ab'.repeat(32)));
    }
  });

  it('opens as no other record, version or company', () => {
    const rec = sealedAs(said(OWN));
    /* RED WHEN: a version filed under another number, record or company is read as this one. */
    expect(() => openCompanyProver({ ...rec, version: 2 }, ME)).toThrow(/another record or version/u);
    expect(() => openCompanyProver({ ...rec, company: 'acc_other' }, ME)).toThrow(/another record or version/u);
    const service = sealCompanyService({
      company: CO,
      version: 1,
      sealing: { key: KEY, epoch: 0 },
      choice: OUR_SERVICE,
      signers: [{ id: LEAF, wrappingPublicKey: SEAT.publicKey }]
    });
    expect(() => openCompanyProver(service, ME)).toThrow(/not the company's choice of where payments are proved/u);
    expect(() => openCompanyProver({ ...service, ...COMPANY_PROVER_RECORD }, ME)).toThrow(/another record or version/u);
  });

  it('takes only a secure site named alone, and nothing beside what a choice says', () => {
    /* RED WHEN: a payment's secrets could be sent in the clear, to a number, to this device, or to a page of a site. */
    for (const at of ['http://a.example', 'https://10.0.0.1', 'https://localhost', 'https://a.example/prove', ''])
      expect(companyProverOf({ prover: 'own', at }), at).toBeNull();
    for (const v of [
      null,
      {},
      { prover: 'ours' },
      { prover: 'device', at: 'https://a.example' },
      { prover: 'hosted', id: 'A b' }
    ])
      expect(companyProverOf(v)).toBeNull();
    expect(() => sealedAs(said({ prover: 'own', at: 'http://a.example' }))).toThrow(
      /not a place a company can choose/u
    );
    expect(() => sealedAs({ ...said(OWN), signedAt: 0 })).toThrow(/not a place a company can choose/u);
    expect(() => sealedAs({ ...said(OWN), over: 'x' })).toThrow(/not a place a company can choose/u);
  });

  it('is sealed to somebody, and never to a seat named as the company key', () => {
    const to = (signers: Parameters<typeof sealCompanyProver>[0]['signers']) => () =>
      sealCompanyProver({ company: CO, version: 1, sealing: { key: KEY, epoch: 0 }, choice: said(OWN), signers });
    /* RED WHEN: a choice is filed that no signer can open, or one seat's copy could stand in for the company's. */
    expect(to([])).toThrow(/sealed to nobody/u);
    expect(to([{ id: COMPANY_WRAP_ID, wrappingPublicKey: SEAT.publicKey }])).toThrow(/kept for the company's key/u);
  });
});

describe('THE HOSTED SERVICES', () => {
  it('are read from one list, and one with no address on a network is not offered there', () => {
    /* RED WHEN: Midnight's service is offered before it has an address. */
    for (const h of HOSTED_PROVERS)
      for (const n of ['undeployed', 'preprod', 'mainnet'])
        expect(provingServiceNamed({ prover: 'hosted', id: h.id }, n)).toEqual({ name: h.name, at: null });
    const list = [{ id: 'other', name: 'Other', at: { preprod: 'https://prove.example' } }];
    const named = (id: string, n: string) => provingServiceNamed({ prover: 'hosted', id }, n, list);
    expect(named('other', 'preprod')).toEqual({ name: 'Other', at: 'https://prove.example' });
    expect(named('other', 'mainnet')).toEqual({ name: 'Other', at: null });
    expect(named('gone', 'preprod')).toEqual({ name: 'gone', at: null });
    expect(provingServiceNamed({ prover: 'own', at: 'https://a.example' }, 'mainnet', list)).toEqual({
      name: 'https://a.example',
      at: 'https://a.example'
    });
    expect(named('other', 'toString').at).toBeNull();
  });

  it('carry addresses the address rule takes', async () => {
    const { serviceAddressRefusal } = await import('./company-service-record.js');
    /* RED WHEN: a hosted service is listed at an address a company's own server could not have. */
    for (const h of HOSTED_PROVERS) for (const at of Object.values(h.at)) expect(serviceAddressRefusal(at)).toBeNull();
  });
});
