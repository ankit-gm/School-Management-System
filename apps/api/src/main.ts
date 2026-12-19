import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import { randomUUID } from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { resolveCorsOptions } from './common/config/cors.config';
import type { AppEnv } from './common/config/env.config';
import { registerRootProbes } from './common/health/register-root-probes';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
    rawBody: true,
  });
  const config = app.get(ConfigService<AppEnv, true>);
  app.useLogger(app.get(Logger));
  app.set('trust proxy', 1);

  app.setGlobalPrefix('api/v1');
  registerRootProbes(app);

  app.use((req: Request & { requestId?: string }, res: Response, next: NextFunction) => {
    const reqId = (req.headers['x-request-id'] as string) || randomUUID();
    req.requestId = reqId;
    res.setHeader('X-Request-Id', reqId);
    next();
  });

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:'],
        },
      },
      crossOriginEmbedderPolicy: false,
      crossOriginResourcePolicy: { policy: 'same-origin' },
    }),
  );

  app.use(cookieParser());

  const webOrigin = config.get('WEB_ORIGIN', { infer: true });
  const siteOrigin = config.get('SITE_ORIGIN', { infer: true });
  app.enableCors((req: Request, cb) => {
    cb(null, resolveCorsOptions(req, { webOrigin, siteOrigin }));
  });

  if (config.get('NODE_ENV', { infer: true }) !== 'production') {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('School Management System API')
      .setDescription('Production-grade RBAC + ABAC + RLS School Management API')
      .setVersion('0.1.0')
      .addCookieAuth('sms_access')
      .build();
    const doc = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('api/docs', app, doc);
  }

  const port = config.get('PORT', { infer: true });
  await app.listen(port);
}

void bootstrap();
