import { INestApplication, ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { corsOrigins } from './common/config/cors';
import { TRUST_PROXY_HOPS } from './common/config/env';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { LoggingInterceptor } from './common/interceptors/logging.interceptor';
import { TransformInterceptor } from './common/interceptors/transform.interceptor';
import { requestIdMiddleware } from './common/middleware/request-id.middleware';

/**
 * Applies the shared HTTP pipeline. Production bootstrap and e2e tests call this
 * exact function so test coverage reflects deployed middleware, pipes, and filters.
 */
export function configureApp(app: INestApplication): void {
  const expressApp = app as NestExpressApplication;

  // Needed for correct client IP/protocol behind Fly's proxy (rate limits, secure cookies).
  expressApp.set('trust proxy', TRUST_PROXY_HOPS);

  app.use(helmet({ crossOriginResourcePolicy: false }));
  // cookie-parser exports a FACTORY. Passing the factory itself to app.use() registers a
  // function that returns a middleware and never calls next(), so every request hangs.
  // It must be invoked: app.use(cookieParser()).
  app.use(cookieParser());
  app.use(requestIdMiddleware);

  app.enableCors({
    origin: corsOrigins(),
    credentials: true,
  });

  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: false,
    }),
  );
  app.useGlobalFilters(new AllExceptionsFilter());
  app.useGlobalInterceptors(new TransformInterceptor(), new LoggingInterceptor());
  app.setGlobalPrefix('api/v1');
}
