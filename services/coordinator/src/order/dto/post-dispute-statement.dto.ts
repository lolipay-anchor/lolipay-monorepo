import { Transform } from 'class-transformer';
import { Matches, MaxLength } from 'class-validator';
import { STATEMENT_EMPTY_TEXT, STATEMENT_HIDDEN_CHAR, STATEMENT_TOO_LONG } from '../dispute-statement.sentences';
import { DISPUTE_NOTE_ALLOWED_RE, DISPUTE_NOTE_HAS_CONTENT_RE, DISPUTE_NOTE_MAX_LEN } from './post-dispute.dto';

export class PostDisputeStatementDto {
  @Transform(({ value }) => (typeof value === 'string' ? value : ''))
  @Matches(DISPUTE_NOTE_HAS_CONTENT_RE, { message: STATEMENT_EMPTY_TEXT })
  @MaxLength(DISPUTE_NOTE_MAX_LEN, { message: STATEMENT_TOO_LONG })
  @Matches(DISPUTE_NOTE_ALLOWED_RE, { message: STATEMENT_HIDDEN_CHAR })
  note!: string;
}
