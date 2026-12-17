import type { INestApplication } from '@nestjs/common';
import type { Request, Response } from 'express';
import { HealthController } from '../../modules/health/health.controller';

/**
 * Registers unprefixed `/health`, `/ready`, and `/metrics` routes on the underlying HTTP adapter
 * delegating directly to `HealthController` so standard load balancers and Prometheus scrapers work
 * alongside `/api/v1/health/{live,ready,metrics}`.
 */
export function registerRootProbes(app: INestApplication): void {
  const health = app.get(HealthController);
  const instance = app.getHttpAdapter().getInstance() as {
    get: (path: string, handler: (req: Request, res: Response) => void | Promise<void>) => void;
  };

  instance.get('/health', (_req: Request, res: Response) => {
    res.status(200).json(health.live());
  });

  instance.get('/ready', async (_req: Request, res: Response) => {
    try {
      const status = await health.ready();
      res.status(200).json(status);
    } catch {
      res.status(503).json({
        status: 'degraded',
        db: 'unknown',
        redis: 'unknown',
        timestamp: new Date().toISOString(),
      });
    }
  });

  instance.get('/metrics', async (_req: Request, res: Response) => {
    const body = await health.metrics();
    res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
    res.status(200).send(body);
  });
}
