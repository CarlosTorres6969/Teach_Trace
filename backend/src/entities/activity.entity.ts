import {
  Column,
  CreateDateColumn,
  Entity,
  ManyToOne,
  OneToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Rubric } from './rubric.entity';
import { AcademicClass } from './class.entity';
import { User } from './user.entity';
import { dateColumnType } from '../database/database-column-types';

export enum ActivityPhase {
  BASELINE = 'baseline',
  PILOT = 'pilot',
}

export type ActivityView = {
  studentId: number;
  viewedAt: string;
};

export type TeacherContextDocument = {
  fileName: string;
  mimeType: string;
  size: number;
  storageKey: string;
  text: string;
};

@Entity('activities')
export class Activity {
  @PrimaryGeneratedColumn()
  id: number;

  @Column()
  title: string;

  @Column()
  subject: string;

  @Column({ type: 'date' })
  dueDate: string;

  @Column()
  activityType: string;

  @Column({ type: 'text', default: '' })
  agentInstructions: string;

  // Private teacher material: never loaded by ordinary/student queries.
  @Column({ type: 'simple-json', nullable: true, select: false })
  teacherContextDocument: TeacherContextDocument | null;

  @Column({ type: 'simple-enum', enum: ActivityPhase, default: ActivityPhase.PILOT })
  evaluationPhase: ActivityPhase;

  @Column({ type: 'simple-json', default: '[]' })
  learningOutcomes: string[];

  @ManyToOne(() => User, { eager: true, onDelete: 'CASCADE' })
  teacher: User;

  @ManyToOne(() => AcademicClass, (academicClass) => academicClass.activities, {
    eager: true,
    nullable: false,
    onDelete: 'CASCADE',
  })
  academicClass: AcademicClass;

  @Column({ default: false })
  manualEvaluationRequired: boolean;

  @Column({ default: false })
  published: boolean;

  @Column({ type: 'float', default: 1.0 })
  weight: number;

  @Column({ type: dateColumnType, nullable: true })
  archivedAt: Date | null;

  @Column({ type: 'simple-json', default: '[]' })
  viewedByStudents: ActivityView[];

  @CreateDateColumn()
  createdAt: Date;

  @OneToOne(() => Rubric, (rubric) => rubric.activity, { nullable: true })
  rubric: Rubric | null;
}
