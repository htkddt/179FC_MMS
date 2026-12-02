import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { AccountRepository } from './account.repository';
import { AccessTokenService } from './access-token.service';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';

@Module({
  imports: [DatabaseModule],
  controllers: [AuthController],
  providers: [AccountRepository, AccessTokenService, AuthService],
})
export class AuthModule {}
