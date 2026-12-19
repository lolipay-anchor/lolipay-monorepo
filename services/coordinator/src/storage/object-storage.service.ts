import { redactSecretSeeds } from '../order/payment-destination';
import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Client } from 'minio';
import type { Readable } from 'stream';
import { AppConfigService } from '../config/app-config.service';

@Injectable()
export class ObjectStorageService {
  private readonly logger = new Logger(ObjectStorageService.name);
  private readonly client: Client;
  private readonly bucket: string;
  private readonly endpoint: string;

  constructor(cfg: AppConfigService) {
    this.bucket = cfg.minioBucket;
    this.endpoint = cfg.minioEndpoint;
    try {
      this.client = new Client({
        endPoint: cfg.minioEndpoint,
        port: cfg.minioPort,
        useSSL: cfg.minioUseSSL,
        accessKey: cfg.minioAccessKey,
        secretKey: cfg.minioSecretKey,
      });
    } catch {
      throw new Error('MINIO_ENDPOINT or MINIO_PORT is not valid');
    }
  }

  async ensureBucket(): Promise<void> {
    try {
      const exists = await this.client.bucketExists(this.bucket);
      if (!exists) {
        await this.client.makeBucket(this.bucket);
        this.logger.log('created the MinIO bucket');
      } else {
        this.logger.log('the MinIO bucket is ready');
      }
    } catch (err) {
      this.logger.error('MinIO bucket check/create failed');
      const named = (text: string, value: string, name: string) =>
        value ? text.replace(new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), name) : text;
      throw new Error(redactSecretSeeds(named(named(errorMessage(err), this.endpoint, 'MINIO_ENDPOINT'), this.bucket, 'MINIO_BUCKET')));
    }
  }

  async putObject(key: string, buffer: Buffer, contentType: string): Promise<void> {
    await this.client.putObject(this.bucket, key, buffer, buffer.length, {
      'Content-Type': contentType,
    });
  }

  async getObjectStream(key: string): Promise<Readable> {
    try {
      return await this.client.getObject(this.bucket, key);
    } catch (err) {
      if (isNotFound(err)) throw new NotFoundException('object not found');
      throw err;
    }
  }

  async statObject(key: string): Promise<boolean> {
    try {
      await this.client.statObject(this.bucket, key);
      return true;
    } catch (err) {
      if (isNotFound(err)) return false;
      throw err;
    }
  }

  async listKeys(prefix: string): Promise<string[]> {
    const keys: string[] = [];
    const stream = this.client.listObjectsV2(this.bucket, prefix, true);
    for await (const item of stream) {
      if (item.name) keys.push(item.name);
    }
    return keys;
  }

  async removeObject(key: string): Promise<void> {
    try {
      await this.client.removeObject(this.bucket, key);
    } catch (err) {
      if (isNotFound(err)) return;
      this.logger.warn(`could not remove object "${key}": ${errorMessage(err)}`);
    }
  }
}

function isNotFound(err: unknown): boolean {
  const code = (err as { code?: string } | undefined)?.code;
  return code === 'NoSuchKey' || code === 'NotFound';
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
