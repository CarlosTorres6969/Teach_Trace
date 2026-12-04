import { RubricCriterion } from '../entities/rubric.entity';
import { rubricPercentage } from '../rubrics/weighted-rubric';

export type ReportClass = { id: number; name: string; code: string; period: string; teacher: string };
export type ReportActivity = { id: number; title: string; classId: number; phase: string; dueDate: string; criteria: RubricCriterion[] };
export type ReportSubmission = {
  id: number; activityId: number; studentId: number; studentName: string;
  status: string; submittedAt: string | Date | null; publishedAt: string | Date | null;
  explicitGrade: number | null; hasFile: boolean; completeLogbook: boolean;
  completeConversation: boolean; hasDeclaration: boolean; declaredLevel: number | null; detectedLevel: number | null;
};
export type ReportValuation = {
  submissionId: number; criterion: string; dimension: string;
  aiValue: number | null; teacherValue: number | null; confirmed: boolean;
};
export type ReportInput = { classes: ReportClass[]; activities: ReportActivity[]; submissions: ReportSubmission[]; valuations: ReportValuation[] };

const round = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
const average = (values: number[]) => values.length ? round(values.reduce((a, b) => a + b, 0) / values.length) : null;
const rate = (count: number, total: number) => total ? round(count / total * 100) : null;
const level = (value: number | null): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 4;
const normalize = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const key = (row: ReportValuation) => `${normalize(row.dimension)}|${normalize(row.criterion)}`;

export function agreement(pairs: Array<{ aiValue: number; teacherValue: number }>) {
  const matrix = Array.from({ length: 4 }, () => Array<number>(4).fill(0));
  for (const pair of pairs) matrix[pair.aiValue - 1][pair.teacherValue - 1]++;
  const total = pairs.length;
  const matches = pairs.filter((pair) => pair.aiValue === pair.teacherValue).length;
  let kappa: number | null = null;
  if (total) {
    const expected = matrix.reduce((sum, row, index) =>
      sum + row.reduce((a, b) => a + b, 0) * matrix.reduce((a, r) => a + r[index], 0), 0) / total ** 2;
    if (expected < 1 - 1e-12) kappa = round((matches / total - expected) / (1 - expected));
  }
  return { value: rate(matches, total), numerator: matches, denominator: total, kappa, matrix };
}

function grade(submission: ReportSubmission, activity: ReportActivity, rows: ReportValuation[]): number | null {
  if (submission.status !== 'evaluated') return null;
  if (typeof submission.explicitGrade === 'number' && submission.explicitGrade >= 0 && submission.explicitGrade <= 100) return submission.explicitGrade;
  return rubricPercentage(activity.criteria, rows, 'teacher');
}

