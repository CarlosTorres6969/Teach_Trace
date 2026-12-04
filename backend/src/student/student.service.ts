import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import {
  ActivitiesService,
  StudentActivityFilter,
} from '../activities/activities.service';
import { AiDeclarationsService } from '../ai-declarations/ai-declarations.service';
import {
  AiConversation,
  AiMessageRole,
} from '../entities/ai-conversation.entity';
import { Logbook } from '../entities/logbook.entity';
import { Submission, SubmissionStatus } from '../entities/submission.entity';
import { Valuation } from '../entities/valuation.entity';
import { User } from '../entities/user.entity';
import { LogbooksService } from '../logbooks/logbooks.service';
import { SubmissionsService, UploadedAcademicFile } from '../submissions/submissions.service';
import { SubmitEvidenceDto } from '../submissions/submit-evidence.dto';
import { PrepareSubmissionUploadDto } from '../submissions/prepare-submission-upload.dto';
import { explicitPublishedGrade, publishedGradeAsLevel } from '../submissions/published-grade';
import { rubricPercentage } from '../rubrics/weighted-rubric';
import { UpdateLogbookDto } from '../logbooks/update-logbook.dto';
import { UpdateAiDeclarationDto } from '../ai-declarations/update-ai-declaration.dto';

@Injectable()
export class StudentService {
  constructor(
    private readonly activitiesService: ActivitiesService,
    private readonly logbooksService: LogbooksService,
    private readonly declarationsService: AiDeclarationsService,
    private readonly submissionsService: SubmissionsService,
    @InjectRepository(Submission)
    private readonly submissions: Repository<Submission>,
    @InjectRepository(Valuation)
    private readonly valuations: Repository<Valuation>,
    @InjectRepository(Logbook)
    private readonly logbooks: Repository<Logbook>,
    @InjectRepository(AiConversation)
    private readonly conversations: Repository<AiConversation>,
  ) {}

  async listActivities(studentId: number, requestedFilter?: string) {
    const filter = (requestedFilter ?? 'all') as StudentActivityFilter;
    const activities = await this.activitiesService.listForStudent(studentId, filter);
    const activityIds = activities.map((activity) => activity.id);
    const [logbooks, conversations, submissions] = activityIds.length
      ? await Promise.all([
          this.logbooks.find({
            where: { student: { id: studentId }, activity: { id: In(activityIds) } },
          }),
          this.conversations.find({
            where: { student: { id: studentId }, activity: { id: In(activityIds) } },
            relations: { messages: true },
          }),
          this.submissions.find({
            where: { student: { id: studentId }, activity: { id: In(activityIds) } },
          }),
        ])
      : [[], [], []];
    const logbooksByActivity = new Map(logbooks.map((item) => [item.activity.id, item]));
    const conversationsByActivity = new Map(
      conversations.map((item) => [item.activity.id, item]),
    );
    const submissionsByActivity = new Map(
      submissions.map((item) => [item.activity.id, item]),
    );
    return Promise.all(
      activities.map(async (activity) => {
        const submission = submissionsByActivity.get(activity.id);
        const progress = this.completionProgress(
          logbooksByActivity.get(activity.id),
          conversationsByActivity.get(activity.id),
          submission,
        );
        const finalScore = await this.getActivityFinalScore(studentId, activity.id);
        return {
          id: activity.id,
          title: activity.title,
          subject: activity.subject,
          dueDate: activity.dueDate,
          weight: activity.weight,
          academicClass: activity.academicClass
            ? {
                id: activity.academicClass.id,
                name: activity.academicClass.name,
                code: activity.academicClass.code,
              }
            : null,
          submissionStatus: submission?.status ?? SubmissionStatus.NOT_SUBMITTED,
          finalScore,
          gradePercentage: finalScore === null ? null : (submission ? explicitPublishedGrade(submission) : null) ?? Math.round((finalScore - 1) / 3 * 10_000) / 100,
          createdAt: activity.createdAt,
          isNew: this.isUnviewedWithinDays(activity, studentId, 3),
          logbookStatus: progress.logbookStatus,
          completionPercentage: progress.percentage,
          missingSections: progress.missingSections,
        };
      }),
    );
  }

