import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { AppEnv } from '../config/env.config';

@Injectable()
export class StorageService {
  private readonly s3: S3Client;
  private readonly documentsBucket: string;

  constructor(config: ConfigService<AppEnv, true>) {
    this.documentsBucket = config.get('S3_BUCKET_DOCUMENTS', { infer: true });
    this.s3 = new S3Client({
      endpoint: config.get('S3_ENDPOINT', { infer: true }),
      region: config.get('S3_REGION', { infer: true }),
      forcePathStyle: config.get('S3_FORCE_PATH_STYLE', { infer: true }),
      credentials: {
        accessKeyId: config.get('S3_ACCESS_KEY', { infer: true }),
        secretAccessKey: config.get('S3_SECRET_KEY', { infer: true }),
      },
    });
  }

  async getPresignedUploadUrl(key: string, mimeType: string, sizeBytes: number): Promise<string> {
    const cmd = new PutObjectCommand({
      Bucket: this.documentsBucket,
      Key: key,
      ContentType: mimeType,
      ContentLength: sizeBytes,
    });
    return getSignedUrl(this.s3, cmd, { expiresIn: 300 });
  }

  async getPresignedDownloadUrl(key: string): Promise<string> {
    const cmd = new GetObjectCommand({
      Bucket: this.documentsBucket,
      Key: key,
    });
    return getSignedUrl(this.s3, cmd, { expiresIn: 60 });
  }
}
