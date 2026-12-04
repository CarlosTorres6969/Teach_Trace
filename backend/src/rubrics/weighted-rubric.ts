import { BadRequestException } from '@nestjs/common';
import { RubricCriterion } from '../entities/rubric.entity';
import { ActivityRubricDto } from './activity-rubric.dto';

export function weightedRubricCriteria(input: ActivityRubricDto): RubricCriterion[] {
  const rows = input?.rows;
  if (!Array.isArray(rows) || !rows.length || rows.length > 20 || rows.some((row) =>
    !row || typeof row.description !== 'string' || !row.description.trim() || row.description.trim().length > 500 ||
    typeof row.points !== 'number' || !Number.isFinite(row.points) || row.points <= 0 || row.points > 100 ||
    Math.abs(row.points * 100 - Math.round(row.points * 100)) > 0.000001,
  )) throw new BadRequestException('Cada fila necesita una descripción y una valoración positiva con hasta dos decimales');
  if (new Set(rows.map((row) => row.description.trim().toLowerCase())).size !== rows.length) {
    throw new BadRequestException('Las descripciones de la rúbrica no pueden repetirse');
  }
  if (rows.reduce((sum, row) => sum + Math.round(row.points * 100), 0) !== 10_000) {
    throw new BadRequestException('La valoración de la rúbrica debe sumar exactamente 100 puntos');
  }
  return rows.map((row, index) => ({
    name: row.description.trim(),
    dimension: `Criterio ${index + 1}`,
    maxPoints: row.points,
    // Preserve the existing evaluation scale while the teacher configures only description/points.
    descriptors: {
      level1: 'No demuestra el aspecto descrito o presenta errores fundamentales (0 % de los puntos).',
      level2: 'Demuestra parcialmente el aspecto descrito, con limitaciones importantes (un tercio de los puntos).',
      level3: 'Demuestra el aspecto descrito de forma adecuada, con mejoras menores pendientes (dos tercios de los puntos).',
      level4: 'Demuestra completamente el aspecto descrito, con evidencia clara y verificable (100 % de los puntos).',
    },
  }));
}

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
