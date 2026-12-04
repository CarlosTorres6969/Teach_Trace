import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AcademicClass } from '../entities/class.entity';
import { Activity } from '../entities/activity.entity';
import { Submission } from '../entities/submission.entity';
import { Logbook } from '../entities/logbook.entity';
import { AiDeclaration } from '../entities/ai-declaration.entity';
import { AiConversation } from '../entities/ai-conversation.entity';
import { Valuation } from '../entities/valuation.entity';
import { PilotReportQueryDto } from './pilot-report.dto';
import { calculatePilotReport, ReportActivity, ReportClass, ReportSubmission, ReportValuation } from './pilot-report-calculator';

@Injectable()
export class PilotReportsService {
  constructor(private readonly dataSource: DataSource) {}

  async getReport(input: PilotReportQueryDto) {
    const classes = await this.dataSource.getRepository(AcademicClass).createQueryBuilder('c')
      .innerJoin('c.teacher', 'teacher')
      .select('c.id', 'id').addSelect('c.name', 'name').addSelect('c.code', 'code')
      .addSelect('c.period', 'period').addSelect('teacher.name', 'teacher')
      .orderBy('c.period', 'DESC').addOrderBy('c.name', 'ASC').getRawMany<ReportClass>();
    const periods = [...new Set(classes.map((item) => item.period))];
    if (input.period !== undefined && !periods.includes(input.period)) throw new BadRequestException('El período no existe');
    const availableClasses = classes.filter((item) => input.period === undefined || item.period === input.period);
    if (input.classId !== undefined && !availableClasses.some((item) => item.id === input.classId)) throw new BadRequestException('La clase no pertenece al período seleccionado');
    const selectedClasses = availableClasses.filter((item) => input.classId === undefined || item.id === input.classId);
    const classIds = selectedClasses.map((item) => item.id);
    const rawActivities = classIds.length ? await this.dataSource.getRepository(Activity).createQueryBuilder('a')
      .leftJoin('a.rubric', 'rubric')
      .select('a.id', 'id').addSelect('a.title', 'title').addSelect('a.academicClass', 'classId')
      .addSelect('a.evaluationPhase', 'phase').addSelect('CAST(a.dueDate AS TEXT)', 'dueDate').addSelect('rubric.criteria', 'criteria')
      .where('a.academicClass IN (:...classIds)', { classIds }).andWhere('a.published = :published', { published: true })
      .getRawMany<Omit<ReportActivity, 'criteria'> & { criteria: string | ReportActivity['criteria'] | null }>() : [];
    const activities: ReportActivity[] = rawActivities.map((item) => ({ ...item,
      dueDate: typeof item.dueDate === 'string' ? item.dueDate.slice(0, 10) : String(item.dueDate),
      criteria: typeof item.criteria === 'string' ? JSON.parse(item.criteria) : item.criteria ?? [],
    }));
    const activityIds = activities.map((item) => item.id);
    let submissions: ReportSubmission[] = [];
    let valuations: ReportValuation[] = [];
    if (activityIds.length) {
      const hasText = (column: string) => `LENGTH(TRIM(COALESCE(${column}, ''))) > 0`;
      const completeLogbook = ['initialIdeas', 'prompts', 'validationsAndDecisions', 'finalReflection'].map((field) => hasText(`logbook."${field}"`)).join(' AND ');
      const completeDeclaration = `${hasText('declaration."toolName"')} AND ${hasText('declaration."promptSummary"')} AND declaration."usageLevel" BETWEEN 1 AND 3 AND (declaration."usageLevel" = 1 OR ${hasText('declaration.purpose')})`;
      const conversationRole = (role: string) => `EXISTS (SELECT 1 FROM ai_messages message WHERE message."conversationId" = conversation.id AND message.role = '${role}' AND ${hasText('message.content')})`;
      const queries = await Promise.all([
        this.dataSource.getRepository(Submission).createQueryBuilder('s')
          .innerJoin('s.student', 'student')
          .leftJoin(Logbook, 'logbook', 'logbook."studentId" = student.id AND logbook."activityId" = s."activityId"')
          .leftJoin(AiDeclaration, 'declaration', 'declaration."studentId" = student.id AND declaration."activityId" = s."activityId"')
          .leftJoin(AiConversation, 'conversation', 'conversation."studentId" = student.id AND conversation."activityId" = s."activityId"')
          .select('s.id', 'id').addSelect('s.activity', 'activityId').addSelect('student.id', 'studentId')
          .addSelect('student.name', 'studentName').addSelect('s.status', 'status').addSelect('s.submittedAt', 'submittedAt')
          .addSelect('s.notificationSentAt', 'publishedAt').addSelect('s.publishedGradePercentage', 'explicitGrade')
          .addSelect(`(${hasText('s."fileName"')} AND (${hasText('s."fileStorageKey"')} OR ${hasText('s."fileBase64"')}))`, 'hasFile')
          .addSelect(`(${completeLogbook})`, 'completeLogbook')
          .addSelect(`(${conversationRole('student')} AND ${conversationRole('ai')})`, 'completeConversation')
          .addSelect(`(${completeDeclaration})`, 'hasDeclaration')
          .addSelect('declaration.usageLevel', 'declaredLevel').addSelect('declaration.detectedUsageLevel', 'detectedLevel')
          .where('s.activity IN (:...activityIds)', { activityIds }).orderBy('s.id', 'ASC').getRawMany<ReportSubmission>(),
        this.dataSource.getRepository(Valuation).createQueryBuilder('v')
          .select('v.submission', 'submissionId').addSelect('v.criterion', 'criterion').addSelect('v.dimension', 'dimension')
          .addSelect('v.aiValue', 'aiValue').addSelect('v.teacherValue', 'teacherValue').addSelect('v.confirmed', 'confirmed')
          .where('v.activity IN (:...activityIds)', { activityIds }).getRawMany<ReportValuation>(),
      ]);
      submissions = queries[0].map((row) => ({ ...row, hasFile: Boolean(row.hasFile), completeLogbook: Boolean(row.completeLogbook), completeConversation: Boolean(row.completeConversation), hasDeclaration: Boolean(row.hasDeclaration) }));
      valuations = queries[1].map((row) => ({ ...row, confirmed: Boolean(row.confirmed) }));
    }
    return { ...calculatePilotReport({ classes: selectedClasses, activities, submissions, valuations }),
      filters: { period: input.period ?? null, classId: input.classId ?? null },
      options: { periods, classes: availableClasses },
    };
  }
}
