import { IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { SetLpStatusDto } from './set-lp-status.dto';

export class ApproveLpDto extends SetLpStatusDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  contact!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  liquidityProof!: string;
}
