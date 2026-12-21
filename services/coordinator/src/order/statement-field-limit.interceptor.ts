import { BadRequestException, CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable, catchError, throwError } from 'rxjs';
import { STATEMENT_TOO_LONG } from './dispute-statement.sentences';

@Injectable()
export class StatementFieldLimitInterceptor implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(
      catchError((err: unknown) =>
        throwError(() =>
          err instanceof BadRequestException && /^Field value too long/.test(err.message)
            ? new BadRequestException(STATEMENT_TOO_LONG)
            : err,
        ),
      ),
    );
  }
}