  async getNewActivityCount(studentId: number) {
    const activities = await this.activitiesService.listForStudent(studentId, 'all');
    return {
      count: activities.filter((activity) => this.isUnviewedWithinDays(activity, studentId, 7))
        .length,
    };
  }

  markActivityViewed(studentId: number, activityId: number) {
    return this.activitiesService.markViewed(studentId, activityId);
  }

  getLogbook(studentId: number, activityId: number) {
    return this.logbooksService.getForStudent(studentId, activityId);
  }

  updateLogbook(student: User, activityId: number, input: UpdateLogbookDto) {
    return this.logbooksService.update(student, activityId, input);
  }

  getSubmissionStatus(studentId: number, activityId: number) {
    return this.submissionsService.getStatus(studentId, activityId);
  }

  getAiDeclaration(studentId: number, activityId: number) {
    return this.declarationsService.getForStudent(studentId, activityId);
  }

  updateAiDeclaration(student: User, activityId: number, input: UpdateAiDeclarationDto) {
    return this.declarationsService.update(student, activityId, input);
  }

  submitEvidence(
    student: User,
    activityId: number,
    input: SubmitEvidenceDto,
    file?: UploadedAcademicFile,
  ) {
    return this.submissionsService.submit(student, activityId, input, file);
  }

  prepareSubmissionUpload(student: User, activityId: number, input: PrepareSubmissionUploadDto) {
    return this.submissionsService.prepareUpload(student, activityId, input);
  }

  // ─── Helpers privados ────────────────────────────────────────────────────────

  /**
   * Nota final publicada de un estudiante en una actividad.
   * Solo cuenta si: submission.status === EVALUATED y todas las valoraciones usadas
   * tienen confirmed === true. Devuelve null si la entrega no está publicada.
   */
  private async getActivityFinalScore(studentId: number, activityId: number): Promise<number | null> {
    const submission = await this.submissions.findOne({
      where: { student: { id: studentId }, activity: { id: activityId } },
      relations: { activity: { rubric: true } },
    });
    // Solo contar notas de entregas completamente evaluadas
    if (!submission || submission.status !== SubmissionStatus.EVALUATED) return null;
    const explicitLevel = publishedGradeAsLevel(submission);
    if (explicitLevel !== null) return explicitLevel;

    const valuationList = await this.valuations.find({
      where: { submission: { id: submission.id } },
    });
    if (submission.activity.rubric?.criteria.some((criterion) => criterion.maxPoints !== undefined)) {
      const percentage = rubricPercentage(submission.activity.rubric.criteria, valuationList, 'teacher');
      return percentage === null ? null : 1 + percentage * 3 / 100;
    }
    const confirmedValues = valuationList
      .filter((v) => v.confirmed && v.teacherValue !== null)
      .map((v) => v.teacherValue as number);
    if (!confirmedValues.length) return null;
    return confirmedValues.reduce((a, b) => a + b, 0) / confirmedValues.length;
  }

  /**
   * Versión batch de getActivityFinalScore para múltiples entregas en una sola consulta.
   * Evita el patrón N+1 al calcular promedios de clase.
   * Devuelve un Map<submissionId, avgScore> solo para entregas EVALUATED con confirmed values.
   */
  private async getBatchFinalScores(submissionIds: number[]): Promise<Map<number, number>> {
    if (!submissionIds.length) return new Map();
    const valuationList = await this.valuations.find({
      where: submissionIds.map((id) => ({ submission: { id }, confirmed: true })),
      relations: { activity: { rubric: true } },
    });
    const bySubmission = new Map<number, number[]>();
    for (const v of valuationList) {
      if (v.teacherValue === null) continue;
      const sid = (v.submission as unknown as { id: number }).id ?? v.id;
      // TypeORM en eager devuelve submission como objeto — accedemos al id del join
      const subId = (v as unknown as { submissionId?: number }).submissionId
        ?? (v.submission as unknown as { id: number })?.id;
      if (!subId) continue;
      if (!bySubmission.has(subId)) bySubmission.set(subId, []);
      bySubmission.get(subId)!.push(v.teacherValue);
    }
    const result = new Map<number, number>();
    for (const [subId, vals] of bySubmission) {
      const submissionValuations = valuationList.filter((valuation) => valuation.submission?.id === subId);
      const criteria = submissionValuations[0]?.activity?.rubric?.criteria;
      if (criteria?.some((criterion) => criterion.maxPoints !== undefined)) {
        const percentage = rubricPercentage(criteria, submissionValuations, 'teacher');
        if (percentage !== null) result.set(subId, 1 + percentage * 3 / 100);
      } else result.set(subId, vals.reduce((a, b) => a + b, 0) / vals.length);
    }
    return result;
  }

