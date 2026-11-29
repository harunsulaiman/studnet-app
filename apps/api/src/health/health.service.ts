import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService, type RedisHealth } from '../common/redis/redis.service';

type CheckStatus = 'up' | 'down';

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    promise
      .then((value) => {
        clearTimeout(timer);
        resolve(value);
      })
      .catch(() => {
        clearTimeout(timer);
        resolve(fallback);
      });
  });
}

@Injectable()
export class HealthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  liveness() {
    return { status: 'ok' as const, service: 'studnet-api', timestamp: new Date().toISOString() };
  }

  async readiness() {
    const database = await withTimeout<CheckStatus>(
      this.prisma.$queryRaw`SELECT 1`.then(() => 'up' as const),
      2_000,
      'down',
    );
    const redis = await withTimeout<RedisHealth>(this.redis.ping(), 2_000, 'down');

    // Only the database is a hard dependency: REST traffic is served without Redis,
    // which is used for the Socket.IO adapter alone. Gating readiness on Redis turns a
    // realtime outage into a full outage, because Fly pulls unhealthy machines from the
    // proxy. `serving` reflects "can take traffic"; the body still reports degradation.
    return {
      status: database === 'up' && redis === 'up' ? ('ok' as const) : ('degraded' as const),
      serving: database === 'up',
      checks: { database, redis },
      timestamp: new Date().toISOString(),
    };
  }
}
