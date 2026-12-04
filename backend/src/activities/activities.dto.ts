import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { ActivityPhase } from '../entities/activity.entity';
import { ActivityRubricDto } from '../rubrics/activity-rubric.dto';

export const MAX_LEARNING_OUTCOMES = 20;
export const MAX_LEARNING_OUTCOME_LENGTH = 500;
export const MAX_AGENT_INSTRUCTIONS_LENGTH = 5000;

const trimString = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class CreateActivityDto {
  @IsOptional()
  @ValidateNested()
  @Type(() => ActivityRubricDto)
  rubric?: ActivityRubricDto;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) => Array.isArray(value) ? value.map((item) => typeof item === 'string' ? item.trim() : item) : value)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @Matches(/\S/u, { each: true })
  @MaxLength(500, { each: true })
  learningOutcomes?: string[];
  @Transform(trimString)
  @IsString()
  @Matches(/\S/u, { message: 'El título debe contener texto' })
  @MaxLength(160)
  title: string;

  @IsInt()
  @Min(1)
  classId: number;

  @IsDateString()
  dueDate: string;

  @Transform(trimString)
  @IsString()
  @Matches(/\S/u, { message: 'El tipo de actividad debe contener texto' })
  @MaxLength(80)
  activityType: string;

  // Compatibilidad con clientes anteriores. El nuevo flujo siempre usa la fase piloto.
  @IsOptional()
  @IsEnum(ActivityPhase)
  evaluationPhase?: ActivityPhase;

  @IsOptional()
  @IsInt()
  @Min(1)
  rubricId?: number;

  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(MAX_AGENT_INSTRUCTIONS_LENGTH)
  agentInstructions?: string;

  @IsOptional()
  @IsNumber()
  @Min(0.1)
  @Max(100)
  weight?: number;
}

export class UpdateActivityDueDateDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'La fecha de entrega debe tener formato AAAA-MM-DD' })
  @IsDateString({ strict: true }, { message: 'La fecha de entrega debe ser una fecha válida' })
  dueDate: string;
}

export class UpdateActivityTitleDto {
  @Transform(trimString)
  @IsString()
  @Matches(/\S/u, { message: 'El nombre de la actividad debe contener texto' })
  @MaxLength(160)
  title: string;
}

export class PrepareTeacherContextUploadDto {
  @IsString()
  @MaxLength(255)
  @Matches(/\.(pdf|docx)$/i, { message: 'Selecciona un PDF o Word (.docx)' })
  fileName: string;

  @IsInt()
  @Min(5)
  @Max(10 * 1024 * 1024, { message: 'El documento no puede superar 10 MB' })
  fileSize: number;
}

export class SaveTeacherContextDto {
  @IsOptional()
  @IsString()
  @MaxLength(4096)
  uploadToken?: string;
}

export class UpdateLearningOutcomesDto {
  @Transform(({ value }: { value: unknown }) =>
    Array.isArray(value)
      ? value.map((outcome) => (typeof outcome === 'string' ? outcome.trim() : outcome))
      : value,
  )
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_LEARNING_OUTCOMES)
  @IsString({ each: true })
  @Matches(/\S/u, {
    each: true,
    message: 'Cada resultado de aprendizaje debe contener texto',
  })
  @MaxLength(MAX_LEARNING_OUTCOME_LENGTH, {
    each: true,
    message: `Cada resultado de aprendizaje puede tener hasta ${MAX_LEARNING_OUTCOME_LENGTH} caracteres`,
  })
  learningOutcomes: string[];
}
