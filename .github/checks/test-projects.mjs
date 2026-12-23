// Writes the names of the suite's test projects as the JSON list the test job builds its matrix from.
import { appendFileSync } from 'node:fs';

import { PROJECTS } from '../../vitest.projects.ts';

const line = `projects=${JSON.stringify(Object.keys(PROJECTS))}`;
process.stdout.write(`${line}\n`);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${line}\n`);
