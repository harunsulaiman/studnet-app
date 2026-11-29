import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import * as Sentry from '@sentry/node';
import type { Request, Response } from 'express';

interface ErrorBody {
  statusCode: number;
  code: string;
  message: string;
  details?: unknown;
}

function statusCodeFor(status: number): string {
  switch (status) {
    case 400:
      return 'VALIDATION_ERROR';
    case 401:
      return 'UNAUTHORIZED';
    case 403:
      return 'FORBIDDEN';
    case 404:
      return 'NOT_FOUND';
    case 409:
      return 'CONFLICT';
    case 429:
      return 'RATE_LIMITED';
    default:
      return status >= 500 ? 'INTERNAL_ERROR' : 'REQUEST_ERROR';
  }
}

/**
 * Normalizes every error into a stable envelope:
 *   { error: { statusCode, code, message, details? }, message, meta: { requestId, timestamp } }
 * `message` is duplicated at the root for the existing web client.
 * Internal/Prisma messages are never leaked to clients.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();
    const requestId = request.id ?? randomUUID();
    const body = this.toErrorBody(exception);

    response.setHeader('x-request-id', requestId);

    if (body.statusCode >= 500) {
      // Path only: query strings can contain search terms or tokens.
      this.logger.error(
        `[${requestId}] ${request.method} ${request.path} -> ${body.statusCode}`,
        exception instanceof Error ? exception.stack : String(exception),
      );
      Sentry.captureException(exception, {
        extra: { requestId, method: request.method, path: request.path },
      });
    }

    response.status(body.statusCode).json({
      error: body,
      message: body.message,
      meta: { requestId, timestamp: new Date().toISOString() },
    });
  }

  private toErrorBody(exception: unknown): ErrorBody {
    if (exception instanceof HttpException) return this.fromHttpException(exception);
    if (exception instanceof Prisma.PrismaClientKnownRequestError) return this.fromPrismaError(exception);
    return { statusCode: 500, code: 'INTERNAL_ERROR', message: 'Internal server error' };
  }

  private fromHttpException(exception: HttpException): ErrorBody {
    const status = exception.getStatus();
    const payload = exception.getResponse();
    let message = exception.message || 'Request failed';
    let details: unknown;
    let code = statusCodeFor(status);

    if (typeof payload === 'string') {
      message = payload;
    } else if (payload && typeof payload === 'object') {
      const record = payload as Record<string, unknown>;
      if (typeof record.code === 'string' && record.code) code = record.code;
      if (Array.isArray(record.message)) {
        details = record.message;
        message = status === 400 ? 'Validation failed' : String(record.message[0] ?? message);
      } else if (typeof record.message === 'string' && record.message) {
        message = record.message;
      } else if (record.message && typeof record.message === 'object') {
        message = status === 400 ? 'Validation failed' : message;
        details = record.message;
      }
      if (record.issues !== undefined) details = record.issues;
      else if (record.details !== undefined) details = record.details;
    }

    return {
      statusCode: status,
      code,
      message,
      ...(details === undefined ? {} : { details }),
    };
  }

  private fromPrismaError(error: Prisma.PrismaClientKnownRequestError): ErrorBody {
    const target = Array.isArray(error.meta?.target)
      ? (error.meta?.target as string[]).join(',')
      : String(error.meta?.target ?? '');

    switch (error.code) {
      case 'P2002':
        return {
          statusCode: 409,
          code: 'CONFLICT',
          message: target.includes('email')
            ? 'That email address is already registered.'
            : 'That resource already exists.',
        };
      case 'P2025':
        return { statusCode: 404, code: 'NOT_FOUND', message: 'Resource not found.' };
      case 'P2003':
        return { statusCode: 400, code: 'INVALID_RELATION', message: 'A related resource is missing.' };
      default:
        return { statusCode: 500, code: 'INTERNAL_ERROR', message: 'Internal server error' };
    }
  }
}