  private completionProgress(
    logbook?: Logbook,
    conversation?: AiConversation,
    submission?: Submission,
  ) {
    const messages = conversation?.messages ?? [];
    const conversationComplete = Boolean(
      messages.length > 0 &&
        messages.every((message) => message.content.trim()) &&
        messages.some(
          (message) => message.role === AiMessageRole.STUDENT && message.content.trim(),
        ) &&
        messages.some(
          (message) => message.role === AiMessageRole.AI && message.content.trim(),
        ),
    );
    const productDelivered = Boolean(
      submission && submission.status !== SubmissionStatus.NOT_SUBMITTED,
    );
    const steps = [
      { name: 'ideas iniciales', complete: Boolean(logbook?.initialIdeas.trim()) },
      {
        name: 'interacción con IA',
        complete: Boolean(logbook?.prompts.trim()) && conversationComplete,
      },
      {
        name: 'validaciones y decisiones',
        complete: Boolean(logbook?.validationsAndDecisions.trim()),
      },
      { name: 'reflexión final', complete: Boolean(logbook?.finalReflection.trim()) },
      { name: 'entrega final', complete: productDelivered },
    ];
    const completedLogbookSteps = steps.slice(0, 4).filter((step) => step.complete).length;
    const logbookStarted = Boolean(
      logbook &&
        [
          logbook.initialIdeas,
          logbook.prompts,
          logbook.validationsAndDecisions,
          logbook.finalReflection,
        ].some((value) => value.trim()),
    ) || messages.some((message) => message.content.trim());
    const completedSteps = steps.filter((step) => step.complete).length;
    return {
      percentage: completedSteps * 20,
      missingSections: steps.filter((step) => !step.complete).map((step) => step.name),
      logbookStatus:
        completedLogbookSteps === 4
          ? 'complete'
          : logbookStarted
            ? 'in_progress'
            : 'not_started',
    };
  }

  private isUnviewedWithinDays(
    activity: { createdAt: Date; viewedByStudents?: Array<{ studentId: number }> },
    studentId: number,
    days: number,
  ) {
    if (activity.viewedByStudents?.some((view) => view.studentId === studentId)) return false;
    const age = Date.now() - new Date(activity.createdAt).getTime();
    return age >= 0 && age <= days * 24 * 60 * 60 * 1000;
  }

  // ─── Proyección ───────────────────────────────────────────────────────────────

