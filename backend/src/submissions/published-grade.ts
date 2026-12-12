import { Submission, SubmissionStatus } from '../entities/submission.entity';

export function storedTeacherGrade(submission: Pick<Submission, 'publishedGradePercentage'>): number | null {
  const grade = submission.publishedGradePercentage;
  return typeof grade === 'number' &&
    Number.isFinite(grade) && grade >= 0 && grade <= 100 ? grade : null;
}

export function explicitPublishedGrade(submission: Pick<Submission, 'status' | 'publishedGradePercentage'>): number | null {
  return submission.status === SubmissionStatus.EVALUATED ? storedTeacherGrade(submission) : null;
}

export function publishedGradeAsLevel(submission: Pick<Submission, 'status' | 'publishedGradePercentage'>): number | null {
  const grade = explicitPublishedGrade(submission);
  return grade === null ? null : 1 + grade * 3 / 100;
}
