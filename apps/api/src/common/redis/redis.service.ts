import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import Redis from 'ioredis';
import { REDIS_URL } from '../config/env';

export type RedisHealth = 'up' | 'down' | 'not_configured';

/**
 * Owns the optional Redis connection used by Socket.IO and readiness checks.
 * A missing REDIS_URL is valid in local development; production startup rejects it.
 */
@Injectable()
export class RedisService implements OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private readonly client: Redis | null;
  private lastErrorLogAt = 0;
  private suppressedErrors = 0;

  constructor() {
    this.client = REDIS_URL
      ? new Redis(REDIS_URL, {
          lazyConnect: true,
          maxRetriesPerRequest: 1,
          connectTimeout: 2_000,
          enableOfflineQueue: false,
        })
      : null;

    this.client?.on('error', (error: Error) => {
      // ioredis retries ~every 2s; without throttling an outage floods the logs.
      const now = Date.now();
      this.suppressedErrors += 1;
      if (now - this.lastErrorLogAt < 60_000) return;
      const suppressed = this.suppressedErrors - 1;
      this.suppressedErrors = 0;
      this.lastErrorLogAt = now;
      // Never log the connection URL or credentials.
      this.logger.warn(
        `Redis connection error: ${error.message}${suppressed > 0 ? ` (${suppressed} similar errors suppressed)` : ''}`,
      );
    });
  }

  isConfigured(): boolean {
    return Boolean(this.client);
  }

  getClient(): Redis | null {
    return this.client;
  }

  async connect(): Promise<void> {
    if (!this.client) return;
    if (this.client.status === 'wait') await this.client.connect();
  }

  async ping(): Promise<RedisHealth> {
    if (!this.client) return 'not_configured';
    try {
      await this.connect();
      const pong = await this.client.ping();
      return pong === 'PONG' ? 'up' : 'down';
    } catch {
      return 'down';
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (!this.client || this.client.status === 'end') return;
    try {
      await this.client.quit();
    } catch {
      this.client.disconnect();
    }
  }
}
