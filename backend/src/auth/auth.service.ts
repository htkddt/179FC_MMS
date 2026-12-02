import { Injectable } from '@nestjs/common';
import { AccountRepository, CurrentAccount } from './account.repository';
import { AccessTokenService } from './access-token.service';
import { authUnavailable, invalidCredentials, unauthenticated } from './auth.errors';
import { verifyPassword } from './password';
import { SignInDto } from './sign-in.dto';

@Injectable()
export class AuthService {
  constructor(private readonly accounts: AccountRepository, private readonly tokens: AccessTokenService) {}

  async signIn(input: SignInDto): Promise<{ accessToken: string; tokenType: 'Bearer'; expiresIn: number }> {
    this.tokens.assertAvailable();
    const account = await this.accounts.findByIdentifier(input.identifier);
    let valid: boolean;
    try {
      // Unknown/missing/invalid hashes still execute the same expensive verification.
      valid = await verifyPassword(input.password, account?.passwordHash);
    } catch {
      throw authUnavailable();
    }
    if (!account || !valid) throw invalidCredentials();
    return { accessToken: this.tokens.issue(account), tokenType: 'Bearer', expiresIn: this.tokens.expiresIn };
  }

  async currentAccount(authorization: string | undefined): Promise<CurrentAccount> {
    const match = authorization?.match(/^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i);
    if (!match || match[1].length > 4096) throw unauthenticated();
    const account = await this.accounts.findById(this.tokens.subject(match[1]));
    if (!account) throw unauthenticated();
    return { id: account.id, role: account.role, memberId: account.memberId };
  }
}
