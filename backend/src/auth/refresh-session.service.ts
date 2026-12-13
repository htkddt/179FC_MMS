import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AccountRepository, CurrentAccount } from './account.repository';
import { AccessTokenService } from './access-token.service';
import { unauthenticated } from './auth.errors';
import { RefreshSession, RefreshSessionRepository } from './refresh-session.repository';

@Injectable()
export class RefreshSessionService {
  readonly ttlSeconds: number;

  constructor(
    config: ConfigService,
    private readonly sessions: RefreshSessionRepository,
    private readonly accounts: AccountRepository,
    private readonly tokens: AccessTokenService,
  ) {
    const ttl = config.get<string>('JWT_REFRESH_TTL_SECONDS') ?? '604800';
    this.ttlSeconds = Number(ttl);
    if (!/^\d+$/.test(ttl) || !Number.isSafeInteger(this.ttlSeconds) ||
        this.ttlSeconds < 3600 || this.ttlSeconds > 2592000) {
      throw new Error('Invalid refresh configuration. Check JWT_REFRESH_TTL_SECONDS.');
    }
  }

  async issue(account: CurrentAccount) {
    this.tokens.assertAvailable();
    const issued = await this.sessions.create(account.id, this.ttlSeconds);
    return this.response(account, issued.session, issued.refreshToken);
  }

  async refresh(token: string) {
    this.tokens.assertAvailable();
    const accountId = await this.sessions.findAccountId(token);
    const account = await this.accounts.findById(accountId);
    if (!account) {
      await this.sessions.logout(token);
      throw unauthenticated();
    }
    // All account reads precede the write. CAS still rejects intervening rotation/logout/revoke.
    const rotated = await this.sessions.rotate(token);
    return this.response(account, rotated.session, rotated.refreshToken);
  }

  private response(account: CurrentAccount, session: RefreshSession, refreshToken: string) {
    return {
      accessToken: this.tokens.issue(account), tokenType: 'Bearer' as const, expiresIn: this.tokens.expiresIn,
      refreshToken, refreshExpiresIn: Math.max(0, Math.floor((session.expiresAt.getTime() - Date.now()) / 1000)),
      sessionId: session._id,
    };
  }
}
