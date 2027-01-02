# Confidential Accounts

[![check](https://github.com/Private-Payroll/confidential-accounts/actions/workflows/ci.yml/badge.svg)](https://github.com/Private-Payroll/confidential-accounts/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![Compact](https://img.shields.io/badge/Compact-pinned-informational.svg)](.github/checks/toolchain.mjs)
[![Tests](https://img.shields.io/badge/tests-see%20CI-informational.svg)](#tests)

An M-of-N account layer for the Midnight Network, and the first product built on it: confidential
stablecoin payroll.

The account is the primitive. Payroll proves the primitive is useful. Everything after payroll is a
plug-in.

## Quick start

This runs the tests on your own machine. It touches no chain and spends nothing.

What you need:

- **The Node.js and npm that `package.json` names under `devEngines`**, which refuses any other.
  `.nvmrc` names the Node one for version managers.
- **macOS or Linux**, x64 or arm64, with `bash` and `unzip`. No Compact compiler is published for
  Windows.
- **An internet connection.** Setup downloads the packages, the Compact compiler, a Chromium for the
  browser tests, Midnight's public proving parameters and the network's shielded circuits.
- **Disk.** The contracts' proving keys are about 2.6 GB, the copies the wallet's tests prove with
  another 1.5 GB, the installed packages about 0.9 GB and the browser about 0.65 GB (the last two
  measured on Linux). The downloaded parameters are not measured. Have 7 GB or more free.
- **Memory.** Some test files grow to about 2 GB each. On a 32 GB Mac the suite, six files at a time,
  peaked near 13 GB. With less memory, run fewer at once: `npm test -- --maxWorkers=2`.
- **Time.** On that Mac the suite took about 23 minutes. Building the proving keys is the long part of
  setup and has not been timed on a fresh machine.

Clone it and go into the folder:
`git clone https://github.com/Private-Payroll/confidential-accounts.git && cd confidential-accounts`.
Then:

```bash
npm ci           # the packages, exactly as locked
npm run setup    # the compiler, Chromium, the contracts with their keys, the built packages
npm test         # compile, build, typecheck, then the whole suite
```

The tests start their own PostgreSQL on port 54329; set `TEST_POSTGRES_PORT` if something else uses
it. PostgreSQL refuses to run as root, so run the tests as an ordinary user. No `.env` file is needed
for them.

On Linux, if Chromium does not start, `npx playwright install-deps chromium` installs the system
libraries it needs.

Running the product against a chain is not covered by this page yet.

## Why this exists

Midnight has no account abstraction. The Foundation's wallet documentation classifies every wallet by
custody model, and the smart contract row is empty across browser, mobile, CLI and agent. Every
shipped wallet is single-signer self-custody.

So no business can hold funds on Midnight the way businesses actually hold funds, which is jointly,
under a policy, with an audit trail.

Porting a Safe would not fix it. On a transparent chain a Safe publishes every owner, every approval
and every balance. On Midnight we can do what Safe cannot.

|           | Safe on a transparent chain | Here                                                                  |
| --------- | --------------------------- | --------------------------------------------------------------------- |
| Owners    | Every address public        | A blinded commitment for each signer. How many there are is public    |
| Approvals | Name the signer             | A nullifier: a distinct authorised signer approved, not which one     |
| Proposals | Public                      | A commitment to the content; the kind and number of payees show       |
| Balance   | Public                      | The account holds none. A vault's public-token balance is public      |
| Payments  | Public                      | Private: a shielded transfer. Public: recipient and amount both show  |
| Threshold | Public                      | Public here too, deliberately: it is what makes the account auditable |

## How it works

- **Signers never need the network's fee token.** A fee payer that the operator runs pays network
  fees. Without one the service only reads.
- **Signers share confidential state** through a viewing key wrapped to each of them, with a
  commitment on chain. Midnight has no primitive for this, so the account layer supplies it.
- **The chain learns that a threshold was met, not who met it.**
- **One commitment scheme for account state.** It is defined once in the contract, so the product
  and the tests cannot disagree about how a state is committed.

Those four properties are the difference between this and a Safe clone. They are enforced in
`contracts/src/ConfidentialAccount.compact`, `contracts/src/Vault.compact` and
`packages/identity/`, so read those before changing any of them; `contracts/test/` is where they
are held to, and it is the shortest route to what each one actually means.

## Current state

| Layer                      | State                                                                     |
| -------------------------- | ------------------------------------------------------------------------- |
| Cryptography               | ed25519, x25519, AES-256-GCM, all `@noble`. Passkeys via WebAuthn         |
| Account, policy, payroll   | Built                                                                     |
| Identity and multi-tenancy | Built. A wallet signs in. There is no sign-in password                    |
| Key custody                | Built. `packages/identity` derives and holds keys; see its `SECURITY.md`  |
| Web and wallet application | Built. `apps/web` and `apps/wallet`                                       |
| Token converter page       | Built. `apps/converter`, for test networks                                |
| Contracts                  | The account, the vault and the registry. Their circuits are tested        |
| Ledger and proofs          | The product runs against a chain. The simulation is for tests             |
| Network                    | Built for Midnight preprod, a test network. Do not use it with real money |
| Plug-ins                   | Not built                                                                 |
| Release                    | None yet                                                                  |

A company's account contract is installed in steps from the founding signer's browser. The circuits
for helper grants are not installed (`packages/core/src/midnight/deferral.ts`).

An earlier version of the account contract was deployed to Midnight Stagenet on 28 August 2026. The
contracts have changed since, so its figures are not repeated here.

## Tests

`npm test` compiles the contracts, builds the shared packages, runs every typecheck and then the whole
suite. The checks run it on every pull request and every push to `main`. The file and assertion counts are on the run rather than written
down here, because a number typed into a README is a number nothing keeps true.

The tests on the money path read proving and verifier keys. Without them they fail rather than skip,
and `npm run setup` builds them. The one run allowed without keys is the `test` job of the checks,
whose keyed tests the `keys` job runs, on a pull request that can break them and every night. A few tests wait for something a clone cannot
make, such as a funded identity on a test network, and skip themselves naming it.

## Layout

```
contracts/          Compact source: the account, the vault and the registry
packages/core/      the rules and chain code the service and both web applications share
packages/identity/  the key library. its own manifest, its own SECURITY.md
packages/web-shared/ browser code both web applications share. holds the keys the page keeps from the server
packages/ui/        the web applications' components
src/                the service. Express, with auth and membership gates on every route
apps/web/           the web application. React, its source under src/
apps/wallet/        the wallet application. React, its source under src/
apps/converter/     the token converter's page, which makes a public token private and back. React, its source under src/
scripts/            the build, the checks, and the tools that measure them
lint/               the linter and formatter, with an install of their own
.github/            the checks that run on every push
```

## The contracts

The compiler version and the language version it accepts are different numbers, and a mismatch fails
with an unhelpful `language version X mismatch`. **`.github/checks/toolchain.mjs` declares which
compiler this repository is built with, and it is the only place that does.** `npm run fetch:compiler`
installs exactly that one, and `npm run setup` starts with it.

```bash
npm run compact:fast               # every contract, without keys, seconds
npm run compact                    # the account and the registry, with keys
npm run compact:vault -- --full    # the vault, with keys
```

A quick compile leaves a build with keys as it is while the contract's code is unchanged.

## Rules

Not style preferences. Breaking one turns this into a normal SaaS app that mentions a blockchain.

- **The server holds no key that opens a company's records.** No viewing keys, no signer secrets and
  no sign-in password: a wallet signs in, and the key that unseals a person's keyring is made on their
  own device. The service holds no key that can change a company's contract or sign for one.
- **`packages/core/src/core/` stays isomorphic.** No `node:*`, no `Buffer`. `scripts/browser-graph.ts` checks the files
  of it the web app reaches.
- **Midnight stays behind `Ledger`.** Nothing above the boundary knows which
  implementation is running.
- **A future plug-in may propose and may never execute.** It never receives the viewing key. No
  plug-in system is built.
- **Errors do not leak existence.** A foreign account and a missing account return the same 404, so
  the product cannot be used to find out who its customers are.

## Next

1. A first release.
2. Plug-ins, run outside the service's process.
3. A deployed environment.

## Proving

Proving runs where the private data already is. The wallet proves in the browser, with
Midnight's WebAssembly prover, in a background worker (`packages/core/src/midnight/wasm-proving.ts`). The web
application proves nothing. A company can choose a proof server of its own for its payments, and for
nothing else: [Run your own proof server](docs/run-your-own-proof-server.md) says what that server is told. The service
proves nothing. The scripts that hold a wallet use a
proof server on `MIDNIGHT_PROVER_PORT`: run the image named in `.github/checks/toolchain.mjs`.
