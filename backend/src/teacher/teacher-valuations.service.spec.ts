import { BadRequestException, NotFoundException } from '@nestjs/common';
import { TeacherValuationsService } from './teacher-valuations.service';
import { SubmissionStatus, EvaluationStatus } from '../entities/submission.entity';
import { explicitPublishedGrade, storedTeacherGrade } from '../submissions/published-grade';

function setup(status = SubmissionStatus.SUBMITTED) {
  const submission = { id: 7, status, evaluationStatus: EvaluationStatus.NOT_REQUESTED, activity: { id: 12, title: 'Tarea', rubric: { criteria: [{ name: 'Criterio' }] } }, student: { id: 2 }, notificationSentAt: null as Date | null, manualReviewRequired: true, publishedGradePercentage: null as number | null };
  const submissions = { findOne: jest.fn().mockResolvedValue(submission), update: jest.fn().mockResolvedValue({ affected: 1 }), save: jest.fn(async (value) => value), count: jest.fn().mockResolvedValue(0) };
  const valuations = { find: jest.fn().mockResolvedValue([{ confirmed: true }]) };
  const activities = { ownedActivity: jest.fn().mockResolvedValue(submission.activity), setManualEvaluationRequired: jest.fn() };
  const notifications = { dispatchGradePublished: jest.fn() };
  return { submission, submissions, valuations, activities, notifications, service: new TeacherValuationsService(valuations as never, submissions as never, activities as never, notifications as never) };
}

describe('Nota docente antes y después de publicar', () => {
  it.each([SubmissionStatus.SUBMITTED, SubmissionStatus.UNDER_REVIEW, SubmissionStatus.EVALUATED])('permite guardar la nota en estado %s sin publicar ni notificar', async (status) => {
    const { service, submission, submissions, notifications } = setup(status);
    await expect(service.updatePublishedGrade(1, 7, { gradePercentage: 90.48 })).resolves.toEqual({ submissionId: 7, gradePercentage: 90.48 });
    expect(submissions.update).toHaveBeenCalledWith({ id: 7, status }, { publishedGradePercentage: 90.48 });
    expect(submission.status).toBe(status);
    expect(notifications.dispatchGradePublished).not.toHaveBeenCalled();
  });
  it('no permite calificar un trabajo que no se ha entregado', async () => {
    const { service, submissions } = setup(SubmissionStatus.NOT_SUBMITTED);
    await expect(service.updatePublishedGrade(1, 7, { gradePercentage: 50 })).rejects.toBeInstanceOf(BadRequestException);
    expect(submissions.update).not.toHaveBeenCalled();
  });
  it('mantiene la protección de propiedad docente', async () => {
    const { service, activities, submissions } = setup();
    activities.ownedActivity.mockRejectedValue(new NotFoundException());
    await expect(service.updatePublishedGrade(99, 7, { gradePercentage: 50 })).rejects.toBeInstanceOf(NotFoundException);
    expect(submissions.update).not.toHaveBeenCalled();
  });
  it('rechaza guardar sobre un estado que cambió mientras se editaba', async () => {
    const { service, submissions } = setup();
    submissions.update.mockResolvedValue({ affected: 0 });
    await expect(service.updatePublishedGrade(1, 7, { gradePercentage: 50 })).rejects.toBeInstanceOf(BadRequestException);
  });
  it.each([0, 100, 73.25])('publica la nota %s y el estado juntos, incluso sin guardar previamente el borrador', async (gradePercentage) => {
    const { service, submissions, notifications, submission } = setup(SubmissionStatus.UNDER_REVIEW);
    await service.closeEvaluationManually(1, 7, { gradePercentage });
    expect(submissions.save).toHaveBeenCalledWith(expect.objectContaining({ status: SubmissionStatus.EVALUATED, publishedGradePercentage: gradePercentage }));
    expect(submission.evaluationStatus).toBe(EvaluationStatus.VALIDATED);
    expect(notifications.dispatchGradePublished).toHaveBeenCalledTimes(1);
  });
  it('no publica una nota ni modifica el borrador si faltan criterios por confirmar', async () => {
    const { service, valuations, submissions, submission, notifications } = setup();
    submission.publishedGradePercentage = 88;
    valuations.find.mockResolvedValue([{ confirmed: false }]);
    await expect(service.closeEvaluationManually(1, 7, { gradePercentage: 70 })).rejects.toBeInstanceOf(BadRequestException);
    expect(submission.publishedGradePercentage).toBe(88);
    expect(submissions.save).not.toHaveBeenCalled();
    expect(notifications.dispatchGradePublished).not.toHaveBeenCalled();
  });
  it('conserva un borrador guardado cuando se publica desde un cliente anterior', async () => {
    const { service, submission } = setup();
    submission.publishedGradePercentage = 88;
    expect(storedTeacherGrade(submission)).toBe(88);
    expect(explicitPublishedGrade(submission)).toBeNull();
    await service.closeEvaluationManually(1, 7);
    expect(explicitPublishedGrade(submission)).toBe(88);
  });
});
