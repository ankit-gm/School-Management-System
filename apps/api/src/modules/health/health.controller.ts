import {
  Controller,
  Get,
  Header,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public, SkipPolicyCheck } from '../../common/decorators/auth.decorators';
import { MetricsService } from '../../common/metrics/metrics.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { RedisService } from '../../common/redis/redis.service';
import { FeesRepository } from '../fees/fees.repository';

@ApiTags('Health')
@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    @Optional() private readonly metricsService?: MetricsService,
    @Optional() private readonly feesRepo?: FeesRepository,
  ) {}

  @Get('live')
  @Public()
  @SkipPolicyCheck()
  @ApiOperation({ summary: 'Liveness probe' })
  live() {
    return { status: 'ok', timestamp: new Date().toISOString() };
  }

  @Get('ready')
  @Public()
  @SkipPolicyCheck()
  @ApiOperation({ summary: 'Readiness probe checking PostgreSQL and Redis' })
  async ready() {
    let db: string;
    let redis: string;
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      db = 'up';
    } catch {
      db = 'down';
    }
    try {
      const pong = await this.redis.ping();
      redis = pong === 'PONG' ? 'PONG' : String(pong);
    } catch {
      redis = 'down';
    }

    if (db !== 'up' || redis !== 'PONG') {
      throw new ServiceUnavailableException({
        status: 'degraded',
        db,
        redis,
        timestamp: new Date().toISOString(),
      });
    }

    return { status: 'ready', db, redis };
  }

  @Get('metrics')
  @Public()
  @SkipPolicyCheck()
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  @ApiOperation({ summary: 'Prometheus-compatible operational metrics (no PII)' })
  async metrics(): Promise<string> {
    let openExceptions = 0;
    try {
      if (this.feesRepo) {
        openExceptions = await this.feesRepo.countOpenReconciliationExceptions();
      }
    } catch {
      openExceptions = 0;
    }

    if (!this.metricsService) {
      return `# metrics unavailable\nsms_reconciliation_exceptions_open ${openExceptions}\n`;
    }
    return this.metricsService.renderPrometheus(openExceptions);
  }
}
