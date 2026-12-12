import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { AccountRepository } from './account.repository';
import { AccessTokenService } from './access-token.service';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { APP_GUARD } from '@nestjs/core';
import { AccessPolicyGuard } from './access-policy.guard';

@Module({
  imports: [DatabaseModule],
  controllers: [AuthController],
  providers: [AccountRepository, AccessTokenService, AuthService, { provide: APP_GUARD, useClass: AccessPolicyGuard }],
})
export class AuthModule {}