  async getProjection(studentId: number, classId: number) {
    const activities = await this.activitiesService.listForStudent(studentId);
    // Filtrar solo las de esta clase
    const classActivities = activities.filter(
      (a) => a.academicClass?.id === classId,
    );
    if (!classActivities.length) {
      return {
        classId,
        totalActivities: 0,
        completedActivities: 0,
        pendingActivities: 0,
        currentWeightedScore: null,
        projectedFinalScore: null,
        projectedPercentage: null,
        requiredAvgToPass: null,
        passingThreshold: 2.6,
        activities: [],
      };
    }

    // Escala 1-4 → porcentaje: (score - 1) / 3 * 100
    const toPercent = (score: number) => Math.round(((score - 1) / 3) * 100);

    type ActivityProjection = {
      id: number;
      title: string;
      dueDate: string;
      weight: number;
      status: string;
      finalScore: number | null;
      percentage: number | null;
    };

    const activityProjections: ActivityProjection[] = await Promise.all(
      classActivities.map(async (activity) => {
        const finalScore = await this.getActivityFinalScore(studentId, activity.id);
        const submission = await this.submissions.findOne({
          where: { student: { id: studentId }, activity: { id: activity.id } },
        });
        return {
          id: activity.id,
          title: activity.title,
          dueDate: activity.dueDate,
          weight: activity.weight ?? 1.0,
          status: submission?.status ?? 'not_submitted',
          finalScore,
          percentage: submission ? explicitPublishedGrade(submission) ?? (finalScore !== null ? toPercent(finalScore) : null) : null,
        };
      }),
    );

    // Separar completadas (con teacherValue) de pendientes
    const completed = activityProjections.filter((a) => a.finalScore !== null);
    const pending = activityProjections.filter((a) => a.finalScore === null);

    // Nota ponderada actual: Σ(score × weight) / Σ(weight) para completadas
    const sumWeightedScores = completed.reduce((acc, a) => acc + (a.finalScore! * a.weight), 0);
    const sumCompletedWeights = completed.reduce((acc, a) => acc + a.weight, 0);
    const currentWeightedScore = sumCompletedWeights > 0
      ? sumWeightedScores / sumCompletedWeights
      : null;

    // Proyección: si mantengo el mismo promedio en las pendientes
    const totalWeight = activityProjections.reduce((acc, a) => acc + a.weight, 0);
    const sumPendingWeights = pending.reduce((acc, a) => acc + a.weight, 0);

    let projectedFinalScore: number | null = null;
    if (currentWeightedScore !== null) {
      const projectedPendingContribution = currentWeightedScore * sumPendingWeights;
      projectedFinalScore = (sumWeightedScores + projectedPendingContribution) / totalWeight;
    }

    const projectedPercentage = projectedFinalScore !== null
      ? toPercent(projectedFinalScore)
      : null;

    // ¿Cuánto necesito en las pendientes para llegar al 80 % (≈ nivel 3.4 en escala 1-4)?
    // 80 % en escala 1-4 = 1 + 0.80 * 3 = 3.4
    const passingThreshold = 3.4; // equivale a 80%
    let requiredAvgToPass: number | null = null;
    if (sumPendingWeights > 0) {
      // passingThreshold * totalWeight = sumWeightedScores + requiredAvg * sumPendingWeights
      const required = (passingThreshold * totalWeight - sumWeightedScores) / sumPendingWeights;
      requiredAvgToPass = Math.max(1, Math.min(4, required));
    }

    return {
      classId,
      totalActivities: classActivities.length,
      completedActivities: completed.length,
      pendingActivities: pending.length,
      currentWeightedScore,
      projectedFinalScore,
      projectedPercentage,
      requiredAvgToPass,
      passingThreshold,
      activities: activityProjections,
    };
  }

  // ─── Gráfico de evolución ─────────────────────────────────────────────────────

