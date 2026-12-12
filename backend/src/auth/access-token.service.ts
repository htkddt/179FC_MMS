import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { sign, verify } from 'jsonwebtoken';
import { CurrentAccount } from './account.repository';
import { authUnavailable, unauthenticated } from './auth.errors';
import { isAccountRole } from './account-role';

const issuer = '179fc-mms';
const audience = '179fc-mms-api';

@Injectable()
export class AccessTokenService {
  private readonly secret: string | undefined;
  readonly expiresIn: number;

  constructor(config: ConfigService) {
    this.secret = config.get<string>('JWT_SECRET');
    const ttl = config.get<string>('JWT_ACCESS_TTL_SECONDS') ?? '900';
    this.expiresIn = Number(ttl);
    if ((this.secret !== undefined && (typeof this.secret !== 'string' ||
        this.secret.trim() === '' || Buffer.byteLength(this.secret, 'utf8') < 32)) ||
        !/^\d+$/.test(ttl) || !Number.isSafeInteger(this.expiresIn) ||
        this.expiresIn < 60 || this.expiresIn > 3600) {
      throw new Error('Invalid JWT configuration. Check JWT_SECRET and JWT_ACCESS_TTL_SECONDS.');
    }
  }

  assertAvailable(): void {
    if (!this.secret) throw authUnavailable();
  }

  issue(account: CurrentAccount): string {
    this.assertAvailable();
    return sign({ role: account.role }, this.secret!, {
      algorithm: 'HS256', subject: account.id, issuer, audience, expiresIn: this.expiresIn,
    });
  }

  subject(token: string): string {
    this.assertAvailable();
    try {
      const claims = verify(token, this.secret!, { algorithms: ['HS256'], issuer, audience });
      const now = Math.floor(Date.now() / 1000);
      if (typeof claims === 'string' || typeof claims.sub !== 'string' || !claims.sub ||
          !isAccountRole(claims.role) ||
          !Number.isSafeInteger(claims.iat) || !Number.isSafeInteger(claims.exp) ||
          claims.iat! > now || claims.exp! <= claims.iat! || claims.exp! - claims.iat! > 3600) {
        throw unauthenticated();
      }
      return claims.sub;
    } catch {
      throw unauthenticated();
    }
  }
}
