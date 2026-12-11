import { Transform } from 'class-transformer';
import { IsString, Matches, ValidateBy } from 'class-validator';

export class SignInDto {
  @Transform(({ value }: { value: unknown }) => typeof value === 'string' ? value.trim().toLowerCase() : value)
  @IsString()
  @Matches(/^[a-z0-9][a-z0-9._+@-]{0,253}$/)
  identifier!: string;

  @IsString()
  @ValidateBy({
    name: 'isBoundedPassword',
    validator: {
      validate: (value: unknown) => typeof value === 'string' && value.length >= 1 && value.length <= 1024,
    },
  })
  password!: string;
}