  async getPerformanceChart(studentId: number, classId?: number) {
    const toPercent = (score: number) => Math.round(((score - 1) / 3) * 100);

    const allActivities = await this.activitiesService.listForStudent(studentId);
    const activities = classId
      ? allActivities.filter((a) => a.academicClass?.id === classId)
      : allActivities;

    // Ordenar cronológicamente por dueDate
    const sorted = [...activities].sort((a, b) => a.dueDate.localeCompare(b.dueDate));

    // ─── Cargar todas las submissions de estas actividades en UNA sola query (evita N+1) ───
    const activityIds = sorted.map((a) => a.id);
    if (!activityIds.length) {
      return { labels: [], myGrades: [], classAverage: [], trendLine: [], activities: [] };
    }

    const allSubmissions = await this.submissions.find({
      where: activityIds.map((id) => ({ activity: { id } })),
    });

    // Separar submissions por actividad
    const submsByActivity = new Map<number, typeof allSubmissions>();
    for (const sub of allSubmissions) {
      const aid = (sub.activity as unknown as { id: number }).id;
      if (!submsByActivity.has(aid)) submsByActivity.set(aid, []);
      submsByActivity.get(aid)!.push(sub);
    }

    // Cargar valoraciones de todas las submissions EVALUATED en una sola query
    const evaluatedSubmIds = allSubmissions
      .filter((s) => s.status === SubmissionStatus.EVALUATED)
      .map((s) => s.id);

    const allValuations = evaluatedSubmIds.length
      ? await this.valuations.find({
          where: evaluatedSubmIds.map((id) => ({ submission: { id }, confirmed: true })),
        })
      : [];

    // Agrupar valoraciones por submissionId
    const valsBySubmission = new Map<number, number[]>();
    for (const v of allValuations) {
      if (v.teacherValue === null) continue;
      const subId = (v.submission as unknown as { id: number })?.id;
      if (!subId) continue;
      if (!valsBySubmission.has(subId)) valsBySubmission.set(subId, []);
      valsBySubmission.get(subId)!.push(v.teacherValue);
    }

    // Helper: nota publicada de una submission (solo EVALUATED + confirmed)
    const publishedScore = (sub: (typeof allSubmissions)[0]): number | null => {
      if (sub.status !== SubmissionStatus.EVALUATED) return null;
      const explicitLevel = publishedGradeAsLevel(sub);
      if (explicitLevel !== null) return explicitLevel;
      const criteria = sorted.find((activity) => activity.id === sub.activity.id)?.rubric?.criteria;
      if (criteria?.some((criterion) => criterion.maxPoints !== undefined)) {
        const percentage = rubricPercentage(criteria, allValuations.filter((valuation) => valuation.submission?.id === sub.id), 'teacher');
        return percentage === null ? null : 1 + percentage * 3 / 100;
      }
      const vals = valsBySubmission.get(sub.id);
      if (!vals?.length) return null;
      return vals.reduce((a, b) => a + b, 0) / vals.length;
    };

    const labels: string[] = [];
    const myGrades: (number | null)[] = [];
    const classAverage: (number | null)[] = [];
    const activityMeta: Array<{
      id: number;
      title: string;
      dueDate: string;
      submittedAt: string | null;
    }> = [];

    for (const activity of sorted) {
      labels.push(activity.dueDate);

      const actSubs = submsByActivity.get(activity.id) ?? [];

      // Nota propia — solo si está publicada
      const mySub = actSubs.find((s) => s.student.id === studentId);
      activityMeta.push({
        id: activity.id,
        title: activity.title,
        dueDate: activity.dueDate,
        submittedAt: mySub?.submittedAt?.toISOString() ?? null,
      });
      const myScore = mySub ? publishedScore(mySub) : null;
      myGrades.push(mySub ? explicitPublishedGrade(mySub) ?? (myScore !== null ? toPercent(myScore) : null) : null);

      // Promedio de clase — solo submissions EVALUATED de compañeros
      const classScores: number[] = [];
      for (const sub of actSubs) {
        const score = publishedScore(sub);
        if (score !== null) classScores.push(explicitPublishedGrade(sub) ?? toPercent(score));
      }
      classAverage.push(
        classScores.length > 0
          ? Math.round(classScores.reduce((a, b) => a + b, 0) / classScores.length)
          : null,
      );
    }

    // Tendencia solo sobre puntos reales (no pendientes) — null en actividades sin nota
    const trendLine = this.linearRegressionOnlyReal(myGrades);

    return { labels, myGrades, classAverage, trendLine, activities: activityMeta };
  }

  // Regresión lineal simple: devuelve un punto por cada label (null si no hay datos suficientes)
  private linearRegression(values: (number | null)[]): (number | null)[] {
    const points: Array<{ x: number; y: number }> = [];
    values.forEach((v, i) => { if (v !== null) points.push({ x: i, y: v }); });
    if (points.length < 2) return values.map(() => null);

    const n = points.length;
    const sumX = points.reduce((acc, p) => acc + p.x, 0);
    const sumY = points.reduce((acc, p) => acc + p.y, 0);
    const sumXY = points.reduce((acc, p) => acc + p.x * p.y, 0);
    const sumX2 = points.reduce((acc, p) => acc + p.x * p.x, 0);
    const denom = n * sumX2 - sumX * sumX;
    if (denom === 0) return values.map(() => null);

    const slope = (n * sumXY - sumX * sumY) / denom;
    const intercept = (sumY - slope * sumX) / n;

    return values.map((_, i) => {
      const val = slope * i + intercept;
      return Math.round(Math.max(0, Math.min(100, val)));
    });
  }

