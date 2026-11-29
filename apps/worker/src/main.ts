import { createServer } from 'node:http';
import { Queue, Worker } from 'bullmq';
import IORedis, { type RedisOptions } from 'ioredis';
import * as Sentry from '@sentry/node';

if (process.env.SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.SENTRY_ENVIRONMENT?.trim() || process.env.NODE_ENV || 'development',
    tracesSampleRate: 0.1,
  });
}

const redisUrl = process.env.REDIS_URL;
if (!redisUrl) throw new Error('REDIS_URL is required');

const options: RedisOptions = { maxRetriesPerRequest: null, enableReadyCheck: true };
const connection = new IORedis(redisUrl, options);
const queue = new Queue('studnet-jobs', { connection });

async function processJob(job: { name: string; data: Record<string, unknown> }) {
  Sentry.addBreadcrumb({ category: 'job', message: job.name });
  switch (job.name) {
    case 'notification':
    case 'email':
    case 'index':
      return { processed: true, name: job.name };
    default:
      throw new Error(`Unknown job: ${job.name}`);
  }
}

const worker = new Worker('studnet-jobs', processJob, { connection, concurrency: 5 });
worker.on('completed', (job) => console.log(JSON.stringify({ event: 'job.completed', id: job.id, name: job.name })));
worker.on('failed', (job, error) => {
  console.error(JSON.stringify({ event: 'job.failed', id: job?.id, name: job?.name, error: error.message }));
  Sentry.captureException(error);
});

const healthPort = Number(process.env.WORKER_HEALTH_PORT ?? 8081);
const health = createServer(async (request, response) => {
  if (request.url === '/health') {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ status: 'ok', service: 'studnet-worker' }));
    return;
  }

  if (request.url === '/ready') {
    let redis: 'up' | 'down' = 'down';
    try {
      redis = (await connection.ping()) === 'PONG' ? 'up' : 'down';
    } catch {
      redis = 'down';
    }
    const workerReady = worker.isRunning();
    const ok = redis === 'up' && workerReady;
    response.writeHead(ok ? 200 : 503, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify({
        status: ok ? 'ok' : 'degraded',
        checks: { redis, worker: workerReady ? 'up' : 'down' },
      }),
    );
    return;
  }

  response.writeHead(404, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ error: 'Not found' }));
});
health.listen(healthPort, () => {
  console.log(JSON.stringify({ event: 'worker.health', port: healthPort }));
});

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(JSON.stringify({ event: 'worker.shutdown', signal }));
  health.close();
  await worker.close();
  await queue.close();
  await connection.quit();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

process.on('unhandledRejection', (reason) => {
  Sentry.captureException(reason);
  console.error(JSON.stringify({ event: 'unhandledRejection', error: String(reason) }));
});

console.log(JSON.stringify({ event: 'worker.ready', queue: 'studnet-jobs' }));