import { INestApplication, ValidationPipe } from '@nestjs/common';
import { AuthExceptionFilter } from './auth/auth.errors';

/**
 * Applies the HTTP behavior shared by the production bootstrap and API tests.
 */
export function configureHttpApplication(app: INestApplication): void {
  app.enableCors();
  // Sanitize auth paths (including parser errors) and all guard-marked protected requests.
  app.useGlobalFilters(new AuthExceptionFilter(app.getHttpAdapter()));
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  );
}
