import os from 'os';
import path from 'path';
import { defineConfig } from '@playwright/test';

const dataDir = path.join(os.tmpdir(), 'pinfall-playwright');

export default defineConfig({
  testDir: 'tests',
  timeout: 30000,
  fullyParallel: false,
  workers: 1,
  use: {
    baseURL: 'http://127.0.0.1:8799'
  },
  webServer: {
    command: 'node host.js',
    url: 'http://127.0.0.1:8799',
    reuseExistingServer: false,
    timeout: 20000,
    env: {
      PORT: '8799',
      DATA_DIR: dataDir,
      PARTY_PASSWORD: 'TESTPW',
      PINFAIL_FIXTURE: '1',
      PINFAIL_NO_TUNNEL: '1'
    }
  }
});
