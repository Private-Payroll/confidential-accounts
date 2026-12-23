/** A test asset is backed by nothing, so it is refused on every network where real money settles, for every network the toolchain knows, with no way to answer otherwise without editing source. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { NETWORK as THE_NETWORK_THIS_BUILD_IS_ON, NETWORKS } from 'midnight-identity/network';
import {
  type Asset,
  assets as productAssets,
  aTestAssetMayExistOn,
  aTestAssetMayExistOnAKindOf,
  isATestAsset,
  ledgerFormOf,
  NETWORKS_WITH_A_TEST_TOKEN,
  NIGHT,
  refuseATestAssetOffItsNetwork,
  SEED_ASSETS,
  StaticAssetRegistry,
  testAssetsFor,
  testTokenOn
} from 'vaults-core/core/assets.js';
import { HEX64 } from 'vaults-core/core/crypto.js';
import { NETWORK_IDS, networkRecord } from 'vaults-core/core/networks.js';
import { afterEach, describe, expect, it } from 'vitest';

import {
  afterABuildForANetwork,
  assetsBuiltFor,
  TEST_NETWORK,
  TEST_NETWORK_COLOUR
} from '../testing/a-test-network.js';

afterEach(afterABuildForANetwork);

/** The networks where real money settles, asked of the records, so a new real network is tested by existing. */
const REAL_NETWORKS: readonly string[] = NETWORK_IDS.filter((id) => networkRecord(id).kind === 'real');

/** The registry's own source, and the same source with every comment blanked. */
const registrySource = readFileSync(
  fileURLToPath(new URL('../../packages/core/src/core/assets.js', import.meta.url)).replace(/\.js$/, '.ts'),
  'utf8'
);

/** Comments out, newlines kept, so a sentence promising no `process.env` is not read as code using it. */
const codeOnly = ((src: string): string => {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    const d = src[i + 1];
    if (c === '/' && d === '/') {
      while (i < src.length && src[i] !== '\n') {
        out += ' ';
        i++;
      }
      continue;
    }
    if (c === '/' && d === '*') {
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        out += src[i] === '\n' ? '\n' : ' ';
        i++;
      }
      out += '  ';
      i += 2;
      continue;
    }
    out += c;
    i++;
  }
  return out;
})(registrySource);

describe('§1 which networks a test asset may exist on, asked for every one of them', () => {
  it('EVERY network whose record says real money settles there gets no test asset', () => {
    // RED WHEN this list empties, making every assertion in the loop below vacuous.
    expect(REAL_NETWORKS.length).toBeGreaterThan(0);
    for (const real of REAL_NETWORKS) {
      // RED WHEN a network whose own record says real money settles there is admitted, by its name listed or its record's kind changed.
      expect(aTestAssetMayExistOn(real), real).toBe(false);
      expect(testAssetsFor(real), real).toEqual([]);
      expect(NETWORKS_WITH_A_TEST_TOKEN).not.toContain(real);
    }
  });

  it('AND THE KIND ALONE REFUSES IT, with the name list saying yes', () => {
    // The control for the kind: with no real network naming a test token a broken kind check would never show, so it is
    // driven on its own against a network whose record does name one.
    const listed = NETWORKS_WITH_A_TEST_TOKEN[0]!;
    expect(networkRecord(listed).kind).toBe('test');
    expect(aTestAssetMayExistOn(listed)).toBe(true);
    // RED WHEN the kind stops being consulted: the record names a test token here and only the kind handed in refuses.
    expect(aTestAssetMayExistOnAKindOf('real', listed)).toBe(false);
    expect(aTestAssetMayExistOnAKindOf('test', listed)).toBe(true);
    // RED WHEN the record's test token stops being consulted: a test network nobody minted on would get a row.
    for (const id of NETWORK_IDS.filter((n) => !NETWORKS_WITH_A_TEST_TOKEN.includes(n))) {
      expect(aTestAssetMayExistOnAKindOf('test', id), id).toBe(false);
    }
    for (const real of REAL_NETWORKS) {
      expect(NETWORKS_WITH_A_TEST_TOKEN.includes(real), real).toBe(false);
    }
  });

  it('every network this toolchain knows gets an answer, and only a network that minted a test token gets the row', () => {
    const allowed: string[] = [];
    for (const network of NETWORKS) {
      const rows = testAssetsFor(network);
      /* RED WHEN a network silently gets some other number of test rows. */
      expect(rows.length, network).toBe(aTestAssetMayExistOn(network) ? 1 : 0);
      if (rows.length > 0) allowed.push(network);
    }
    // RED WHEN the permitted set widens past the test networks whose own record names the token minted there.
    const minted = NETWORK_IDS.filter(
      (id) => networkRecord(id).kind === 'test' && networkRecord(id).testToken !== null
    );
    expect([...allowed].sort()).toEqual([...minted].sort());
    expect(allowed.length).toBeGreaterThan(0);
  });

  it('a network nobody has thought of is refused by DEFAULT, not admitted by default', () => {
    for (const invented of [
      '',
      ' ',
      'STAGENET',
      'stagenet2',
      'mainnet-2',
      'prod',
      'production',
      'stagenet ',
      'main',
      'localhost',
      'undefined',
      'null',
      'devnet',
      'testnet'
    ]) {
      // RED WHEN the rule is a deny-list: it answers yes for every name nobody wrote down, which is a future network's.
      expect(aTestAssetMayExistOn(invented), JSON.stringify(invented)).toBe(false);
      expect(testAssetsFor(invented), JSON.stringify(invented)).toEqual([]);
    }
  });
});

