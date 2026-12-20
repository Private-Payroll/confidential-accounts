/** What a run of the keyed tests goes by, in one place for the tests and for the tools that start them. */

/** The one variable that declares a run keyless on purpose; only the checks' job that builds no keys sets it. */
export const NO_PROVING_KEYS = 'NO_PROVING_KEYS';

/** That job's id in .github/workflows/ci.yml: the one run the variable is honoured in, refused in every other. */
export const KEYLESS_JOB = 'test';

/** The contracts a test can ask the proving keys of, by their names in the contract table; one that names none asks all. */
export const KEYED_CONTRACT_NAMES = Object.freeze(['account', 'vault']);
