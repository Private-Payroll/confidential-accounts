# Contributing

This is software that moves other people's salaries. The checks here are unusually strict and they
refuse rather than warn. That is deliberate, and the point of this page is that you meet each refusal
here rather than ten minutes into a run on somebody else's machine.

**Each claim below names the file that decides it.** If a command here does not do what it says, that is a defect worth reporting.

## A clone, from nothing to a green suite

The quick start in `README.md` is the whole of it: `npm ci`, `npm run setup`, `npm test`. The automated
checks run the same npm scripts (`.github/workflows/ci.yml` and `.github/actions/build/action.yml`), on
a machine that has never built this before.

To run one test file after setup: `npm run test:run -- <path to the file>`. It skips the compile and
typecheck steps that `npm test` runs first.

The linter and the formatter have an install of their own. Run `npm run lint:install` once before
`npm run lint`, `npm run format:check` or `npm run test:checks`.

**The compiler version is decided in one place: `.github/checks/toolchain.mjs`.** `npm run fetch:compiler`
installs that version, the compile scripts read the expected version out of that file rather than
repeating it, and the automated checks fetch it on every push. Nothing else may decide it; anything else
that states a version is a copy, and a copy is a thing that goes stale. The compiler's own version number
and the language version it accepts are different numbers, and a mismatch reports the second, which is
why nothing here is allowed to write the version down twice.

`npm test` is `vitest run`, and `pretest` runs ahead of it: `npm run compact:fast`, the package builds,
then every typecheck.

## The commands the checks run

| job         | commands                                                                                                                                                                         |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| every build | `npm run fetch:compiler`, `npm ci`, `npm run build:clone`                                                                                                                        |
| `compile`   | `npm run check:consumer`                                                                                                                                                         |
| `typecheck` | `npm run typecheck:scripts`, `npm run typecheck`, `npm run typecheck:members`                                                                                                    |
| `test`      | `npm run setup:browser`, `npm run test:run -- --project=<name>`                                                                                                                  |
| `keys`      | `npm run setup:keys`, `npm run test:run -- <files>`                                                                                                                              |
| `rules`     | `npm ci`, `npm run lint:install`, `npm run test:checks`                                                                                                                          |
| `lint`      | `npm run lint:install`, `npm run lint`, `npm run format:check`, `npm run check:config-comments`, `npm run check:vendored`, `npm run check:suppressions`, `npm run check:harness` |
| `message`   | `npm run check:message`                                                                                                                                                          |

The names of the test projects are in `vitest.projects.ts`, which the `test` job reads them from.

## Which typechecks there are

The service, the scripts and every workspace member are TypeScript projects of their own, and a change that satisfies one
can break another:

| command                     | project                                                                  |
| --------------------------- | ------------------------------------------------------------------------ |
| `npm run typecheck`         | `tsconfig.json`: `src/`                                                  |
| `npm run typecheck:scripts` | `tsconfig.scripts.json`: `scripts/`, `contracts/test/` and their imports |
| `npm run typecheck:members` | every workspace member's own `tsconfig.json`                             |

Run all three before you open a pull request. The automated checks run them as a matrix, so
the page shows one mark for each and a failure names the project rather than one file in a long list.

## What a file may import

The service at the root and every workspace member have a `package.json` of their own, and each is held to it:

