import { Body, Controller, Get, Header, HttpCode, Post } from '@nestjs/common';
import { Authenticated, Principal, Public } from './access-policy';
import type { CurrentAccount } from './account.repository';
import { AuthService } from './auth.service';
import { SignInDto } from './sign-in.dto';

@Controller('v1/auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('sign-in')
  @Public()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  signIn(@Body() body: SignInDto) {
    return this.auth.signIn(body);
  }

  @Get('me')
  @Authenticated()
  @Header('Cache-Control', 'no-store')
  currentAccount(@Principal() account: CurrentAccount) {
    return account;
  }
}
