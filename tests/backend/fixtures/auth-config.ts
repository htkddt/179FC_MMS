import type { ConfigService } from '@nestjs/config';

/** Synthetic test configuration must never inherit a private process signing key. */
export function authTestConfig(values: Record<string, unknown> = {}): ConfigService {
  return { get: (name: string) => values[name] } as ConfigService;
}
