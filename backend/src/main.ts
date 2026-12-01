import { INestApplication, Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { configureHttpApplication } from './app.config';
import { AppModule } from './app.module';
import { DatabaseStartupError } from './database/database-startup.error';

async function bootstrap(): Promise<INestApplication> {
  let app: INestApplication | undefined;

  try {
    app = await NestFactory.create(AppModule, { abortOnError: false });
    configureHttpApplication(app);
    app.enableShutdownHooks();

    if (process.env.VERCEL === '1') {
      // The explicit request handler is served by Vercel's HTTP runtime.
      app.setGlobalPrefix('api');
      await app.init();
    } else {
      const port = process.env.PORT ?? 3000;
      await app.listen(port);
    }
    return app;
  } catch (error: unknown) {
    await app?.close().catch(() => undefined);
    const message = error instanceof DatabaseStartupError
      ? error.message
      : 'Application startup failed. Check application configuration.';
    Logger.error(message, 'Bootstrap');
    process.exitCode = 1;
    // Reject so the awaiting Vercel entrypoint fails immediately. Resolving to
    // undefined leaves its server detector waiting for a listener that never exists.
    throw new Error(message);
  }
}

// Local execution starts immediately; Vercel awaits this same lifecycle before detection.
export const startup = bootstrap();
