import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AuthModule } from './auth/auth.module';
import { HealthModule } from './health/health.module';
import { PrismaModule } from './prisma/prisma.module';
import { RedisModule } from './common/redis/redis.module';
import { THROTTLE_MEDIUM_LIMIT, THROTTLE_SHORT_LIMIT } from './common/config/env';
import { UploadsModule } from './uploads/uploads.module';
import { ContentModule } from './content/content.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ThrottlerModule.forRoot({
      throttlers: [
        { name: 'short', ttl: 1_000, limit: THROTTLE_SHORT_LIMIT },
        { name: 'medium', ttl: 60_000, limit: THROTTLE_MEDIUM_LIMIT },
      ],
    }),
    PrismaModule,
    RedisModule,
    HealthModule,
    AuthModule,
    ContentModule,
    UploadsModule,
  ],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}