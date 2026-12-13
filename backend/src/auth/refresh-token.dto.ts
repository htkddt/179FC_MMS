import { IsString, IsUUID, Matches } from 'class-validator';
import { refreshTokenPattern } from './refresh-session.repository';

export class RefreshTokenDto {
  @IsString()
  @Matches(refreshTokenPattern)
  refreshToken!: string;
}

export class RevokeSessionDto {
  @IsUUID('4')
  sessionId!: string;
}
