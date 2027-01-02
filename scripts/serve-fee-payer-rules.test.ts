/** The fee payer's process refuses to start on anything it can know before a wallet is brought up, and names all of it at once. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { FEE_CEILING_SETTING } from 'vaults-core/midnight/fee-ceiling.js';
import { describe, expect, it } from 'vitest';

import { FEE_PAYER_PORT_SETTING, FEE_PAYER_SECRET_SETTING, FEE_PAYER_SEED_SETTING } from '../src/settings.js';
import { FEE_PAYER_HOST, feePayerSetupFrom } from './serve-fee-payer-rules.js';

const ROOT = '/deployment';
const good = {
  [FEE_PAYER_SEED_SETTING]: '/deployment/fee-payer.seed',
  [FEE_PAYER_PORT_SETTING]: '6310',
  [FEE_PAYER_SECRET_SETTING]: 'not-a-secret: a test literal of enough length',
  [FEE_CEILING_SETTING]: '20000'
};
const everywhere = () => true;

/** Every refusal of a setup, one to a line; a setup that starts fails the case. */
const refusalsOf = (setup: ReturnType<typeof feePayerSetupFrom>): string => {
  if (!('refusals' in setup)) throw new Error('the fee payer started');
  return setup.refusals.join('\n');
};

describe('what the fee payer needs before it brings a wallet up', () => {
  /* RED WHEN: any setting is dropped from the setup. */
  it('starts with the settings it needs', () => {
    expect(feePayerSetupFrom(good, ROOT, everywhere)).toEqual({
      port: 6310,
      seedFile: '/deployment/fee-payer.seed',
      secret: good[FEE_PAYER_SECRET_SETTING],
      ceiling: { perTransaction: 20_000n }
    });
  });

  /* RED WHEN: the named seed file is not the one used, so the wallet that pays cannot be swapped. */
  it('pays from the seed its settings name', () => {
    const s = feePayerSetupFrom({ ...good, [FEE_PAYER_SEED_SETTING]: '/elsewhere/payer.seed' }, ROOT, everywhere);
    expect(s).toMatchObject({ seedFile: '/elsewhere/payer.seed' });
  });

  /* RED WHEN: a named seed file that is not there is accepted. */
  it('refuses a seed file that is not there', () => {
    const s = feePayerSetupFrom(good, ROOT, () => false);
    expect('refusals' in s, 'a fee payer started without its seed').toBe(true);
    expect(refusalsOf(s)).toMatch(/no seed for the wallet that pays/);
  });

  /*
   * RED WHEN: the seed gets a default. The likely default is the seed other scripts on this machine pay from, and two
   * processes would then spend from one wallet.
   */
  it('has no default seed', () => {
    const { [FEE_PAYER_SEED_SETTING]: _unset, ...rest } = good;
    const s = feePayerSetupFrom(rest, ROOT, everywhere);
    expect('refusals' in s, 'a fee payer started with a seed nobody named').toBe(true);
    expect(refusalsOf(s)).toMatch(new RegExp(`${FEE_PAYER_SEED_SETTING} is not set`));
  });

  /* RED WHEN: the refusals stop at the first, or any one of the four checks is removed. */
  it('names everything missing in one go', () => {
    const s = feePayerSetupFrom({}, ROOT, () => false);
    expect(refusalsOf(s).split('\n')).toHaveLength(4);
    expect(refusalsOf(s)).toContain(FEE_PAYER_PORT_SETTING);
    expect(refusalsOf(s)).toContain(FEE_PAYER_SECRET_SETTING);
    expect(refusalsOf(s)).toContain(FEE_PAYER_SEED_SETTING);
    expect(refusalsOf(s)).toContain(FEE_CEILING_SETTING);
  });

  /* RED WHEN: the port or secret checks are loosened. */
  it('refuses a port that is not one and a secret that is too short', () => {
    for (const port of ['0', '65536', 'http', '-1', '', '1e3', '0x10', '80.5']) {
      const s = feePayerSetupFrom({ ...good, [FEE_PAYER_PORT_SETTING]: port }, ROOT, everywhere);
      expect('refusals' in s, port).toBe(true);
    }
    const s = feePayerSetupFrom({ ...good, [FEE_PAYER_SECRET_SETTING]: 'x'.repeat(31) }, ROOT, everywhere);
    expect('refusals' in s, 'a 31-character secret was accepted').toBe(true);
    expect(refusalsOf(s)).toMatch(/too short/);
  });

  /* RED WHEN: the refusal prints the secret it refused. */
  it('never prints the secret', () => {
    const secret = 'short-but-secret';
    const s = feePayerSetupFrom({ ...good, [FEE_PAYER_SECRET_SETTING]: secret }, ROOT, everywhere);
    expect('refusals' in s, 'a short secret was accepted').toBe(true);
    expect(refusalsOf(s)).not.toContain(secret);
  });
});

describe('the process itself, read rather than run', () => {
  const text = readFileSync(join(import.meta.dirname, 'serve-fee-payer.ts'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

  /* RED WHEN: the service is served on anything but loopback. */
  it('listens on loopback only', () => {
    expect(FEE_PAYER_HOST).toBe('127.0.0.1');
    expect(text).toMatch(/\.listen\(\s*setup\.port\s*,\s*FEE_PAYER_HOST\b/);
    expect(text.match(/\.listen\(/g)).toHaveLength(1);
  });

  /* RED WHEN: a wallet is brought up before the settings are checked. */
  it('checks its settings before it brings a wallet up', () => {
    const check = text.indexOf('feePayerSetupFrom(');
    const bringUp = text.indexOf('heldFeePayer(');
    expect(check).toBeGreaterThan(-1);
    expect(bringUp).toBeGreaterThan(check);
  });

  /* RED WHEN: its wallet is held another way than the application's own payer, so nothing builds it again when it loses DUST. */
  it('builds one fee payer, over a held wallet, through the shared construction with the ceiling', () => {
    expect(text.match(/feePayerHeldOver\(/g)).toHaveLength(1);
    expect(text).not.toMatch(/bringUpWallet/);
    expect(text).toMatch(/feePayerHeldOver\([\s\S]*?setup\.ceiling\s*,?\s*\)/);
    expect(text).not.toMatch(/new WalletFeeSponsor/);
  });
});
