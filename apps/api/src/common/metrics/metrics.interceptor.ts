import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Observable } from 'rxjs';
import { finalize } from 'rxjs/operators';
import { MetricsService } from './metrics.service';

@Injectable()
export class MetricsInterceptor implements NestInterceptor {
  constructor(private readonly metrics: MetricsService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }
    const startNs = process.hrtime.bigint();
    const http = context.switchToHttp();
    const req = http.getRequest<Request & { route?: { path?: string } }>();
    const res = http.getResponse<Response & { locals?: Record<string, unknown> }>();

    return next.handle().pipe(
      finalize(() => {
        if (res.locals) {
          res.locals['smsMetricsRecorded'] = true;
        }
        const durationMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
        const matched = Boolean(req.route?.path);
        const routePattern = req.route?.path ? `${req.baseUrl ?? ''}${req.route.path}` : req.path;
        this.metrics.recordHttpRequest({
          method: req.method,
          route: routePattern || req.originalUrl || '/',
          matched,
          statusCode: res.statusCode,
          durationMs,
        });
      }),
    );
  }
}
