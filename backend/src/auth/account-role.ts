export const ACCOUNT_ROLES = ['club_admin', 'coach', 'media', 'member'] as const;
export type AccountRole = typeof ACCOUNT_ROLES[number];

export function isAccountRole(value: unknown): value is AccountRole {
  return typeof value === 'string' && (ACCOUNT_ROLES as readonly string[]).includes(value);
}
