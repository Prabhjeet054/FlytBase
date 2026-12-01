import { z } from 'zod';

const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  PUBLIC_BASE_URL: z.string().url(),
  OPERATOR_PASSCODE: z.string().min(1),
  OPERATOR_DISPLAY_NAME: z.string().trim().min(1).optional(),
  SIM_API_KEY: z.string().min(1),
  SESSION_SECRET: z.string().min(1),
  UPLOAD_DIR: z.string().min(1),
  PORT: z.string().optional(),
  HOST: z.string().optional(),
});

export type Config = Omit<z.infer<typeof envSchema>, 'PORT' | 'HOST'> & {
  PORT: number;
  HOST: string;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment: ${details}`);
  }
  return {
    ...parsed.data,
    PORT: parsePort(parsed.data.PORT),
    HOST: parsed.data.HOST === undefined || parsed.data.HOST === '' ? '0.0.0.0' : parsed.data.HOST,
  };
}

function parsePort(value: string | undefined): number {
  if (value === undefined || value === '') return 3001;
  if (!/^[1-9]\d*$/.test(value) || Number(value) > 65535) {
    throw new Error('Invalid environment: PORT: must be a positive integer');
  }
  return Number(value);
}