  /**
   * Regresión lineal solo sobre puntos reales — los índices sin nota devuelven null.
   * Esto evita extender la tendencia histórica sobre actividades pendientes.
   */
  private linearRegressionOnlyReal(values: (number | null)[]): (number | null)[] {
    const points: Array<{ x: number; y: number }> = [];
    values.forEach((v, i) => { if (v !== null) points.push({ x: i, y: v }); });
    if (points.length < 2) return values.map(() => null);

    const n = points.length;
    const sumX = points.reduce((acc, p) => acc + p.x, 0);
    const sumY = points.reduce((acc, p) => acc + p.y, 0);
    const sumXY = points.reduce((acc, p) => acc + p.x * p.y, 0);
    const sumX2 = points.reduce((acc, p) => acc + p.x * p.x, 0);
    const denom = n * sumX2 - sumX * sumX;
    if (denom === 0) return values.map(() => null);

    const slope = (n * sumXY - sumX * sumY) / denom;
    const intercept = (sumY - slope * sumX) / n;

    // Solo calcular para índices que tengan nota real, null en el resto
    return values.map((v, i) => {
      if (v === null) return null;
      return Math.round(Math.max(0, Math.min(100, slope * i + intercept)));
    });
  }

  async getResults(studentId: number, activityId: number) {
    const activity = await this.activitiesService.getForStudent(studentId, activityId);
    const submission = await this.submissions.findOne({
      where: { student: { id: studentId }, activity: { id: activityId } },
    });

    const isEvaluated = submission?.status === SubmissionStatus.EVALUATED;

    // Solo exponer valoraciones cuando la evaluación está completamente publicada
    const valuationList =
      isEvaluated && submission
        ? await this.valuations.find({ where: { submission: { id: submission.id } } })
        : [];

    const confirmedValues = valuationList
      .filter((v) => v.teacherValue !== null)
      .map((v) => v.teacherValue as number);

    const weightedPercentage = activity.rubric?.criteria.some((criterion) => criterion.maxPoints !== undefined)
      ? rubricPercentage(activity.rubric.criteria, valuationList, 'teacher') : null;
    const hasWeightedRubric = activity.rubric?.criteria.some((criterion) => criterion.maxPoints !== undefined);
    const finalScore = hasWeightedRubric
      ? weightedPercentage === null ? null : 1 + weightedPercentage * 3 / 100
      :
      confirmedValues.length > 0
        ? confirmedValues.reduce((a, b) => a + b, 0) / confirmedValues.length
        : null;

    return {
      activity: { id: activity.id, title: activity.title },
      status: submission?.status ?? SubmissionStatus.NOT_SUBMITTED,
      // Valoraciones vacías hasta que el docente publique la evaluación completa
      valuations: valuationList.map((v) => ({
        id: v.id,
        criterion: v.criterion,
        dimension: v.dimension,
        aiValue: v.aiValue,
        teacherValue: v.teacherValue,
        teacherComment: v.teacherComment,
        confirmed: v.confirmed,
        maxPoints: activity.rubric?.criteria.find((criterion) => criterion.name === v.criterion)?.maxPoints ?? null,
      })),
      finalScore,
      gradePercentage: isEvaluated && submission
        ? explicitPublishedGrade(submission) ?? (finalScore === null ? null : Math.round((finalScore - 1) / 3 * 10_000) / 100)
        : null,
      // La retroalimentación —incluida cualquier sugerencia IA— se publica
      // únicamente después de la confirmación explícita del docente.
      feedback: isEvaluated ? submission?.feedback ?? '' : '',
    };
  }
}
