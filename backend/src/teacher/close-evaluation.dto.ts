import { IsNumber, Max, Min, ValidateIf } from 'class-validator';

export class CloseEvaluationDto {
  // Omission preserves the legacy rubric-based publication flow; null is not a grade.
  @ValidateIf((_object, value) => value !== undefined)
  @IsNumber({ maxDecimalPlaces: 2, allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(100)
  gradePercentage?: number;
}
