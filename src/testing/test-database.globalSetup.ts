/** Starts the run's PostgreSQL server in a folder of its own, migrates a template database in it, and at the run's end stops it and removes the folder. */
import postgres from 'postgres';
import type { TestProject } from 'vitest/node';

import { startedServer } from '../../scripts/embedded-server.js';
import { provisionLogins } from '../db/database-roles.js';
import { migrate } from '../db/migrate.js';
import {
  aFreshFolder,
  aTemplateName,
  MAX_CONNECTIONS,
  removedAtItsEnd,
  stopEarlierRuns,
  TEMPLATE_STRATEGY,
  TEST_LOGINS,
  TEST_SERVER_PASSWORD,
  TEST_SERVER_USER,
  type TestDatabaseServer,
  testDatabaseSettings
} from './test-database.js';

export default async function setup(project: Pick<TestProject, 'provide'>): Promise<() => Promise<void>> {
  const { dir: base, port } = testDatabaseSettings();
  /* Named by its port, so the run stops only a server a crashed run left on that port, never another run's. */
  const runs = `${base}-${port}`;
  await stopEarlierRuns(runs);
  const dir = aFreshFolder(runs);
  const server = await startedServer(
    {
      dir,
      port,
      user: TEST_SERVER_USER,
      password: TEST_SERVER_PASSWORD,
      maxConnections: MAX_CONNECTIONS,
      ...removedAtItsEnd(dir),
      portSetting: 'TEST_POSTGRES_PORT'
    },
    true
  );
  const templateName = aTemplateName();
  const admin = postgres({
    host: 'localhost',
    port,
    user: TEST_SERVER_USER,
    password: TEST_SERVER_PASSWORD,
    database: 'postgres',
    max: 1,
    onnotice: () => undefined
  });
  try {
    await admin.unsafe(`CREATE DATABASE ${templateName}`);
  } finally {
    await admin.end();
  }
  const template = postgres({
    host: 'localhost',
    port,
    user: TEST_SERVER_USER,
    password: TEST_SERVER_PASSWORD,
    database: templateName,
    max: 1,
    onnotice: () => undefined
  });
  try {
    await migrate(template);
    await provisionLogins(template, TEST_LOGINS);
  } finally {
    await template.end();
  }
  const given: TestDatabaseServer = {
    host: 'localhost',
    port,
    user: TEST_SERVER_USER,
    password: TEST_SERVER_PASSWORD,
    template: templateName,
    strategy: TEMPLATE_STRATEGY,
    logins: TEST_LOGINS
  };
  project.provide('testDatabase', given);
  return async () => {
    await server.stop();
  };
}
