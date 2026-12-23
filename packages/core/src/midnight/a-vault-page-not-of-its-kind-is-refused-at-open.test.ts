/** A sealed vault page opens only as the page its kind holds; one that does not read as its kind is refused. */
import { describe, expect, it } from 'vitest';

import { canonical, newSymmetricKey, newWrappingKeypair, seal, wrapKey } from '../core/crypto.js';
import {
  openPool,
  paddedToABucket,
  type PoolSigner,
  type SealedPool,
  sealPool,
  VaultPoolUnreadable
} from './vault-pool.js';

const VAULT = 'ab'.repeat(32);
const KEYS = newWrappingKeypair();
const ADA: PoolSigner = { id: 'sgn_a', wrappingPublicKey: KEYS.publicKey };

const COIN = { nonce: '11'.repeat(32), token: '9b'.repeat(32), value: 1_000n };

describe('A VAULT PAGE IS READ AS ITS KIND AT OPEN', () => {
  it('opens each kind of page that reads as its kind', () => {
    const pool = sealPool(VAULT, { notes: [COIN] }, [ADA], 1);
    expect(openPool(pool, ADA.id, KEYS.secret)).toEqual({ notes: [COIN] });
    const deposits = sealPool(VAULT, { notes: [] }, [ADA], 1, 'deposit-journal');
    expect(openPool(deposits, ADA.id, KEYS.secret, { record: 'deposit-journal' })).toEqual({ notes: [] });
    const payments = sealPool(VAULT, { attempts: [] }, [ADA], 1, 'payment-journal');
    expect(openPool(payments, ADA.id, KEYS.secret, { record: 'payment-journal' })).toEqual({ attempts: [] });
  });

  it('refuses a pool whose note carries its value as text, not an amount', () => {
    // @ts-expect-error a note whose value is text: the page is deliberately not a pool's
    const page = sealPool(VAULT, { notes: [{ ...COIN, value: '1000' }] }, [ADA], 1);
    /* RED WHEN: the pool's page is handed on as it opened, not read as a pool of notes. */
    expect(() => openPool(page, ADA.id, KEYS.secret)).toThrow(VaultPoolUnreadable);
    expect(() => openPool(page, ADA.id, KEYS.secret)).toThrow('what it opened does not read as the pool');
  });

  it('refuses a deposit journal whose lines are not a list', () => {
    // @ts-expect-error lines that are not a list: the page is deliberately not a deposit journal's
    const page = sealPool(VAULT, { notes: 'none' }, [ADA], 1, 'deposit-journal');
    /* RED WHEN: a deposit journal is handed on without its lines read as a list. */
    expect(() => openPool(page, ADA.id, KEYS.secret, { record: 'deposit-journal' })).toThrow(
      'what it opened does not read as the deposit-journal'
    );
  });

  it('refuses a payment journal whose attempts are not a list', () => {
    // @ts-expect-error attempts that are not a list: the page is deliberately not a payment journal's
    const page = sealPool(VAULT, { attempts: {} }, [ADA], 1, 'payment-journal');
    /* RED WHEN: a payment journal is handed on without its attempts read as a list. */
    expect(() => openPool(page, ADA.id, KEYS.secret, { record: 'payment-journal' })).toThrow(
      'what it opened does not read as the payment-journal'
    );
  });

  it('refuses what opens as a list, not a record', () => {
    /* Sealed by hand: sealPool spreads its page into a labelled record, so it cannot seal a list. */
    const key = newSymmetricKey();
    const page: SealedPool = {
      vault: VAULT,
      version: 1,
      sealed: seal(paddedToABucket(canonical([COIN])), key),
      wrapped: [{ signerId: ADA.id, wrapped: wrapKey(key, KEYS.publicKey) }]
    };
    /* RED WHEN: a list is read as a record of its index keys. */
    expect(() => openPool(page, ADA.id, KEYS.secret, { unlabelled: 'accept' })).toThrow(
      'what it opened is not a record'
    );
  });
});
