import type { PilotReport } from './pilot-report';

export function reportFixture(): PilotReport {
  return {
    generatedAt: '2026-12-04T18:00:00Z', filters: { period: null, classId: null },
    options: { periods: ['2026-III'], classes: [{ id: 8, name: 'Bases de datos', code: 'IS-422', period: '2026-III', teacher: 'Docente de prueba' }] },
    totals: { activities: 2, submissions: 2, pilotSubmissions: 1, baselineSubmissions: 1, published: 2 },
    metrics: {
      traceability: { value: 100, numerator: 1, denominator: 1 },
      responsibleUse: { value: 100, numerator: 1, denominator: 1, declarations: 1 },
      feedback: { value: 2, denominator: 1 },
      concordance: { value: 100, numerator: 1, denominator: 1, kappa: null, matrix: [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 1]] },
      improvement: { value: 1, baseline: 3, pilot: 4, denominator: 1 },
    },
    deltas: { traceability: 25, responsibleUse: null, feedback: -1, concordance: 10 },
    evolution: [{ id: 23, title: 'Sprint II', className: 'Bases de datos', phase: 'pilot', dueDate: '2026-12-01', submissions: 1, published: 1, averageGrade: 90.48, traceability: 100, concordance: 100, responseDays: 2 }],
    evidence: [{ submissionId: 55, studentId: 25, student: 'Estudiante de prueba', activityId: 23, activity: 'Sprint II', classId: 8, className: 'Bases de datos', classCode: 'IS-422', teacher: 'Docente de prueba', phase: 'pilot', submittedAt: '2026-12-01T00:00:00Z', publishedAt: '2026-12-03T00:00:00Z', status: 'evaluated', hasFile: true, completeLogbook: true, completeConversation: true, hasDeclaration: true, completeEvidence: true, declaredLevel: 2, detectedLevel: 2, usageMatches: true, responseDays: 2, gradePercentage: 90.48, concordance: 100, comparedCriteria: 1 }],
    methodology: ['Datos exclusivamente de las actividades publicadas del filtro.', 'Sin observaciones comparables no se calcula la mejora.'],
  };
}
