import { Column, Entity, Index, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { Activity } from './activity.entity';
import { User } from './user.entity';
import { dateColumnType } from '../database/database-column-types';

export enum SubmissionStatus {
  NOT_SUBMITTED = 'not_submitted',
  SUBMITTED = 'submitted',
  UNDER_REVIEW = 'under_review',
  EVALUATED = 'evaluated',
}

export enum EvaluationStatus {
  NOT_REQUESTED = 'not_requested',
  PENDING = 'pending',
  MANUAL_REQUIRED = 'manual_required',
  ANALYZED = 'analyzed',
  VALIDATED = 'validated',
}

export type LearningOutcomeAssessment = {
  learningOutcome: string;
  score: number | null;
  explanation: string;
  evidence: string[];
};

export type PromptPurpose =
  | 'exploration'
  | 'generation'
  | 'drafting'
  | 'correction'
  | 'verification'
  | 'refinement'
  | 'other';

export type PromptAssessment = {
  scorePercentage: number | null;
  summary: string;
  dimensions: {
    relevance: number | null;
    clarity: number | null;
    refinement: number | null;
    verification: number | null;
    criticalThinking: number | null;
  };
  /** Optional for compatibility with assessments saved before dimension rationales were added. */
  dimensionExplanations?: {
    relevance: string;
    clarity: string;
    refinement: string;
    verification: string;
    criticalThinking: string;
  };
  prompts: Array<{
    sequence: number;
    content: string;
    purpose: PromptPurpose;
    score: number | null;
    explanation: string;
  }>;
};

@Entity('submissions')
@Index(['student', 'activity'], { unique: true })
export class Submission {
  @PrimaryGeneratedColumn()
  id: number;

  @ManyToOne(() => User, { eager: true, onDelete: 'CASCADE' })
  student: User;

  @ManyToOne(() => Activity, { eager: true, onDelete: 'CASCADE' })
  activity: Activity;

  @Column({ type: 'simple-enum', enum: SubmissionStatus, default: SubmissionStatus.NOT_SUBMITTED })
  status: SubmissionStatus;

  @Column({ type: 'simple-enum', enum: EvaluationStatus, default: EvaluationStatus.NOT_REQUESTED })
  evaluationStatus: EvaluationStatus;

  @Column({ default: false })
  manualReviewRequired: boolean;

  @Column({ type: dateColumnType, nullable: true })
  submittedAt: Date | null;

  @Column({ type: 'text', default: '' })
  productText: string;

  @Column({ default: '' })
  productUrl: string;

  @Column({ type: 'varchar', nullable: true })
  fileName: string | null;

  @Column({ type: 'varchar', nullable: true })
  fileMimeType: string | null;

  /** Reference to the Azure Blob or local document repository object. */
  @Column({ default: '' })
  fileStorageKey: string;

  @Column({ type: 'integer', nullable: true })
  fileSize: number | null;

  /** Kept for backwards compatibility with submissions created before the document repository. */
  @Column({ type: 'text', nullable: true, select: false })
  fileBase64: string | null;

  @Column({ type: 'text', default: '' })
  feedback: string;

  /** Teacher override: private draft until status is EVALUATED. */
  @Column({ type: 'float', nullable: true })
  publishedGradePercentage: number | null;

  /** @deprecated Campo histórico; la sugerencia porcentual se deriva de la rúbrica y no se persiste. */
  @Column({ type: 'float', nullable: true })
  aiPossibleGrade: number | null;

  @Column({ type: 'text', default: '' })
  aiStrengths: string;

  @Column({ type: 'text', default: '' })
  aiImprovements: string;

  @Column({ type: 'text', default: '' })
  aiComparison: string;

  @Column({ type: 'integer', nullable: true })
  aiUnderstandingScore: number | null;

  @Column({ type: 'text', default: '' })
  aiUnderstandingExplanation: string;

  @Column({ type: 'simple-json', default: '[]' })
  aiLearningOutcomeAssessments: LearningOutcomeAssessment[];

  @Column({ type: 'simple-json', nullable: true })
  aiPromptAssessment: PromptAssessment | null;

  @Column({ type: dateColumnType, nullable: true })
  aiAnalyzedAt: Date | null;

  @Column({ type: dateColumnType, nullable: true })
  notificationSentAt: Date | null;
}
