import { BadRequestException, CallHandler, ExecutionContext, INestApplication, NestInterceptor, ValidationPipe } from '@nestjs/common';
import { catchError, throwError } from 'rxjs';
import helmet from 'helmet';
import { applyCors } from './anchor/anchor-cors';
import { AppConfigService } from './config/app-config.service';

export const RAW_BODY_ROUTE = '/webhooks/didit';

export function refuseMultipartThatIsNotFormData(req: any, res: any, next: () => void) {
  const type = String(req.headers?.['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  if (type.startsWith('multipart/') && type !== 'multipart/form-data') {
    return res.status(415).json({
      statusCode: 415,
      error: 'Unsupported Media Type',
      message: 'multipart bodies must be multipart/form-data',
    });
  }
  next();
}

export class RefuseMalformedMultipartHeader implements NestInterceptor {
  intercept(_ctx: ExecutionContext, next: CallHandler) {
    return next.handle().pipe(
      catchError((e: any) =>
        throwError(() => (e?.message === 'Malformed content type' ? new BadRequestException('this multipart header cannot be read') : e)),
      ),
    );
  }
}

export function configureHttp(app: INestApplication): void {
  app.getHttpAdapter().getInstance().set('trust proxy', 1);
  app.use(helmet());
  applyCors(app, app.get(AppConfigService).corsOrigins);
  app.use(refuseMultipartThatIsNotFormData);
  app.useGlobalInterceptors(new RefuseMalformedMultipartHeader());
  app.use(
    require('express').json({
      limit: '100kb',
      verify: (req: any, _res: unknown, buf: Buffer) => {
        const path = String(req.url ?? '').split('?')[0].toLowerCase();
        if (path.startsWith(RAW_BODY_ROUTE)) req.rawBody = buf;
      },
    }),
  );
  app.use(require('express').urlencoded({ extended: false, limit: '100kb' }));
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );
}
