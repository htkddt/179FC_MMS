import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { AccountRepository } from './account.repository';
import { AccessTokenService } from './access-token.service';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { APP_GUARD } from '@nestjs/core';
import { AccessPolicyGuard } from './access-policy.guard';
import { RefreshSessionRepository } from './refresh-session.repository';
import { RefreshSessionService } from './refresh-session.service';

@Module({
  imports: [DatabaseModule],
  controllers: [AuthController],
  providers: [
    AccountRepository, AccessTokenService, AuthService, RefreshSessionRepository, RefreshSessionService,
    { provide: APP_GUARD, useClass: AccessPolicyGuard },
  ],
})
export class AuthModule {}
