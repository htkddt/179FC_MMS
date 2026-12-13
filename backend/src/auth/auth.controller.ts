import { Body, Controller, Get, Header, HttpCode, Post } from '@nestjs/common';
import { Authenticated, Principal, Public } from './access-policy';
import type { CurrentAccount } from './account.repository';
import { AuthService } from './auth.service';
import { SignInDto } from './sign-in.dto';
import { RefreshTokenDto, RevokeSessionDto } from './refresh-token.dto';
import { RefreshSessionRepository } from './refresh-session.repository';
import { RefreshSessionService } from './refresh-session.service';

@Controller('v1/auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: RefreshSessionService,
    private readonly repository: RefreshSessionRepository,
  ) {}

  @Post('sign-in')
  @Public()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  signIn(@Body() body: SignInDto) {
    return this.auth.signIn(body);
  }

  @Post('refresh')
  @Public()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  refresh(@Body() body: RefreshTokenDto) {
    return this.sessions.refresh(body.refreshToken);
  }

  @Post('logout')
  @Public()
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  logout(@Body() body: RefreshTokenDto) {
    return this.repository.logout(body.refreshToken);
  }

  @Post('revoke')
  @Authenticated()
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async revoke(@Principal() account: CurrentAccount, @Body() body: RevokeSessionDto) {
    await this.repository.revoke(account.id, body.sessionId);
  }

  @Get('me')
  @Authenticated()
  @Header('Cache-Control', 'no-store')
  currentAccount(@Principal() account: CurrentAccount) {
    return account;
  }
}
