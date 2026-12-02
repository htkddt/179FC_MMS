import { INestApplication, ValidationPipe } from '@nestjs/common';
import { AuthExceptionFilter } from './auth/auth.errors';

/**
 * Applies the HTTP behavior shared by the production bootstrap and API tests.
 */
export function configureHttpApplication(app: INestApplication): void {
  app.enableCors();
  // A global, path-scoped filter also covers JSON parsing before controller dispatch.
  app.useGlobalFilters(new AuthExceptionFilter(app.getHttpAdapter()));
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  );
}
