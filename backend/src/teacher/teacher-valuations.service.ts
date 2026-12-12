import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Not, Repository } from 'typeorm';
import { ActivitiesService } from '../activities/activities.service';
import {
  EvaluationStatus,
  Submission,
  SubmissionStatus,
} from '../entities/submission.entity';
import { Valuation } from '../entities/valuation.entity';
import { NotificationsService } from '../notifications/notifications.service';
import { ConfirmValuationDto } from './confirm-valuation.dto';
import { UpdatePublishedGradeDto } from './update-published-grade.dto';
import { CloseEvaluationDto } from './close-evaluation.dto';

@Injectable()
export class TeacherValuationsService {
  constructor(
    @InjectRepository(Valuation)
    private readonly valuations: Repository<Valuation>,
    @InjectRepository(Submission)
    private readonly submissions: Repository<Submission>,
    private readonly activitiesService: ActivitiesService,
    private readonly notificationsService: NotificationsService,
  ) {}

  async confirmValuation(
    teacherId: number,
    submissionId: number,
    valuationId: number,
    dto: ConfirmValuationDto,
  ) {
    const submission = await this.loadSubmission(submissionId);
    await this.activitiesService.ownedActivity(teacherId, submission.activity.id);

    const valuation = await this.valuations.findOne({
      where: { id: valuationId, submission: { id: submissionId } },
    });
    if (!valuation) throw new NotFoundException('La valoración no existe');

    valuation.teacherValue = dto.teacherValue;
    valuation.teacherComment = dto.teacherComment?.trim() ?? '';
    valuation.confirmed = true;
    await this.valuations.save(valuation);

    // Cerrar si todos los criterios están confirmados
    return {
      id: valuation.id,
      criterion: valuation.criterion,
      dimension: valuation.dimension,
      aiValue: valuation.aiValue,
      teacherValue: valuation.teacherValue,
      teacherComment: valuation.teacherComment,
      confirmed: valuation.confirmed,
    };
  }

  async updatePublishedGrade(teacherId: number, submissionId: number, input: UpdatePublishedGradeDto) {
    const submission = await this.loadSubmission(submissionId);
    await this.activitiesService.ownedActivity(teacherId, submission.activity.id);
    if (![SubmissionStatus.SUBMITTED, SubmissionStatus.UNDER_REVIEW, SubmissionStatus.EVALUATED].includes(submission.status)) {
      throw new BadRequestException('El estudiante debe entregar su trabajo antes de asignarle una nota');
    }
    const result = await this.submissions.update(
      { id: submissionId, status: submission.status },
      { publishedGradePercentage: input.gradePercentage },
    );
    if (!result.affected) throw new BadRequestException('La entrega cambió de estado; recarga antes de guardar la nota');
    return { submissionId, gradePercentage: input.gradePercentage };
  }

  async closeEvaluationManually(teacherId: number, submissionId: number, input: CloseEvaluationDto = {}) {
    const submission = await this.loadSubmission(submissionId);
    await this.activitiesService.ownedActivity(teacherId, submission.activity.id);
    if (submission.status === SubmissionStatus.EVALUATED) {
      throw new BadRequestException('La evaluación ya fue publicada');
    }
    if (![SubmissionStatus.SUBMITTED, SubmissionStatus.UNDER_REVIEW].includes(submission.status)) {
      throw new BadRequestException('El estudiante debe entregar su trabajo antes de publicar una evaluación');
    }
    const valuations = await this.valuations.find({ where: { submission: { id: submissionId } } });
    const requiredCriteria = submission.activity.rubric?.criteria?.length ?? 0;
    if (requiredCriteria > 0 &&
        (valuations.length < requiredCriteria || valuations.some((valuation) => !valuation.confirmed))) {
      throw new BadRequestException('Debe confirmar todos los criterios antes de publicar la evaluación');
    }
    // Persist the chosen grade and publication status together, without publishing a provisional score first.
    if (input.gradePercentage !== undefined) submission.publishedGradePercentage = input.gradePercentage;
    await this.closeEvaluation(submission);
    return { submissionId, status: SubmissionStatus.EVALUATED };
  }

  async updateFeedback(teacherId: number, submissionId: number, feedback: string) {
    const submission = await this.loadSubmission(submissionId);
    await this.activitiesService.ownedActivity(teacherId, submission.activity.id);
    submission.feedback = feedback.trim();
    await this.submissions.save(submission);
    return { submissionId, feedback: submission.feedback };
  }

  // ─── Helpers ─────────────────────────────────────────────────────────────────

  private async loadSubmission(submissionId: number): Promise<Submission> {
    const submission = await this.submissions.findOne({
      where: { id: submissionId },
      relations: { activity: { rubric: true }, student: true },
    });
    if (!submission) throw new NotFoundException('La entrega no existe');
    return submission;
  }

  private async closeEvaluation(submission: Submission) {
    // Idempotente: solo notificar la primera vez que cambia a EVALUATED
    const alreadyNotified = submission.notificationSentAt !== null;

    submission.status = SubmissionStatus.EVALUATED;
    submission.evaluationStatus = EvaluationStatus.VALIDATED;
    submission.manualReviewRequired = false;
    if (!alreadyNotified) {
      submission.notificationSentAt = new Date();
    }
    await this.submissions.save(submission);

    const remainingManualReviews = await this.submissions.count({
      where: {
        activity: { id: submission.activity.id },
        manualReviewRequired: true,
        status: Not(SubmissionStatus.EVALUATED),
      },
    });
    await this.activitiesService.setManualEvaluationRequired(
      submission.activity,
      remainingManualReviews > 0,
    );

    if (!alreadyNotified) {
      await this.notificationsService.dispatchGradePublished(
        submission.student,
        submission.activity.title,
        submission.activity.id,
      );
    }
  }
}