- **A package is declared where it is used.** Add it to the `package.json` of the member the file is in (the root's for
  `src/` and `scripts/`, `contracts/`'s for `contracts/test/`), at the exact version the other manifests hold, then run `npm install` at
  the root. What ships takes it from `dependencies`; a test, a script or
  a build file may take it from `devDependencies`. A tool that a member's own scripts run is declared there too.
- **Another package is imported by its name**, such as `vaults-core/core/crypto.js`, never by a path that leaves the
  folder. If the package exports no such name, add one to its `exports`.
- **What ships takes nothing from a test**: no fixture, no `testing/` folder and no `*.test-support` file, its own
  package's included, by any form of import.

`npm run lint` refuses all three (`lint/boundary-rules.mjs`) and says what to write. `npm run test:checks` refuses the
other half: a declaration or an export nothing uses (`.github/checks/unused-declarations.mjs`), and an export that leads
into the root project. The tests that start the service by its folder path are listed in `lint/harness-reaches.json`; the
list only shrinks, and a listed file that is renamed or split is written under its new path.

## Where a test goes

**Beside the source it exercises, in the same folder.** There is no top-level `test/` tree: a module
and its assertions move together, and a reader who opens one finds the other without looking.
`contracts/test/` is the exception and is not really one — those files drive compiled Compact
circuits in process rather than a TypeScript module, so they have no module to sit beside.

**Two naming shapes, and both are used on purpose.** A file that exercises one module takes that
module's name: `packages/core/src/core/crypto.ts` and `packages/core/src/core/crypto.test.ts`. A file that pins a property across
several modules is named after the property instead, as a sentence that reads like the thing that
must stay true — `src/core/nobody-is-paid-twice-by-a-retyped-month.test.ts`. **Prefer the second when
the assertion is the point.** A name that says what breaks is worth more in a list of failures than a
name that says which file somebody had open.

`vitest.config.ts` is the one file that decides which folders the suite collects from.

## What the suite cannot do without keys

Some tests read the proving and verifier keys, which a quick compile does not produce: building them takes
minutes and they are gigabytes, so they are not committed. `npm run setup` builds them. Without them those
tests fail, except in the checks' `test` job, whose `keys` job builds the keys and runs them.
`SECURITY.md` says what key material is checked against a digest.

## Install scripts

`allowScripts` in `package.json` says which packages may run a script when they are installed. A package
that is allowed is named with its version, so a new version is asked about again; a refused one is named
alone, so it stays refused.

| package                                           | runs its script | why                                                             |
| ------------------------------------------------- | --------------- | --------------------------------------------------------------- |
| `@embedded-postgres/darwin-arm64@17.12.0-beta.19` | yes             | sets up the PostgreSQL the tests run, on macOS arm64            |
| `@embedded-postgres/darwin-x64@17.12.0-beta.19`   | yes             | sets up the PostgreSQL the tests run, on macOS x64              |
| `@embedded-postgres/linux-arm@17.12.0-beta.19`    | yes             | sets up the PostgreSQL the tests run, on Linux arm              |
| `@embedded-postgres/linux-arm64@17.12.0-beta.19`  | yes             | sets up the PostgreSQL the tests run, on Linux arm64            |
| `@embedded-postgres/linux-ia32@17.12.0-beta.19`   | yes             | sets up the PostgreSQL the tests run, on Linux ia32             |
| `@embedded-postgres/linux-ppc64@17.12.0-beta.19`  | yes             | sets up the PostgreSQL the tests run, on Linux ppc64            |
| `@embedded-postgres/linux-x64@17.12.0-beta.19`    | yes             | sets up the PostgreSQL the tests run, on Linux x64              |
| `@embedded-postgres/windows-x64@17.12.0-beta.19`  | yes             | sets up the PostgreSQL the tests run, on Windows x64            |
| `@swc/core`                                       | no              | its native build arrives as a platform package                  |
| `classic-level`                                   | no              | it ships prebuilt binaries                                      |
| `cpu-features`                                    | no              | an optional speed-up for ssh2, which works without it           |
| `esbuild`                                         | no              | its binary arrives as a platform package                        |
| `fsevents`                                        | no              | it ships its binary                                             |
| `msgpackr-extract`                                | no              | an optional speed-up whose binaries arrive as platform packages |
| `protobufjs`                                      | no              | the script only checks how the package was asked for            |
| `ssh2`                                            | no              | the script builds an optional native speed-up                   |

## Proposing a change

Open a pull request against `main`. Nothing is committed to `main` directly.

**A branch is `kind/some-short-name`**, kebab-case, at most 60 characters, where the kind is one of
`chore`, `docs`, `feat`, `fix`, `refactor`, `test`.

**A subject line is `kind(scope): what changed`**, imperative, at most 72 characters. The kinds a
subject may use are three wider than a branch's: `build`, `chore`, `ci`, `docs`, `feat`, `fix`,
`perf`, `refactor`, `test`. The scope is optional. Seventy-two counts the `(#123)` that is appended
when the pull request is merged, so a title that fits exactly will not.

**Both of those are decided by `.github/checks/commit.mjs` and nowhere else**, including the two
limits above. `npm run test:checks` runs, with the other checks, the rules' own tests and
`.github/checks/watch-rules-refuse.mjs`, which takes each clause out one at a time on a copy and
requires the run to go red. **A clause whose removal changes nothing is a clause nothing is holding**
— and a run that collected no cases at all is named as such rather than counted as a success.

### What a message may not carry

**A change is described by what it does, not by who or what had a hand in it.** Attribution trailers
of every shape — `Signed-off-by:`, `Co-authored-by:`, anything matching `something-by:` at the start
of a line — are refused, as are lines saying what produced the change and the marks tools leave on
text they wrote.

**And three more that catch honest messages rather than careless ones**, so they are worth knowing
before you write rather than after: an email address anywhere in the subject or body; a path under a
home directory (`/Users/…`, `/home/…`, `~/…`, `C:\Users\…`), matched wherever it appears, including
inside backticks and inside a URL; and any dash that is not a plain hyphen — an em dash, an en dash
or a minus sign, which most editors will insert for you without being asked. The patterns are all in
`.github/checks/commit.mjs`, and every refusal names what resolves it.

This is not a style preference. The history of this repository is read by people deciding whether to
trust it with money, and a log that records provenance instead of behaviour tells them nothing they
can check.

## What runs, and when

On a pull request, and on a push to `main`, as separate jobs so a failure names itself: **compile**
the contracts and check that the key library installs elsewhere, **typecheck**, **test** the suite,
**keys** (build the proving and verifier keys and run the tests that need them), **rules** (the checks'
own tests) and **lint** (the linter and the formatter).

**On a pull request only: message**, which reads the title and body as the commit a squashed merge
will write, and the branch name with them. It is gated on the pull request event because there is no
title to read without one.

**Nothing runs on a push to your own branch.** `.github/workflows/ci.yml` decides all of this.

**`done` is the one check a pull request may be required to pass.** It is green only when every
other job passed or was skipped where skipping is allowed. A skipped job in a matrix shows no mark
of its own, so requiring a key check would wait for ever.

**The key tests run only when `changes` says a change can break one**, because they take up to
forty-five minutes a group. They also run every night on `main` and by hand, in a run with its own
concurrency group so a merge's run is not queued behind them. Runs are cancelled on a pull request
and never on `main`, so every commit there keeps a completed check.

**Credentials are not kept after checkout**, since nothing here pushes and a change from outside
brings files that run on the runner. **Every job has a time limit**, so a hung step cannot run for
six hours.

## The shape a change is expected to have

- **An assertion names the change that turns it red.** A test that cannot fail is worse than no test,
  because it reports coverage that is not there. If you cannot say what breaks an assertion, it is
  not finished.
- **A rule lives in a file something can import.** A check whose logic is only reachable by running
  the whole check is a check nobody can test. Put the decision in a module, and let the runnable
  thing be a thin caller of it.
- **A number is derived, not written down.** An assertion that hardcodes a count of files, or a list
  of paths a walk produced, goes red the day somebody legitimately adds or removes one — and it goes
  red in a clone, blaming the wrong thing. Assert the property, or intersect the expectation with
  what the walk actually found.
- **A comment says what the code does and why, in the product's own terms.** It names nothing a
  reader of this repository cannot open.

## Reporting a security problem

Do not open a public issue. `SECURITY.md` has the route.
