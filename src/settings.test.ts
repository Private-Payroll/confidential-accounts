/** The service's settings: what each is when nobody sets it, what is refused when one it needs is missing, and the example. */
import { SERVICE_PORT } from 'vaults-core/core/service-address.js';
import { describe, expect, it, vi } from 'vitest';

import {
  exampleSettings,
  FEE_PAYER_SEED_SETTING,
  requiredSettingsMissing,
  settingNames,
  settingsFrom,
  TOKEN_SETTINGS
} from './settings.js';

const [tokenSetting] = TOKEN_SETTINGS;

describe('the settings, parsed', () => {
  it('fills in each default when the environment names nothing', () => {
    // RED WHEN: a default changes, or a switch is on in an environment that never asked for it.
    expect(settingsFrom({})).toEqual({
      PORT: SERVICE_PORT,
      SERVE: true,
      ALLOW_SIMULATED_COMPANY_ADDRESS: false,
      ALLOW_WEB_CONSOLE_SINK: false,
      MIDNIGHT_PARAMS_DIR: '.midnight/params',
      MIDNIGHT_PROVER_PORT: 6301,
      REFUSAL_LOG: expect.stringMatching(/^logs\/REPORT-REFUSALS\.txt$/u),
      WEB_CONSOLE_LOG: expect.stringMatching(/^logs\/REPORT-WEB-CONSOLE\.txt$/u)
    });
  });

  it('reads a port as a number, and a switch as on only for the one value that turns it', () => {
    // RED WHEN: a development switch is on for anything but 1, or the service stops listening for anything but 0.
    expect(settingsFrom({ PORT: '0' }).PORT).toBe(0);
    for (const off of ['', '0', 'true', 'yes'])
      expect(settingsFrom({ ALLOW_SIMULATED_COMPANY_ADDRESS: off }).ALLOW_SIMULATED_COMPANY_ADDRESS, off).toBe(false);
    expect(settingsFrom({ ALLOW_SIMULATED_COMPANY_ADDRESS: '1' }).ALLOW_SIMULATED_COMPANY_ADDRESS).toBe(true);
    expect([settingsFrom({ SERVE: '0' }).SERVE, settingsFrom({ SERVE: '' }).SERVE]).toEqual([false, true]);
  });

  it('takes a blank value for an unset one', () => {
    // RED WHEN: a line left empty moves the service to a random port, or gives a report no name, so nothing is kept in it.
    const blank = Object.fromEntries(settingNames().map((name) => [name, '  ']));
    expect(settingsFrom(blank)).toEqual(settingsFrom({}));
  });

  it('refuses a port that is not one, by its name', () => {
    // RED WHEN: a port Node would refuse later, naming no setting, or would read as another one, is let through.
    for (const bad of ['abc', '-1', '80.5', '99999'])
      expect(() => settingsFrom({ PORT: bad }), bad).toThrow(/^PORT must be a port: a whole number from 0 to 65535/u);
    expect(() => settingsFrom({ PORT: 'x', MIDNIGHT_PROVER_PORT: 'y' })).toThrow(
      /^PORT and MIDNIGHT_PROVER_PORT must/u
    );
  });

  it("reads this process's environment as it is when it is asked", () => {
    // RED WHEN: a parse is kept from before `.env` was loaded, or before a test named its own file.
    vi.stubEnv('WALLET_ORIGIN', 'https://wallet.example');
    expect(settingsFrom().WALLET_ORIGIN).toBe('https://wallet.example');
    vi.unstubAllEnvs();
  });

  it('leaves the private state password out of what a process holds', () => {
    // RED WHEN: the password is parsed with the rest, and so sits in the settings for the life of the process.
    const parsed = settingsFrom({ MIDNIGHT_PRIVATE_STATE_PASSWORD: 'not-a-secret: a test literal' });
    expect(JSON.stringify(parsed)).not.toContain('a test literal');
  });
});

describe('what the service needs and was not given', () => {
  const all = {
    DATABASE_URL: 'postgres://u@h/d',
    MIDNIGHT_PROVER_URL: 'http://127.0.0.1:1',
    ...Object.fromEntries([...TOKEN_SETTINGS].map((name) => [name, 'aTestProjectToken']))
  };

  it('names every one at once', () => {
    // RED WHEN: the refusal stops at the first missing setting, or takes a blank line for a value.
    const said = requiredSettingsMissing({ DATABASE_URL: '  ' });
    expect(said).toContain('DATABASE_URL is not set');
    expect(said).toContain('MIDNIGHT_PROVER_URL is not set');
  });

  it('says nothing when each has a value, and names only the one without', () => {
    // RED WHEN: a setting the service starts without today is made one it needs.
    expect(requiredSettingsMissing(all)).toBe('');
    const said = requiredSettingsMissing({ ...all, MIDNIGHT_PROVER_URL: undefined });
    expect(said.match(/\S+ is not set/gu)).toEqual(['MIDNIGHT_PROVER_URL is not set']);
  });
});

describe('the example', () => {
  const lines = exampleSettings().split('\n');

  it('is the file `.env.example`, byte for byte', async () => {
    // RED WHEN: the file is edited by hand, or a setting is added or changed and the file is not written again (vitest -u).
    await expect(exampleSettings()).toMatchFileSnapshot('../.env.example');
  });

  it('says of every setting whether it is required, its default and whether it is secret', () => {
    // RED WHEN: a setting is left out of the example, or its line stops saying one of the three.
    const names = settingNames();
    for (const read of ['APP_ORIGIN', 'DATABASE_URL', 'PORT', FEE_PAYER_SEED_SETTING, tokenSetting])
      expect(names, 'the list names too little to hold anything').toContain(read);
    for (const name of names)
      expect(
        lines.filter((l) => new RegExp(`^# ${name}: (Required|Optional|Never here)[,.]`, 'u').test(l)),
        name
      ).toHaveLength(1);
    expect(lines).toContain('# DATABASE_URL: Required, secret.');
    expect(lines).toContain(`# PORT: Optional, ${SERVICE_PORT} when unset.`);
    expect(lines).toContain('# MIGRATION_DATABASE_URL: Never here, secret.');
  });

  it('gives a value to nothing: what must be filled in is empty, and the rest is commented out', () => {
    // RED WHEN: the example sets a value, so a copy of it configures something nobody chose; or it names a network.
    const set = lines.filter((l) => l !== '' && !l.startsWith('#'));
    expect(
      set.every((l) => /^[A-Z_]+=$/u.test(l)),
      set.join()
    ).toBe(true);
    expect(set).toContain('MIDNIGHT_NETWORK_ID=');
  });
});