describe('§2 a registry carrying the row off its network does not build at all', () => {
  const theRow: Asset = {
    code: TEST_NETWORK_COLOUR,
    symbol: 'tUSD',
    name: 'Test Dollar',
    decimals: 6,
    ledger: { shielded: TEST_NETWORK_COLOUR, unshielded: null },
    enabled: true,
    sortOrder: 90
  };

  it('REFUSES the row on every network it may not exist on, whoever assembled the list', () => {
    for (const network of [...NETWORKS, 'prod', 'something-new']) {
      if (aTestAssetMayExistOn(network)) continue;
      // RED WHEN the seed is the only thing keeping the row off a network: a row can reach a registry many ways, and this refuses them all.
      /* The refusal names the asset by the symbol a person reads, never by its token. */
      expect(() => refuseATestAssetOffItsNetwork([theRow], network), network).toThrow('tUSD is a test asset');
      expect(() => refuseATestAssetOffItsNetwork([theRow], network), network).toThrow(
        /pays real people nothing at all/
      );
      /* RED WHEN the refusal offers a way to permit it, which is the thing that must not exist. */
      expect(() => refuseATestAssetOffItsNetwork([theRow], network), network).toThrow(
        /no setting that permits it and none may be added/
      );
    }
  });

  it('A TEST COLOUR IS REFUSED ON EVERY REAL NETWORK, WHICHEVER TEST NETWORK MINTED IT', () => {
    const colours = NETWORK_IDS.map((id) => networkRecord(id).testToken).filter((t): t is string => t !== null);
    expect(colours.length).toBeGreaterThan(0);
    for (const colour of colours) {
      /* RED WHEN a colour some test network minted is not known as a test asset. */
      expect(isATestAsset(colour), colour).toBe(true);
      const row: Asset = { ...theRow, code: colour, ledger: { shielded: colour, unshielded: null } };
      for (const real of REAL_NETWORKS) {
        /* RED WHEN a test colour reaches a network where real money settles. */
        expect(() => refuseATestAssetOffItsNetwork([row], real), `${colour} on ${real}`).toThrow(/is a test asset/);
      }
    }
  });

  it('DROPS NOTHING SILENTLY: it throws rather than returning a registry a row short', () => {
    // RED WHEN the refusal becomes a filter: a registry quietly missing an asset refuses a run for a reason nobody can find.
    let threw = false;
    try {
      refuseATestAssetOffItsNetwork([theRow], 'mainnet');
    } catch {
      threw = true;
    }
    expect(threw).toBe(true);
  });

  it('lets an ordinary registry build on any network, so the refusal is not a wall', () => {
    for (const network of [...NETWORKS, 'prod']) {
      /* RED WHEN the refusal fires on rows that are not test assets. */
      expect(
        () =>
          refuseATestAssetOffItsNetwork(
            SEED_ASSETS.filter((a) => !isATestAsset(a.code)),
            network
          ),
        network
      ).not.toThrow();
    }
  });

  // Whether the registry runs the refusal cannot be driven without the override this file proves absent, so the call is pinned as text.
  it('the registry constructor runs the refusal, so the seed is not the only thing checked', () => {
    /* RED WHEN the constructor stops calling it, which is how a hand-built list reaches a server. */
    expect(registrySource).toContain('refuseATestAssetOffItsNetwork(assets, THE_NETWORK_THIS_BUILD_IS_ON);');
    /* RED WHEN it is called with something other than the compiled-in constant. */
    expect(registrySource).not.toMatch(/refuseATestAssetOffItsNetwork\(assets, (?!THE_NETWORK)/);
    /* And an ordinary registry still builds on this build's own network. */
    expect(() => new StaticAssetRegistry([...SEED_ASSETS])).not.toThrow();
    /* RED WHEN the constructor stops refusing two rows that are one token. */
    expect(() => new StaticAssetRegistry([theRow, { ...theRow, symbol: 'ZZQ' }])).toThrow(
      /tUSD and ZZQ are the same token/
    );
  });
});

describe('§3 there is no way to answer the question differently without editing source', () => {
  it('reads the source it is meant to read', () => {
    /* RED WHEN this stops reading the registry, which would make §3 assert nothing. */
    expect(registrySource).toContain('export const SEED_ASSETS');
    expect(codeOnly).toContain('NETWORKS_WITH_A_TEST_TOKEN');
  });

  it('THE REGISTRY READS NO ENVIRONMENT, NO BUILD FLAG AND NO HOSTNAME', () => {
    // RED WHEN any of these appears in the registry: a configuration value could then walk past the refusal.
    for (const wayIn of [
      'process.env',
      'import.meta.env',
      'window.',
      'location.',
      'globalThis.',
      'readFileSync',
      'process.argv'
    ]) {
      expect(codeOnly, wayIn).not.toContain(wayIn);
    }
  });

  it('the network comes from the compiled-in constant and from nowhere else', () => {
    // RED WHEN a second source of the network name appears; the compiled constant is safe because an address carries its network.
    const imports = [...codeOnly.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
    // Two imports: the build's network constant and the network records; a third would be another thing this gate depends on.
    expect(imports).toEqual(['midnight-identity/network', './networks.js']);
    expect(codeOnly).toContain("import { NETWORK as THE_NETWORK_THIS_BUILD_IS_ON } from 'midnight-identity/network'");
    expect(codeOnly).toContain(
      "import { isNetworkId, NETWORK_IDS, type NetworkKind, networkRecord } from './networks.js'"
    );
    /* RED WHEN the registry reaches the one reader that consults a setting. */
    expect(codeOnly).not.toContain('endpointsOf');
    /* RED WHEN the permitted-network answer takes an argument with a default, which is an override. */
    expect(codeOnly).toContain('export const aTestAssetMayExistOn = (network: string): boolean =>');
    // RED WHEN the registry stops asking the network record for the kind and is told an answer instead.
    expect(codeOnly).toContain('aTestAssetMayExistOnAKindOf(networkRecord(network).kind, network)');
    // RED WHEN the seed is built with a literal network: identical on this build, wrong the day the pair moves, so it is asked of the text.
    expect(codeOnly).toContain('...testAssetsFor(THE_NETWORK_THIS_BUILD_IS_ON)');
    expect(codeOnly).not.toMatch(/testAssetsFor\(['"`]/);
    /* RED WHEN the constructor is told an answer rather than asking. */
    expect(codeOnly).not.toMatch(/refuseATestAssetOffItsNetwork\(assets, ['"`]/);
    // RED WHEN a network name appears in the registry: the records say what each network is, so it has no business knowing names.
    const names = [
      ...codeOnly.matchAll(/['"`](undeployed|preview|preprod|qanet|stagenet|mainnet|devnet|testnet)['"`]/g)
    ].map((m) => m[0]);
    expect(names).toEqual([]);
  });

  it("the product registry carries the compiled network's own test row when its record names one, and no other", () => {
    // RED WHEN the registry seeds a test row its network's record does not name, or leaves out the one it does.
    const named = testTokenOn(THE_NETWORK_THIS_BUILD_IS_ON);
    expect(
      productAssets
        .all()
        .filter((a) => isATestAsset(a.code))
        .map((a) => a.code)
    ).toEqual(named === null ? [] : [named]);
    expect(aTestAssetMayExistOn(THE_NETWORK_THIS_BUILD_IS_ON)).toBe(named !== null);
  });

  it('a build compiled for the test network seeds the row its record names', async () => {
    /* RED WHEN a build for a network whose record names a colour does not seed it. */
    const built = await assetsBuiltFor(TEST_NETWORK);
    expect(built.assets.find(TEST_NETWORK_COLOUR)).not.toBeNull();
  });
});

describe('§4 what the row says about itself, and what it must not say', () => {
  const row = testAssetsFor(TEST_NETWORK)[0]!;

  /** Stagenet's colour as measured off the chain, a second copy on purpose so the record cannot name a colour no chain minted. */
  const MEASURED_ON_STAGENET = 'abda184485c6abbbe4440d65b99ef88e0f79f61ec19af52a5bb0d91b4a824679'; // not-a-secret: the colour a mint produced on a public test network, published by the chain itself and readable by anyone; this is the asset's own identity and there is no other way to name it

  it('has a private form and NO public one, because nothing ever minted a public one', async () => {
    /* RED WHEN the row claims a public form, which is a payment no circuit can send. */
    expect(row.ledger.unshielded).toBeNull();
    expect(ledgerFormOf(row, 'unshielded').of).toBe('no-such-form');
    // RED WHEN stagenet's recorded colour or the registry's row stops being the measured one: a colour nothing minted fails after the approvals and fees.
    expect(networkRecord('stagenet').testToken).toBe(MEASURED_ON_STAGENET);
    expect(row.ledger.shielded).toBe(networkRecord(TEST_NETWORK).testToken);
    expect((await assetsBuiltFor(TEST_NETWORK)).ledgerTokenOf(TEST_NETWORK_COLOUR, 'shielded')).toBe(
      row.ledger.shielded
    );
  });

  it('THE VALUE THE GATE ACTUALLY GOT EQUALS WHAT THE SOURCE SAYS', async () => {
    // The value in use is compared with the source text, needing no build artefact, so it runs in a fresh clone.
    // RED WHEN the source constant moves and the build does not, or the build moves and the source does not.
    const { readFileSync: read } = await import('node:fs');
    const source = read(
      fileURLToPath(new URL('../../packages/identity/src/wallet/network.ts', import.meta.url)),
      'utf8'
    );
    // Anchored on the constant's own name, so a `NETWORK_DEFAULT` added above is not pinned instead.
    const stated = /export const NETWORK(?:\s*:\s*[A-Za-z]+)?\s*=\s*'([a-z]+)'/.exec(source)?.[1];
    expect(stated, 'the source states no network constant this can read').toBeTruthy();
    expect(THE_NETWORK_THIS_BUILD_IS_ON).toBe(stated);
    // RED WHEN this test starts needing a build artefact again, which a published clone does not have.
    const own = read(fileURLToPath(import.meta.url), 'utf8');
    // Assembled rather than written, so this file does not contain the string it checks for.
    expect(own).not.toContain(['packages', 'identity', 'lib'].join('/'));
  });

  it('is six decimals, a ledger token, and on midnight, which is the path a real one will take', () => {
    /* RED WHEN the row stops exercising the same parsing and printing path a real stablecoin will. */
    expect(row.decimals).toBe(6);
    /* RED WHEN the row is identified by anything but its token, or shows anything but its symbol. */
    expect(row.code).toMatch(HEX64);
    expect(row.ledger.shielded).toBe(row.code);
    expect(row.symbol).toBe('tUSD');
  });

  it('is the only asset a private payment can be made in, and NIGHT is still not one', async () => {
    const built = await assetsBuiltFor(TEST_NETWORK);
    /* RED WHEN a second asset gains a private form without an argument for it. */
    expect(
      built.assets
        .all()
        .filter((a) => built.privateForm(a).of === 'available')
        .map((a) => a.code)
    ).toEqual([TEST_NETWORK_COLOUR]);
    /* RED WHEN NIGHT is given a private form. There is no private NIGHT on this platform. */
    expect(built.assets.require(NIGHT).ledger.shielded).toBeNull();
  });
});
