import { INestApplication, Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { configureHttpApplication } from './app.config';
import { AppModule } from './app.module';

async function bootstrap(): Promise<INestApplication | undefined> {
  let app: INestApplication | undefined;

  try {
    app = await NestFactory.create(AppModule);
    configureHttpApplication(app);
    app.enableShutdownHooks();

    const port = process.env.PORT ?? 3000;
    await app.listen(port);
    return app;
  } catch {
    await app?.close();
    Logger.error(
      'Application startup failed. Check MongoDB connectivity and database configuration.',
      'Bootstrap',
    );
    process.exitCode = 1;
  }
}

// Local execution starts immediately; Vercel awaits this same lifecycle before detection.
export const startup = bootstrap();
