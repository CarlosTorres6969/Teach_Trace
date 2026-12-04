import { agreement, calculatePilotReport, ReportActivity, ReportInput, ReportSubmission } from './pilot-report-calculator';

const criteria = [{ name: 'Argumentación', dimension: 'Razonamiento', descriptors: { level1: '1', level2: '2', level3: '3', level4: '4' } }];
function activity(id: number, phase = 'pilot'): ReportActivity {
  return { id, title: `Actividad ${id}`, classId: 1, phase, dueDate: `2026-11-${id === 1 ? '01' : '15'}`, criteria };
}
function submission(id: number, overrides: Partial<ReportSubmission> = {}): ReportSubmission {
  return { id, activityId: 2, studentId: id, studentName: `Estudiante ${id}`, status: 'evaluated',
    submittedAt: '2026-11-16T00:00:00Z', publishedAt: '2026-11-18T00:00:00Z', explicitGrade: null,
    hasFile: true, completeLogbook: true, completeConversation: true, hasDeclaration: true, declaredLevel: 2, detectedLevel: 2, ...overrides };
}
function input(): ReportInput {
  return { classes: [{ id: 1, name: 'Clase', code: 'IS', period: '2026', teacher: 'Docente' }], activities: [activity(1, 'baseline'), activity(2)], submissions: [], valuations: [] };
}

describe('Cálculo de indicadores del piloto', () => {
  it('no inventa porcentajes ni mejoras cuando no hay observaciones', () => {
    const report = calculatePilotReport(input());
    for (const metric of Object.values(report.metrics)) expect(metric.value).toBeNull();
    expect(report.metrics.concordance.kappa).toBeNull();
    expect(Object.values(report.deltas)).toEqual([null, null, null, null]);
    expect(report.evolution[0].averageGrade).toBeNull();
  });

  it('distingue entregas completas, cobertura analizada y fechas de primera publicación', () => {
    const data = input();
    data.submissions = [submission(1), submission(2, { completeLogbook: false, detectedLevel: 3 }), submission(3, { detectedLevel: null, publishedAt: null }), submission(4, { status: 'submitted', detectedLevel: null, publishedAt: '2026-11-19T00:00:00Z' })];
    const report = calculatePilotReport(data);
    expect(report.metrics.traceability).toEqual({ value: 75, numerator: 3, denominator: 4 });
    expect(report.metrics.responsibleUse).toEqual({ value: 50, numerator: 1, denominator: 2, declarations: 4 });
    expect(report.metrics.feedback).toEqual({ value: 2, denominator: 2 });
    expect(report.metrics.improvement.value).toBeNull();
  });

  it('compara fases y solo empareja estudiante, clase y criterio de aprendizaje', () => {
    const data = input();
    data.submissions = [submission(1, { activityId: 1, studentId: 1, completeLogbook: false }), submission(2, { studentId: 1 }), submission(3, { studentId: 2 })];
    data.valuations = [
      { submissionId: 1, ...criteria[0], criterion: criteria[0].name, aiValue: 2, teacherValue: 2, confirmed: true },
      { submissionId: 2, ...criteria[0], criterion: criteria[0].name, aiValue: 4, teacherValue: 4, confirmed: true },
      { submissionId: 3, ...criteria[0], criterion: criteria[0].name, aiValue: 3, teacherValue: 3, confirmed: true },
    ];
    const report = calculatePilotReport(data);
    expect(report.metrics.improvement).toEqual({ value: 2, baseline: 2, pilot: 4, denominator: 1 });
    expect(report.metrics.traceability.value).toBe(100);
    expect(report.deltas.traceability).toBe(100);
    expect(report.totals.pilotSubmissions).toBe(2);
  });

  it('usa notas directas incluso cero, respeta rúbricas ponderadas y no altera la concordancia', () => {
    const data = input();
    data.activities[1].criteria = [{ ...criteria[0], maxPoints: 80 }, { ...criteria[0], name: 'Validación', maxPoints: 20 }];
    data.submissions = [submission(1, { explicitGrade: 0 }), submission(2)];
    data.valuations = [1, 2].flatMap((id) => [
      { submissionId: id, criterion: 'Argumentación', dimension: 'Razonamiento', aiValue: 4, teacherValue: 4, confirmed: true },
      { submissionId: id, criterion: 'Validación', dimension: 'Razonamiento', aiValue: 1, teacherValue: 1, confirmed: true },
    ]);
    const report = calculatePilotReport(data);
    expect(report.evidence.map((row) => row.gradePercentage)).toEqual([0, 80]);
    expect(report.evolution.find((row) => row.id === 2)?.averageGrade).toBe(40);
    expect(report.metrics.concordance.value).toBe(100);
    expect(report.metrics.concordance.kappa).toBe(1);
  });

  it('excluye criterios sin confirmación, datos de otros filtros y fechas negativas', () => {
    const data = input();
    data.submissions = [submission(1, { publishedAt: '2026-11-15T00:00:00Z' }), submission(2, { status: 'not_submitted' }), submission(3, { activityId: 999 })];
    data.valuations = [{ submissionId: 1, criterion: 'Argumentación', dimension: 'Razonamiento', aiValue: 4, teacherValue: 3, confirmed: false }];
    const report = calculatePilotReport(data);
    expect(report.totals.submissions).toBe(1);
    expect(report.metrics.feedback.value).toBeNull();
    expect(report.metrics.concordance.denominator).toBe(0);
    expect(report.evidence[0].gradePercentage).toBeNull();
  });
});

describe('Kappa de Cohen sin ponderación', () => {
  it('calcula acuerdo observado y esperado con las distribuciones marginales', () => {
    const result = agreement([{ aiValue: 1, teacherValue: 1 }, { aiValue: 1, teacherValue: 2 }, { aiValue: 2, teacherValue: 2 }, { aiValue: 2, teacherValue: 2 }]);
    expect(result.value).toBe(75);
    expect(result.kappa).toBe(0.5);
    expect(result.matrix[0]).toEqual([1, 1, 0, 0]);
  });
  it('no presenta como cero un kappa matemáticamente indefinido', () => {
    expect(agreement([{ aiValue: 3, teacherValue: 3 }])).toMatchObject({ value: 100, kappa: null });
    expect(agreement([])).toMatchObject({ value: null, kappa: null });
  });
});
