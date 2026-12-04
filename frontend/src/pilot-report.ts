export type ReportMetric = { value: number | null; numerator: number; denominator: number };
export type PilotReport = {
  generatedAt: string;
  filters: { period: string | null; classId: number | null };
  options: { periods: string[]; classes: Array<{ id: number; name: string; code: string; period: string; teacher: string }> };
  totals: { activities: number; submissions: number; published: number; pilotSubmissions: number; baselineSubmissions: number };
  metrics: {
    traceability: ReportMetric;
    responsibleUse: ReportMetric & { declarations: number };
    feedback: { value: number | null; denominator: number };
    concordance: ReportMetric & { kappa: number | null; matrix: number[][] };
    improvement: { value: number | null; baseline: number | null; pilot: number | null; denominator: number };
  };
  deltas: { traceability: number | null; responsibleUse: number | null; feedback: number | null; concordance: number | null };
  evolution: Array<{ id: number; title: string; className: string; phase: string; dueDate: string; submissions: number; published: number; averageGrade: number | null; traceability: number | null; concordance: number | null; responseDays: number | null }>;
  evidence: Array<{
    submissionId: number; studentId: number; student: string; activityId: number; activity: string;
    classId: number; className: string; classCode: string; teacher: string; phase: string;
    submittedAt: string | null; publishedAt: string | null; status: string;
    hasFile: boolean; completeLogbook: boolean; completeConversation: boolean; hasDeclaration: boolean; completeEvidence: boolean;
    declaredLevel: number | null; detectedLevel: number | null; usageMatches: boolean | null;
    responseDays: number | null; gradePercentage: number | null; concordance: number | null; comparedCriteria: number;
  }>;
  methodology: string[];
};

export function metricValue(value: number | null, suffix = '') {
  return value === null ? 'Sin datos' : `${new Intl.NumberFormat('es', { maximumFractionDigits: 2 }).format(value)}${suffix}`;
}

export function indicatorRows(report: PilotReport) {
  const m = report.metrics;
  return [
    { id: 'traceability', title: 'Trazabilidad del aprendizaje', expected: 'Mayor trazabilidad del proceso de aprendizaje.', formula: 'Entregas con evidencia completa / entregas registradas del piloto.', value: m.traceability.value, result: metricValue(m.traceability.value, '%'), detail: `${m.traceability.numerator} de ${m.traceability.denominator} entregas`, source: 'PDF, bitácora, conversación de IA y declaración de uso.' },
    { id: 'responsibleUse', title: 'Uso responsable y transparente', expected: 'Mayor transparencia en el uso de IA.', formula: 'Nivel declarado coincide con detectado / declaraciones analizadas.', value: m.responsibleUse.value, result: metricValue(m.responsibleUse.value, '%'), detail: `${m.responsibleUse.numerator} de ${m.responsibleUse.denominator} analizadas · ${m.responsibleUse.declarations} declaraciones completas`, source: 'Declaraciones registradas y clasificación del motor de IA.' },
    { id: 'feedback', title: 'Tiempo de retroalimentación', expected: 'Retroalimentación docente más oportuna.', formula: 'Promedio de días desde la entrega hasta la primera publicación de su evaluación.', value: m.feedback.value, result: metricValue(m.feedback.value, ' días'), detail: `${m.feedback.denominator} evaluaciones con fechas válidas · sin encuesta de utilidad`, source: 'Fecha de entrega y primera publicación registradas.' },
    { id: 'concordance', title: 'Concordancia IA–docente', expected: 'Mayor concordancia entre IA y docente.', formula: 'Criterios con igual nivel / criterios publicados y confirmados comparables.', value: m.concordance.value, result: metricValue(m.concordance.value, '%'), detail: `${m.concordance.numerator} de ${m.concordance.denominator} criterios · Kappa: ${metricValue(m.concordance.kappa)}`, source: 'Valoraciones de la IA y del docente en niveles 1–4.' },
    { id: 'improvement', title: 'Mejora de competencias', expected: 'Fortalecimiento del razonamiento, argumentación, validación y reflexión.', formula: 'Diferencia promedio de niveles en el mismo estudiante, clase y criterio entre línea base y piloto.', value: m.improvement.value, result: m.improvement.value === null ? 'Sin datos' : `${m.improvement.value > 0 ? '+' : ''}${metricValue(m.improvement.value)} niveles`, detail: m.improvement.denominator ? `${m.improvement.denominator} pares · ${metricValue(m.improvement.baseline)} → ${metricValue(m.improvement.pilot)}` : 'Se necesitan criterios comparables en ambas fases.', source: 'Criterios confirmados de evaluaciones publicadas en ambas fases.' },
  ];
}

export function reportTables(report: PilotReport) {
  const bool = (value: boolean | null) => value === null ? 'Sin analizar' : value ? 'Sí' : 'No';
  return [
    { name: 'Indicadores', headers: ['Resultado esperado', 'Indicador', 'Resultado del piloto', 'Muestra', 'Fuente de verificación'], rows: indicatorRows(report).map((r) => [r.expected, r.formula, r.result, r.detail, r.source]) },
    { name: 'Evolución', headers: ['Actividad', 'Clase', 'Fase', 'Fecha límite', 'Entregas', 'Publicadas', 'Nota promedio %', 'Trazabilidad %', 'Concordancia %', 'Retroalimentación días'], rows: report.evolution.map((r) => [r.title, r.className, r.phase === 'baseline' ? 'Línea base' : 'Piloto', r.dueDate, r.submissions, r.published, r.averageGrade, r.traceability, r.concordance, r.responseDays]) },
    { name: 'Concordancia', headers: ['Nivel IA', 'Docente 1', 'Docente 2', 'Docente 3', 'Docente 4'], rows: report.metrics.concordance.matrix.map((row, i) => [`Nivel ${i + 1}`, ...row]) },
    { name: 'Evidencias', headers: ['Entrega ID', 'Estudiante', 'Actividad', 'Clase', 'Docente', 'Fase', 'Estado', 'PDF', 'Bitácora', 'Conversación IA', 'Declaración', 'Evidencia completa', 'Nivel declarado', 'Nivel detectado', 'Coinciden', 'Nota publicada %', 'Días retroalimentación', 'Criterios comparados', 'Concordancia %', 'Fecha entrega', 'Primera publicación'], rows: report.evidence.map((r) => [r.submissionId, r.student, r.activity, r.className, r.teacher, r.phase === 'baseline' ? 'Línea base' : 'Piloto', r.status === 'evaluated' ? 'Publicada' : r.status === 'under_review' ? 'En revisión' : 'Entregada', bool(r.hasFile), bool(r.completeLogbook), bool(r.completeConversation), bool(r.hasDeclaration), bool(r.completeEvidence), r.declaredLevel, r.detectedLevel, bool(r.usageMatches), r.gradePercentage, r.responseDays, r.comparedCriteria, r.concordance, r.submittedAt, r.publishedAt]) },
    { name: 'Metodología', headers: ['Definición'], rows: report.methodology.map((text) => [text]) },
  ];
}
