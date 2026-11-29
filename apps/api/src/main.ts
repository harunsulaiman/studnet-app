import 'dotenv/config';

import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import * as Sentry from '@sentry/node';
import { createAdapter } from '@socket.io/redis-adapter';
import { Server as SocketIOServer } from 'socket.io';
import { z } from 'zod';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import { corsOrigins } from './common/config/cors';
import {
  IS_PRODUCTION,
  JWT_ACCESS_SECRET,
  REDIS_URL,
  SENTRY_DSN,
  SOCKET_REDIS_ADAPTER,
} from './common/config/env';
import { RedisService } from './common/redis/redis.service';
import { PrismaService } from './prisma/prisma.service';

const socketConversationSchema = z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/);
const socketMessageSchema = z.object({
  conversationId: socketConversationSchema,
  body: z.string().trim().min(1).max(4_000),
});

function configureSentry(): void {
  if (!SENTRY_DSN) return;
  Sentry.init({
    dsn: SENTRY_DSN,
    // Staging and production can share a DSN; SENTRY_ENVIRONMENT keeps them apart.
    environment: process.env.SENTRY_ENVIRONMENT?.trim() || process.env.NODE_ENV || 'development',
    tracesSampleRate: 0.1,
  });
}

async function configureSocketAdapter(io: SocketIOServer, redis: RedisService): Promise<void> {
  if (!redis.isConfigured() || !SOCKET_REDIS_ADAPTER) return;

  const pubClient = redis.getClient();
  if (!pubClient) return;

  const subClient = pubClient.duplicate();
  // Without an error listener ioredis emits an unhandled 'error' event, which kills
  // the process — a Redis outage would take the whole HTTP API down with it.
  subClient.on('error', (error: Error) => {
    console.error('Socket.IO Redis subscriber error:', error.message);
  });
  try {
    await Promise.all([redis.connect(), subClient.connect()]);
    io.adapter(createAdapter(pubClient, subClient));
  } catch (error) {
    subClient.disconnect();
    // A single instance is safe for local/dev; production requires Redis.
    console.error(
      'Socket.IO Redis adapter unavailable; using single-instance adapter:',
      error instanceof Error ? error.message : String(error),
    );
  }
}


function configureSockets(io: SocketIOServer, app: INestApplication): void {
  const prisma = app.get(PrismaService);
  const jwt = app.get(JwtService);

  io.use(async (socket, next) => {
    try {
      const token = (socket.handshake.auth as { accessToken?: string } | undefined)?.accessToken;
      if (!token) return next(new Error('Unauthorized'));

      const payload = jwt.verify<{ sub?: string; type?: string }>(token, {
        secret: JWT_ACCESS_SECRET,
      });
      if (payload.type !== 'access' || !payload.sub) return next(new Error('Unauthorized'));

      const user = await prisma.user.findUnique({
        where: { id: payload.sub },
        select: { id: true, isActive: true },
      });
      if (!user?.isActive) return next(new Error('Unauthorized'));

      socket.data.userId = user.id;
      next();
    } catch {
      next(new Error('Unauthorized'));
    }
  });

  io.on('connection', (socket) => {
    const userId = socket.data.userId as string;
    socket.join(`user:${userId}`);

    // Small per-socket flood guard; Redis-backed throttling remains the global limit.
    let sentThisMinute = 0;
    let windowResetsAt = Date.now() + 60_000;

    socket.on('conversation:join', async (conversationId: unknown, ack?: (result: unknown) => void) => {
      try {
        const parsed = socketConversationSchema.parse(conversationId);
        const membership = await prisma.conversationParticipant.findFirst({
          where: { conversationId: parsed, userId },
          select: { conversationId: true },
        });
        if (!membership) throw new Error('Forbidden');

        socket.join(`conversation:${parsed}`);
        ack?.({ ok: true });
      } catch {
        ack?.({ error: 'Forbidden' });
      }
    });

    socket.on('message:send', async (payload: unknown, ack?: (result: unknown) => void) => {
      try {
        if (Date.now() > windowResetsAt) {
          sentThisMinute = 0;
          windowResetsAt = Date.now() + 60_000;
        }
        sentThisMinute += 1;
        if (sentThisMinute > 60) throw new Error('Rate limited');

        const input = socketMessageSchema.parse(payload);
        const membership = await prisma.conversationParticipant.findFirst({
          where: { conversationId: input.conversationId, userId },
          select: {
            conversationId: true,
            conversation: { select: { participants: { select: { userId: true } } } },
          },
        });
        if (!membership) throw new Error('Forbidden');

        const message = await prisma.$transaction(async (tx) => {
          const created = await tx.message.create({
            data: { conversationId: input.conversationId, senderId: userId, body: input.body },
            select: {
              id: true,
              body: true,
              senderId: true,
              createdAt: true,
              sender: { select: { displayName: true } },
            },
          });
          await tx.conversation.update({
            where: { id: input.conversationId },
            data: { updatedAt: new Date() },
          });
          await tx.conversationParticipant.updateMany({
            where: { conversationId: input.conversationId, userId },
            data: { lastReadAt: new Date() },
          });
          return created;
        });

        // Emit to every participant's personal room, not only the conversation
        // room, so recipients receive messages before opening the thread.
        const rooms = membership.conversation.participants.map(
          (participant) => `user:${participant.userId}`,
        );
        io.to(rooms).emit('message:new', message);
        ack?.(message);
      } catch {
        ack?.({ error: 'Message could not be sent' });
      }
    });
  });
}

async function bootstrap(): Promise<void> {
  configureSentry();

  if (IS_PRODUCTION && !REDIS_URL) {
    throw new Error('REDIS_URL must be configured in production');
  }
  if (IS_PRODUCTION && corsOrigins().some((origin) => origin.includes('localhost'))) {
    console.warn('CORS still contains a localhost origin in production; set APP_ORIGIN/WEB_ORIGIN.');
  }

  const app = await NestFactory.create(AppModule, { bufferLogs: false });
  configureApp(app);
  app.enableShutdownHooks();

  const port = Number(process.env.PORT ?? 8080);
  // No host argument: Node binds dual-stack (::) when available, which is what
  // Fly.io and other IPv6-first platforms require. Forcing 0.0.0.0 breaks them.
  await app.listen(port);
  console.log(`API listening on ${await app.getUrl()}`);

  // Attach realtime after listen() resolves so a slow/unavailable Redis cannot delay
  // the HTTP listener coming up — the API serves REST traffic regardless.
  const io = new SocketIOServer(app.getHttpServer(), {
    cors: { origin: corsOrigins(), credentials: true },
  });

  await configureSocketAdapter(io, app.get(RedisService));
  configureSockets(io, app);

  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => io.close());
  }
}

bootstrap().catch((error) => {
  Sentry.captureException(error);
  console.error('Fatal startup error', error);
  process.exit(1);
});

