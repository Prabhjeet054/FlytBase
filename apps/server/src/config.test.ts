import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

const validEnv = {
  DATABASE_URL: 'postgres://postgres:postgres@localhost:5432/live_incident',
  PUBLIC_BASE_URL: 'http://localhost:5173',
  OPERATOR_PASSCODE: 'change-me',
  SIM_API_KEY: 'change-me',
  SESSION_SECRET: 'change-me',
  UPLOAD_DIR: './data/uploads',
};

describe('loadConfig', () => {
  it('reads the required environment and defaults the listen address', () => {
    const config = loadConfig(validEnv);
    expect(config.DATABASE_URL).toBe(validEnv.DATABASE_URL);
    expect(config.PUBLIC_BASE_URL).toBe('http://localhost:5173');
    expect(config.PORT).toBe(3001);
    expect(config.HOST).toBe('0.0.0.0');
  });

  it('fails fast when a required value is missing', () => {
    expect(() => loadConfig({ ...validEnv, OPERATOR_PASSCODE: '' })).toThrow(/Invalid environment/);
  });

  it('fails fast when PUBLIC_BASE_URL is not a URL', () => {
    expect(() => loadConfig({ ...validEnv, PUBLIC_BASE_URL: 'localhost' })).toThrow(
      /PUBLIC_BASE_URL/,
    );
  });
});
