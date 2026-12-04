import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsDefined, IsNumber, IsString, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';

export class ActivityRubricRowDto {
  @Transform(({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() : value)
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  description: string;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100)
  points: number;
}

export class ActivityRubricDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ArrayUnique((row: ActivityRubricRowDto) => typeof row?.description === 'string' ? row.description.trim().toLowerCase() : row?.description)
  @IsDefined({ each: true })
  @ValidateNested({ each: true })
  @Type(() => ActivityRubricRowDto)
  rows: ActivityRubricRowDto[];
}
