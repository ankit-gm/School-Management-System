import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppEnv } from './config/env.config';
import { CryptoService } from './crypto/crypto.service';
import { CsrfGuard } from './guards/csrf.guard';
import { PrismaService } from './prisma/prisma.service';
import { RedisService } from './redis/redis.service';
import { StorageService } from './storage/storage.service';

@Global()
@Module({
  providers: [
    CryptoService,
    CsrfGuard,
    PrismaService,
    RedisService,
    StorageService,
    {
      provide: 'APP_ENV_CONFIG',
      useFactory: (config: ConfigService<AppEnv, true>) => config,
      inject: [ConfigService],
    },
  ],
  exports: [CryptoService, CsrfGuard, PrismaService, RedisService, StorageService],
})
export class CommonModule {}
