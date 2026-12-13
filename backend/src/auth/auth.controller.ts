import { Body, Controller, Get, Header, Headers, HttpCode, Post } from '@nestjs/common';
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
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  signIn(@Body() body: SignInDto) {
    return this.auth.signIn(body);
  }

  @Post('refresh')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  refresh(@Body() body: RefreshTokenDto) {
    return this.sessions.refresh(body.refreshToken);
  }

  @Post('logout')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  logout(@Body() body: RefreshTokenDto) {
    return this.repository.logout(body.refreshToken);
  }

  @Post('revoke')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async revoke(@Headers('authorization') authorization: string | undefined, @Body() body: RevokeSessionDto) {
    const account = await this.auth.currentAccount(authorization);
    await this.repository.revoke(account.id, body.sessionId);
  }

  @Get('me')
  @Header('Cache-Control', 'no-store')
  currentAccount(@Headers('authorization') authorization: string | undefined) {
    return this.auth.currentAccount(authorization);
  }
}