export function calculatePilotReport(input: ReportInput) {
  const activityMap = new Map(input.activities.map((activity) => [activity.id, activity]));
  const classMap = new Map(input.classes.map((item) => [item.id, item]));
  const valuations = new Map<number, ReportValuation[]>();
  for (const row of input.valuations) {
    if (!valuations.has(row.submissionId)) valuations.set(row.submissionId, []);
    valuations.get(row.submissionId)!.push(row);
  }
  const submissions = input.submissions.filter((item) => activityMap.has(item.activityId) && item.status !== 'not_submitted');
  const evidence = submissions.map((submission) => {
    const activity = activityMap.get(submission.activityId)!;
    const academicClass = classMap.get(activity.classId)!;
    const published = submission.status === 'evaluated';
    const rows = valuations.get(submission.id) ?? [];
    const pairs = published ? rows.filter((row) => row.confirmed && level(row.aiValue) && level(row.teacherValue)) as Array<ReportValuation & { aiValue: number; teacherValue: number }> : [];
    const declared = [1, 2, 3].includes(submission.declaredLevel ?? -1);
    const analyzed = declared && [1, 2, 3].includes(submission.detectedLevel ?? -1);
    const start = submission.submittedAt ? new Date(submission.submittedAt).getTime() : NaN;
    const end = submission.publishedAt ? new Date(submission.publishedAt).getTime() : NaN;
    const responseDays = published && Number.isFinite(start) && Number.isFinite(end) && end >= start
      ? round((end - start) / 86_400_000) : null;
    return {
      submissionId: submission.id, studentId: submission.studentId, student: submission.studentName,
      activityId: activity.id, activity: activity.title, classId: activity.classId,
      className: academicClass.name, classCode: academicClass.code, teacher: academicClass.teacher,
      phase: activity.phase, submittedAt: submission.submittedAt, publishedAt: submission.publishedAt,
      status: submission.status, hasFile: submission.hasFile, completeLogbook: submission.completeLogbook,
      completeConversation: submission.completeConversation, hasDeclaration: submission.hasDeclaration,
      completeEvidence: submission.hasFile && submission.completeLogbook && submission.completeConversation && submission.hasDeclaration,
      declaredLevel: submission.declaredLevel, detectedLevel: submission.detectedLevel,
      usageMatches: analyzed ? submission.declaredLevel === submission.detectedLevel : null,
      responseDays, gradePercentage: grade(submission, activity, rows), pairs,
    };
  });

  function summarize(rows: typeof evidence) {
    const complete = rows.filter((row) => row.completeEvidence).length;
    const analyzed = rows.filter((row) => row.usageMatches !== null);
    const durations = rows.flatMap((row) => row.responseDays === null ? [] : [row.responseDays]);
    const pairs = rows.flatMap((row) => row.pairs);
    return {
      traceability: { value: rate(complete, rows.length), numerator: complete, denominator: rows.length },
      responsibleUse: { value: rate(analyzed.filter((row) => row.usageMatches).length, analyzed.length), numerator: analyzed.filter((row) => row.usageMatches).length, denominator: analyzed.length, declarations: rows.filter((row) => row.hasDeclaration).length },
      feedback: { value: average(durations), denominator: durations.length },
      concordance: agreement(pairs),
    };
  }
  const pilot = evidence.filter((row) => row.phase === 'pilot');
  const baseline = evidence.filter((row) => row.phase === 'baseline');
  const metrics = summarize(pilot);
  const baselineMetrics = summarize(baseline);
  const deltas = {
    traceability: metrics.traceability.value === null || baselineMetrics.traceability.value === null ? null : round(metrics.traceability.value - baselineMetrics.traceability.value),
    responsibleUse: metrics.responsibleUse.value === null || baselineMetrics.responsibleUse.value === null ? null : round(metrics.responsibleUse.value - baselineMetrics.responsibleUse.value),
    feedback: metrics.feedback.value === null || baselineMetrics.feedback.value === null ? null : round(metrics.feedback.value - baselineMetrics.feedback.value),
    concordance: metrics.concordance.value === null || baselineMetrics.concordance.value === null ? null : round(metrics.concordance.value - baselineMetrics.concordance.value),
  };
  // Compare the same student, class and rubric criterion across explicit phases.
  const learning = new Map<string, { baseline: number[]; pilot: number[] }>();
  for (const submission of submissions.filter((row) => row.status === 'evaluated')) {
    const activity = activityMap.get(submission.activityId)!;
    if (activity.phase !== 'baseline' && activity.phase !== 'pilot') continue;
    for (const row of valuations.get(submission.id) ?? []) {
      if (!row.confirmed || !level(row.teacherValue) || !/razon|argument|valid|reflex|metacogn/.test(normalize(`${row.dimension} ${row.criterion}`))) continue;
      const pairKey = `${activity.classId}:${submission.studentId}:${key(row)}`;
      if (!learning.has(pairKey)) learning.set(pairKey, { baseline: [], pilot: [] });
      learning.get(pairKey)![activity.phase].push(row.teacherValue);
    }
  }
  const paired = [...learning.values()].filter((row) => row.baseline.length && row.pilot.length);
  const baselineLearning = average(paired.map((row) => average(row.baseline)!));
  const pilotLearning = average(paired.map((row) => average(row.pilot)!));
  const improvement = {
    value: paired.length ? average(paired.map((row) => average(row.pilot)! - average(row.baseline)!)) : null,
    baseline: baselineLearning, pilot: pilotLearning, denominator: paired.length,
  };
  const evolution = input.activities.map((activity) => {
    const rows = evidence.filter((row) => row.activityId === activity.id);
    const summary = summarize(rows);
    return { id: activity.id, title: activity.title, className: classMap.get(activity.classId)!.name,
      phase: activity.phase, dueDate: activity.dueDate, submissions: rows.length,
      published: rows.filter((row) => row.status === 'evaluated').length,
      averageGrade: average(rows.flatMap((row) => row.gradePercentage === null ? [] : [row.gradePercentage])),
      traceability: summary.traceability.value, concordance: summary.concordance.value, responseDays: summary.feedback.value };
  }).sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.id - b.id);
  return {
    generatedAt: new Date().toISOString(),
    totals: { activities: input.activities.length, submissions: evidence.length, pilotSubmissions: pilot.length, baselineSubmissions: baseline.length, published: evidence.filter((row) => row.status === 'evaluated').length },
    metrics: { ...metrics, improvement }, baselineMetrics, deltas, evolution,
    evidence: evidence.map(({ pairs, ...row }) => ({ ...row, concordance: agreement(pairs).value, comparedCriteria: pairs.length })),
    methodology: [
      'Los indicadores principales usan actividades publicadas de fase piloto; las diferencias comparan con actividades de fase línea base del mismo filtro. Sin línea base no se muestra variación.',
      'Trazabilidad: entregas registradas con PDF, los cuatro campos de bitácora completos, prompt y respuesta de IA, y declaración completa / entregas registradas. No incluye estudiantes sin entrega.',
      'Uso responsable: coincidencia entre nivel declarado y detectado / declaraciones con ambos niveles válidos. Mide coincidencia de clasificación, no demuestra uso ético. Se informa la cobertura analizada.',
      'Retroalimentación: días desde submittedAt hasta la primera publicación notificationSentAt, solo con evaluación publicada y fechas válidas. No hay encuesta de utilidad percibida registrada.',
      'Concordancia: coincidencias exactas de nivel 1–4 en criterios confirmados de evaluaciones publicadas / criterios con ambos niveles válidos. Kappa de Cohen no ponderado; indefinido si el acuerdo esperado es 1.',
      'Mejora: cambio promedio de nivel 1–4 entre fases explícitas, emparejando estudiante, clase y criterio de razonamiento, argumentación, validación, reflexión o metacognición. Sin pares comparables no se calcula.',
      'La nota publicada directa de 0–100 prevalece en el promedio de notas. La concordancia siempre compara niveles de rúbrica; no compara la nota final corregida con la sugerencia de IA.',
    ],
  };
}
