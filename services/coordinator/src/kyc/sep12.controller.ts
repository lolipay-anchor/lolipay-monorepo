import { Throttle } from '@nestjs/throttler';
import {
  BadRequestException,
  Body,
  CallHandler,
  Controller,
  Delete,
  ExecutionContext,
  ForbiddenException,
  Get,
  HttpCode,
  NestInterceptor,
  NotFoundException,
  Param,
  Put,
  Query,
  Req,
  UnsupportedMediaTypeException,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { AnyFilesInterceptor } from '@nestjs/platform-express';
import { AuthGuard } from '@nestjs/passport';
import { catchError, throwError } from 'rxjs';
import { AllowTokenClasses } from '../auth/token-class.interceptor';
import { accountOf } from '../sep10/account-signers.service';
import { NO_BRACKETED_FIELD_NAMES } from '../order/multipart-limits';
import { CustomerQueryDto } from './dto/customer-query.dto';
import { CustomerPutDto } from './dto/customer-put.dto';
import { Sep12Service } from './sep12.service';

const MULTIPART_REFUSALS: Record<string, string> = {
  'Too many files': 'This endpoint takes no files',
  'Malformed content type': 'this multipart header cannot be read',
};

export class RefuseUnreadableMultipart implements NestInterceptor {
  intercept(_ctx: ExecutionContext, next: CallHandler) {
    return next.handle().pipe(
      catchError((e: any) =>
        throwError(() => (MULTIPART_REFUSALS[e?.message] ? new BadRequestException(MULTIPART_REFUSALS[e.message]) : e)),
      ),
    );
  }
}

export const SEP12_PUT_MULTIPART = {
  limits: { files: 0, fieldSize: 1024, fields: 20, parts: 24, ...NO_BRACKETED_FIELD_NAMES },
};

function speaksFor(subject: string): { account: string; memo?: string } {
  const memo = subject.split(':')[1];
  try {
    return { account: accountOf(subject), memo };
  } catch {
    throw new NotFoundException('this token names an account that cannot be read');
  }
}

function assertOwnId(id: string | undefined, subject: string) {
  if (id != null && id !== subject) {
    throw new NotFoundException('no customer by that id belongs to this account');
  }
}

@Controller('customer')
@UseGuards(AuthGuard('jwt'))
export class Sep12Controller {
  constructor(private sep12: Sep12Service) {}

  @Get()
  @AllowTokenClasses('sep10')
  async get(@Req() req: any, @Query() query: CustomerQueryDto) {
    const subject: string = req.user.address;
    const speaking = speaksFor(subject);
    assertOwnId(query.id, subject);
    if (query.account !== undefined && query.account !== speaking.account) {
      throw new NotFoundException('no customer by that account belongs to this token');
    }
    if (query.memo !== undefined && query.memo !== speaking.memo) {
      throw new NotFoundException('no customer by that memo belongs to this token');
    }
    return this.sep12.get(subject);
  }

  @Delete(':account')
  @HttpCode(200)
  @AllowTokenClasses('sep10')
  async forget(@Req() req: any, @Param('account') account: string) {
    const subject: string = req.user.address;
    if (account !== subject && account !== speaksFor(subject).account) {
      throw new ForbiddenException('this token does not speak for that account');
    }
    const forgotten = await this.sep12.forget(subject);
    if (forgotten === 0) throw new NotFoundException('this anchor holds nothing about that customer');
  }

  @Throttle({ default: { ttl: 3_600_000, limit: 40 } })
  @Put()
  @UseInterceptors(RefuseUnreadableMultipart, AnyFilesInterceptor(SEP12_PUT_MULTIPART))
  @HttpCode(202)
  @AllowTokenClasses('sep10')
  async put(@Req() req: any, @Body() dto: CustomerPutDto) {
    if (req.is('json') !== null && (!req.body || Object.values(req.body).includes(undefined))) {
      throw new UnsupportedMediaTypeException('this endpoint reads JSON, URL-encoded or multipart text fields, and the body sent could not be read as one');
    }
    const subject: string = req.user.address;
    const speaking = speaksFor(subject);
    assertOwnId(dto.id, subject);
    if (dto.account !== undefined && dto.account !== speaking.account) {
      throw new BadRequestException('account does not match the account this token speaks for');
    }
    if (dto.memo !== undefined && dto.memo !== speaking.memo) {
      throw new BadRequestException('memo does not match the memo this token carries');
    }
    const { id: _i, transaction_id: _ti, account: _a, memo: _m, memo_type: _mt, type: _t, ...fields } = dto;
    return this.sep12.put(subject, fields as Record<string, string>);
  }
}
