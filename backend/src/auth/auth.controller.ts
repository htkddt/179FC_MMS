import { Body, Controller, Get, Header, Headers, HttpCode, Post } from '@nestjs/common';
import { AuthService } from './auth.service';
import { SignInDto } from './sign-in.dto';

@Controller('v1/auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('sign-in')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  signIn(@Body() body: SignInDto) {
    return this.auth.signIn(body);
  }

  @Get('me')
  @Header('Cache-Control', 'no-store')
  currentAccount(@Headers('authorization') authorization: string | undefined) {
    return this.auth.currentAccount(authorization);
  }
}
