import { RubricCriterion } from '../entities/rubric.entity';

// Read compatibility only: preserve grades from point-based rubrics saved before the feature was deferred.
type ScoredCriterion = { criterion: string; aiValue: number | null; teacherValue: number | null; confirmed: boolean };

export function rubricPercentage(criteria: RubricCriterion[], valuations: ScoredCriterion[], source: 'ai' | 'teacher'): number | null {
  if (!criteria.length || valuations.length !== criteria.length) return null;
  const weighted = criteria.some((criterion) => criterion.maxPoints !== undefined);
  const values = weighted
    ? criteria.map((criterion) => valuations.find((valuation) => valuation.criterion === criterion.name))
    : valuations;
  const levels = values.map((valuation) => source === 'ai' ? valuation?.aiValue : valuation?.confirmed ? valuation.teacherValue : null);
  if (levels.some((level) => level == null || !Number.isInteger(level) || level < 1 || level > 4)) return null;
  const weights = criteria.map((criterion) => weighted ? criterion.maxPoints ?? 0 : 100 / criteria.length);
  if (weighted && (weights.some((weight) => !Number.isFinite(weight) || weight <= 0) || Math.abs(weights.reduce((sum, weight) => sum + weight, 0) - 100) > 0.000001)) return null;
  return Math.round(levels.reduce<number>((sum, level, index) => sum + ((level! - 1) / 3) * weights[index], 0) * 100) / 100;
}
