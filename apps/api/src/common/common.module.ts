import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppEnv } from './config/env.config';
import { ProductionSecurityGuard } from './config/production-guard';
import { CryptoService } from './crypto/crypto.service';
import { CsrfGuard } from './guards/csrf.guard';
import { MailTransportService } from './mail/mail-transport.service';
import { MetricsService } from './metrics/metrics.service';
import { PrismaService } from './prisma/prisma.service';
import { PublicPrismaService } from './prisma/public-prisma.service';
import { StorageService } from './storage/storage.service';
import { CaptchaProviderService } from './security/captcha-provider.service';
import { MalwareScannerService } from './security/malware-scanner.service';
import { SmsTransportService } from './sms/sms-transport.service';

@Global()
@Module({
  providers: [
    CryptoService,
    CsrfGuard,
    MailTransportService,
    SmsTransportService,
    MetricsService,
    PrismaService,
    PublicPrismaService,
    StorageService,
    CaptchaProviderService,
    MalwareScannerService,
    ProductionSecurityGuard,
    {
      provide: 'APP_ENV_CONFIG',
      useFactory: (config: ConfigService<AppEnv, true>) => config,
      inject: [ConfigService],
    },
  ],
  exports: [
    CryptoService,
    CsrfGuard,
    MailTransportService,
    SmsTransportService,
    MetricsService,
    PrismaService,
    PublicPrismaService,
    StorageService,
    CaptchaProviderService,
    MalwareScannerService,
    ProductionSecurityGuard,
  ],
})
export class CommonModule {}
