import { IsIn, IsNotEmpty, IsOptional, IsString, MaxLength, Matches } from 'class-validator';
import { ALL_DISPUTE_REASONS } from '../dispute.util';

export const DISPUTE_NOTE_ALLOWED_RE = /^[^\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F\u00AD\u061C\u180E\u200B\u200E\u200F\u2028\u2029\u202A-\u202E\u2060-\u206F\uFEFF\uFFF9-\uFFFB\uDB40\u034F\u115F\u1160\u3164\uFFA0\u17B4\u17B5]*$/;
export const DISPUTE_NOTE_MAX_LEN = 500;
export const DISPUTE_NOTE_HAS_CONTENT_RE = /[^\s\u200C\u200D]/;

export const EVIDENCE_URL_RE = /^evidence\/[A-Za-z0-9-]+\.(jpg|png|webp|pdf)$/;

export class PostDisputeDto {
  @IsString()
  @IsIn(ALL_DISPUTE_REASONS)
  reason!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(DISPUTE_NOTE_MAX_LEN)
  @Matches(DISPUTE_NOTE_HAS_CONTENT_RE, { message: 'note must not be empty' })
  @Matches(DISPUTE_NOTE_ALLOWED_RE, { message: 'note must not contain control characters' })
  note!: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  @Matches(EVIDENCE_URL_RE, { message: 'evidenceUrl must be a valid evidence/<file> path' })
  evidenceUrl?: string;
}
