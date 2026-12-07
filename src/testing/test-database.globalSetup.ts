/** Starts the run's PostgreSQL server once with every migration applied to the template, and stops it when the run ends. */
import postgres from 'postgres';
import type { TestProject } from 'vitest/node';

import { startedServer } from '../../scripts/embedded-server.js';
import { provisionLogins } from '../db/database-roles.js';
import { migrate } from '../db/migrate.js';
import {
  clearAnEarlierRun,
  MAX_CONNECTIONS,
  TEMPLATE_DATABASE,
  TEMPLATE_STRATEGY,
  TEST_LOGINS,
  TEST_SERVER_PASSWORD,
  TEST_SERVER_USER,
  type TestDatabaseServer,
  testDatabaseSettings
} from './test-database.js';

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const { dir, port } = testDatabaseSettings();
  await clearAnEarlierRun(dir);
  const server = await startedServer(
    {
      dir,
      port,
      user: TEST_SERVER_USER,
      password: TEST_SERVER_PASSWORD,
      maxConnections: MAX_CONNECTIONS,
      keepsItsFolder: false,
      portSetting: 'TEST_POSTGRES_PORT'
    },
    true
  );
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
    await admin.unsafe(`CREATE DATABASE ${TEMPLATE_DATABASE}`);
  } finally {
    await admin.end();
  }
  const template = postgres({
    host: 'localhost',
    port,
    user: TEST_SERVER_USER,
    password: TEST_SERVER_PASSWORD,
    database: TEMPLATE_DATABASE,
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
    template: TEMPLATE_DATABASE,
    strategy: TEMPLATE_STRATEGY,
    logins: TEST_LOGINS
  };
  project.provide('testDatabase', given);
  return async () => {
    await server.stop();
  };
}
