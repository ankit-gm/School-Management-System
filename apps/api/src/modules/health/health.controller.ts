import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public, SkipPolicyCheck } from '../../common/decorators/auth.decorators';
import { PrismaService } from '../../common/prisma/prisma.service';
import { RedisService } from '../../common/redis/redis.service';

@ApiTags('Health')
@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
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
    await this.prisma.$queryRaw`SELECT 1`;
    const pong = await this.redis.ping();
    return { status: 'ready', db: 'up', redis: pong };
  }
}
