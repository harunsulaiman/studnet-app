import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

declare global {
  namespace Express {
    interface Request {
      id?: string;
    }
  }
}

const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{8,128}$/;

/**
 * Attaches a non-guessable request id to every request and echoes it in the response.
 * Incoming ids are only trusted when they match a strict character set, which prevents
 * header/log injection.
 */
export function requestIdMiddleware(request: Request, response: Response, next: NextFunction): void {
  const incoming = request.header('x-request-id');
  request.id = incoming && SAFE_REQUEST_ID.test(incoming) ? incoming : randomUUID();
  response.setHeader('x-request-id', request.id);
  next();
}
