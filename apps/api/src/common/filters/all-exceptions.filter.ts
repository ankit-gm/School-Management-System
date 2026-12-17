import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
  Optional,
} from '@nestjs/common';
import { ERROR_CODES, type ApiErrorResponse, type ErrorCode } from '@sms/shared';
import type { Request, Response } from 'express';
import { MetricsService } from '../metrics/metrics.service';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  constructor(@Optional() private readonly metrics?: MetricsService) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response & { locals?: Record<string, unknown> }>();
    const req = ctx.getRequest<Request & { requestId?: string }>();

    let statusCode = HttpStatus.INTERNAL_SERVER_ERROR;
    let code: ErrorCode = ERROR_CODES.INTERNAL_ERROR;
    let message = 'An unexpected error occurred';
    let details: unknown;

    if (exception instanceof HttpException) {
      statusCode = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === 'string') {
        message = body;
      } else if (typeof body === 'object' && body !== null) {
        const obj = body as Record<string, unknown>;
        message = typeof obj['message'] === 'string' ? obj['message'] : exception.message;
        if (typeof obj['code'] === 'string') {
          code = obj['code'] as ErrorCode;
        }
        details = obj['details'];
      }
      if (code === ERROR_CODES.INTERNAL_ERROR) {
        code = this.mapStatusToCode(statusCode);
      }
    } else {
      this.logger.error(
        { err: exception, path: req.url, requestId: req.requestId },
        'Unhandled exception',
      );
    }

    const payload: ApiErrorResponse = {
      statusCode,
      code,
      message,
      ...(details !== undefined ? { details } : {}),
      requestId: req.requestId ?? (req.headers['x-request-id'] as string) ?? 'unknown',
      timestamp: new Date().toISOString(),
      path: req.originalUrl,
    };

    res.status(statusCode).json(payload);
    if (!res.locals?.['smsMetricsRecorded']) {
      const expressReq = req as Request & { route?: { path?: string } };
      const matched = Boolean(expressReq.route?.path);
      const routePattern = expressReq.route?.path
        ? `${req.baseUrl ?? ''}${expressReq.route.path}`
        : req.path || req.originalUrl || '/';
      this.metrics?.recordHttpRequest({
        method: req.method,
        route: routePattern,
        matched,
        statusCode,
        durationMs: 0,
      });
    }
  }

  private mapStatusToCode(status: number): ErrorCode {
    switch (status) {
      case HttpStatus.UNAUTHORIZED:
        return ERROR_CODES.UNAUTHORIZED;
      case HttpStatus.FORBIDDEN:
        return ERROR_CODES.FORBIDDEN;
      case HttpStatus.NOT_FOUND:
        return ERROR_CODES.NOT_FOUND;
      case HttpStatus.CONFLICT:
        return ERROR_CODES.CONFLICT;
      case HttpStatus.TOO_MANY_REQUESTS:
        return ERROR_CODES.RATE_LIMITED;
      case HttpStatus.BAD_REQUEST:
        return ERROR_CODES.VALIDATION_ERROR;
      default:
        return ERROR_CODES.INTERNAL_ERROR;
    }
  }
}
