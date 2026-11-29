import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { Observable } from 'rxjs';
import { finalize } from 'rxjs';

@Injectable()
export class LoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger('HTTP');

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const startedAt = Date.now();
    const request = context.switchToHttp().getRequest<Request>();

    return next.handle().pipe(
      finalize(() => {
        const response = context.switchToHttp().getResponse<Response>();
        const duration = Date.now() - startedAt;
        // Only method/path/status/id: never query strings, bodies, cookies, or user data.
        this.logger.log(
          `${request.method} ${request.path} ${response.statusCode} +${duration}ms rid=${request.id ?? '-'}`,
        );
      }),
    );
  }
}
