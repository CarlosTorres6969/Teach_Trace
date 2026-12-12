// @vitest-environment jsdom

import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import TeacherSubmissionsView from './TeacherSubmissionsView.vue';

const { apiMock, apiBlobMock } = vi.hoisted(() => ({
  apiMock: vi.fn(),
  apiBlobMock: vi.fn(),
}));

vi.mock('../api', () => ({ api: apiMock, apiBlob: apiBlobMock }));
vi.mock('vue-router', () => ({ useRoute: () => ({ params: { id: '12' } }) }));

describe('TeacherSubmissionsView - resumen de prompts', () => {
  beforeEach(() => {
    apiMock.mockReset();
    apiBlobMock.mockReset();
    apiMock.mockImplementation((path: string) => {
      if (path === '/teacher/activities/12/submissions') {
        return Promise.resolve([
          {
            id: 7,
            student: { name: 'Estudiante', email: 'estudiante@unah.edu.hn' },
            status: 'submitted',
            evaluationStatus: 'not_requested',
            manualReviewRequired: false,
            submittedAt: '2026-09-01T12:00:00.000Z',
          },
        ]);
      }
      if (path === '/teacher/submissions/7') {
        return Promise.resolve({
          id: 7,
          student: { name: 'Estudiante', email: 'estudiante@unah.edu.hn' },
          activity: { title: 'Actividad de prueba' },
          status: 'submitted',
          evaluationStatus: 'not_requested',
          manualReviewRequired: false,
          submittedAt: '2026-09-01T12:00:00.000Z',
          productText: 'Producto académico',
          productUrl: '',
          fileName: null,
          feedback: '',
          aiStrengths: 'Argumentación clara.',
          aiImprovements: 'Profundizar la validación.',
          aiComparison: '',
          aiUnderstandingScore: 82,
          aiUnderstandingExplanation: 'Comprende el tema y el propósito con evidencia suficiente.',
          aiLearningOutcomeAssessments: [{
            learningOutcome: 'Argumenta una solución usando evidencia verificable.',
            score: 82,
            explanation: 'Relaciona la conclusión con evidencia concreta.',
            evidence: ['Contrasta dos casos en el producto final.'],
          }],
          aiSuggestedGradePercentage: 66.67,
          teacherGradePercentage: null,
          aiPromptAssessment: {
            scorePercentage: 66.67,
            summary: 'Los prompts son pertinentes y deben mejorar la verificación.',
            dimensions: {
              relevance: 4,
              clarity: 3,
              refinement: 3,
              verification: 2,
              criticalThinking: 3,
            },
            prompts: [
              {
                sequence: 2,
                content: 'Segundo prompt para refinar la conclusión.',
                purpose: 'refinement',
                score: 3,
                explanation: 'Refina el resultado anterior.',
              },
              {
                sequence: 0,
                content: '',
                purpose: 'verification',
                score: 3,
                explanation: 'Solicita una verificación concreta.',
              },
            ],
          },
          aiAnalyzedAt: '2026-09-01T13:00:00.000Z',
          valuations: [],
          aiConversation: {
            messages: [
              {
                id: 4,
                role: 'ai',
                content: 'Segunda respuesta.',
                sequence: 3,
                createdAt: '2026-09-01T12:03:00.000Z',
              },
              {
                id: 3,
                role: 'student',
                content: 'Segundo prompt para refinar la conclusión.',
                sequence: 2,
                createdAt: '2026-09-01T12:02:00.000Z',
              },
              {
                id: 2,
                role: 'ai',
                content: 'Primera respuesta.',
                sequence: 1,
                createdAt: '2026-09-01T12:01:00.000Z',
              },
              {
                id: 1,
                role: 'student',
                content: 'Primer prompt para contrastar evidencia.',
                sequence: 0,
                createdAt: '2026-09-01T12:00:00.000Z',
              },
            ],
          },
          logbook: null,
          aiDeclaration: {
            toolName: 'ChatGPT',
            usageLevel: 2,
            detectedUsageLevel: null,
            usageDiscrepancy: false,
            purpose: 'Contrastar fuentes',
            promptSummary: 'Primer prompt.\n\nSegundo prompt.',
          },
        });
      }
      return Promise.reject(new Error(`Solicitud no esperada: ${path}`));
    });
  });

  function publishedGrade() {
    const base = apiMock.getMockImplementation()!;
    const valuation = {
      id: 21, criterion: 'Argumentación', dimension: 'Análisis',
      aiValue: 2, aiExplanation: 'Sugerencia original de IA.',
      teacherValue: 3, teacherComment: 'Comentario publicado', confirmed: true,
    };
    apiMock.mockImplementation(async (path: string, options?: RequestInit) => {
      if (path === '/teacher/submissions/7/valuations/21' && options?.method === 'PUT') {
        Object.assign(valuation, JSON.parse(String(options.body)));
        return { ...valuation };
      }
      const result = await base(path, options);
      return path === '/teacher/submissions/7'
        ? { ...result, status: 'evaluated', evaluationStatus: 'validated', teacherGradePercentage: 66.67, feedback: 'Retroalimentación publicada', valuations: [{ ...valuation }] }
        : result;
    });
    return valuation;
  }

  async function openPublishedGrade() {
    const wrapper = mount(TeacherSubmissionsView, {
      global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } },
    });
    await flushPromises();
    await wrapper.get('.submission-list button').trigger('click');
    await flushPromises();
    return wrapper;
  }

  function pendingGrade(confirmed = true) {
    const base = apiMock.getMockImplementation()!;
    let manualGrade: number | null = null;
    const valuation = {
      id: 21, criterion: 'Argumentación', dimension: 'Análisis',
      aiValue: null, aiExplanation: '', teacherValue: confirmed ? 3 : null,
      teacherComment: '', confirmed,
    };
    apiMock.mockImplementation(async (path: string, options?: RequestInit) => {
      if (path === '/teacher/submissions/7/published-grade' && options?.method === 'PUT') {
        manualGrade = JSON.parse(String(options.body)).gradePercentage;
        return { submissionId: 7, gradePercentage: manualGrade };
      }
      if (path === '/teacher/submissions/7/valuations/21' && options?.method === 'PUT') {
        Object.assign(valuation, JSON.parse(String(options.body)), { confirmed: true });
        return { ...valuation };
      }
      if (path === '/teacher/submissions/7/close' && options?.method === 'PUT') {
        return { submissionId: 7, status: 'evaluated' };
      }
      const result = await base(path, options);
      return path === '/teacher/submissions/7' ? {
        ...result, status: 'under_review', aiAnalyzedAt: null,
        aiStrengths: null, aiImprovements: null, aiComparison: null,
        aiSuggestedGradePercentage: null, teacherGradePercentage: manualGrade,
        manualGradePercentage: manualGrade, publishedGradePercentage: null,
        valuations: [{ ...valuation }],
      } : result;
    });
  }

  it.each([0, 90.48, 100])('guarda %s antes de publicar, sin depender de la IA y conserva el borrador al reabrir', async (grade) => {
    pendingGrade();
    const wrapper = await openPublishedGrade();
    const form = wrapper.get('.published-grade-form');
    expect(form.text()).toContain('Nota a publicar');
    expect(form.text()).toContain('Guardar borrador de nota');
    expect(wrapper.find('.published-grade-editor').exists()).toBe(false);
    await form.get('input').setValue(String(grade));
    await form.trigger('submit');
    await flushPromises();
    expect(apiMock).toHaveBeenLastCalledWith('/teacher/submissions/7/published-grade', {
      method: 'PUT', body: JSON.stringify({ gradePercentage: grade }),
    });
    expect(wrapper.get('.valuation-save-toast').text()).toContain('borrador');
    expect(wrapper.find('.valuation-close-row').exists()).toBe(true);
    await wrapper.get('.submission-list button').trigger('click');
    await flushPromises();
    expect((wrapper.get('.published-grade-form input').element as HTMLInputElement).value).toBe(String(grade));
    expect(apiMock.mock.calls.some(([path]) => path.endsWith('/close'))).toBe(false);
    wrapper.unmount();
  });

  it('publica la nota escrita directamente y no la sobrescribe al confirmar criterios', async () => {
    pendingGrade(false);
    const wrapper = await openPublishedGrade();
    await wrapper.get('.published-grade-form input').setValue('83.25');
    await wrapper.get('.valuation-editor select').setValue('4');
    await wrapper.get('.valuation-editor button').trigger('click');
    await flushPromises();
    expect((wrapper.get('.published-grade-form input').element as HTMLInputElement).value).toBe('83.25');
    await wrapper.get('.valuation-close-row button').trigger('click');
    await flushPromises();
    expect(apiMock).toHaveBeenCalledWith('/teacher/submissions/7/close', {
      method: 'PUT', body: JSON.stringify({ gradePercentage: 83.25 }),
    });
    expect(apiMock.mock.calls.some(([path]) => path.endsWith('/published-grade'))).toBe(false);
    expect(wrapper.get('.published-grade-form').text()).toContain('Nota publicada');
    expect(wrapper.get('.valuation-panel-header [data-status="evaluated"]').text()).toBe('Publicada');
    wrapper.unmount();
  });

  it('no guarda ni publica notas pendientes vacías, fuera de rango o con más de dos decimales', async () => {
    pendingGrade();
    const wrapper = await openPublishedGrade();
    const form = wrapper.get('.published-grade-form');
    for (const invalid of ['', '-1', '101', '90.481']) {
      await form.get('input').setValue(invalid);
      expect(form.get('button').attributes('disabled')).toBeDefined();
      expect(wrapper.get('.valuation-close-row button').attributes('disabled')).toBeDefined();
      const calls = apiMock.mock.calls.length;
      await form.trigger('submit');
      await flushPromises();
      expect(apiMock.mock.calls).toHaveLength(calls);
    }
    wrapper.unmount();
  });

  it('conserva la nota escrita si falla la publicación y permite reintentar', async () => {
    pendingGrade();
    const wrapper = await openPublishedGrade();
    await wrapper.get('.published-grade-form input').setValue('88');
    apiMock.mockRejectedValueOnce(new Error('No se pudo publicar'));
    await wrapper.get('.valuation-close-row button').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('No se pudo publicar');
    expect((wrapper.get('.published-grade-form input').element as HTMLInputElement).value).toBe('88');
    expect(wrapper.get('.valuation-close-row button').attributes('disabled')).toBeUndefined();
    await wrapper.get('.valuation-close-row button').trigger('click');
    await flushPromises();
    expect(wrapper.find('.valuation-close-row').exists()).toBe(false);
    wrapper.unmount();
  });

  it('corrige la nota publicada y mantiene la evaluación publicada', async () => {
    const valuation = publishedGrade();
    const wrapper = await openPublishedGrade();
    const controls = wrapper.get('.published-grade-editor');
    expect(wrapper.get('.valuation-editor select').attributes('disabled')).toBeDefined();
    expect(wrapper.find('.valuation-editor button').exists()).toBe(false);
    await controls.get('button').trigger('click');
    expect(controls.text()).toContain('guarda cada criterio');
    expect(wrapper.get('.valuation-editor select').attributes('disabled')).toBeUndefined();
    await wrapper.get('.valuation-editor select').setValue('4');
    await wrapper.get('.valuation-editor textarea').setValue('Corrección revisada');
    let resolve!: (value: unknown) => void;
    const pending = new Promise((done) => { resolve = done; });
    apiMock.mockImplementationOnce(() => pending);
    await wrapper.get('.valuation-editor button').trigger('click');
    expect(controls.get('button').attributes('disabled')).toBeDefined();
    expect(wrapper.get('.valuation-editor select').attributes('disabled')).toBeDefined();
    expect(apiMock).toHaveBeenLastCalledWith('/teacher/submissions/7/valuations/21', {
      method: 'PUT', body: JSON.stringify({ teacherValue: 4, teacherComment: 'Corrección revisada' }),
    });
    resolve({ ...valuation, teacherValue: 4, teacherComment: 'Corrección revisada' });
    await flushPromises();
    expect((wrapper.get('.published-grade-form input').element as HTMLInputElement).value).toBe('100');
    expect(wrapper.get('.valuation-save-toast').text()).toContain('Nota publicada actualizada');
    expect(wrapper.get('.valuation-panel-header [data-status="evaluated"]').text()).toBe('Publicada');
    expect(wrapper.find('.valuation-close-row').exists()).toBe(false);
    expect(wrapper.text()).toContain('Sugerencia original de IA.');
    await controls.get('button').trigger('click');
    expect(wrapper.get('.valuation-editor select').attributes('disabled')).toBeDefined();
    expect((wrapper.get('.valuation-editor select').element as HTMLSelectElement).value).toBe('4');
    wrapper.unmount();
  });

  it('descarta únicamente los cambios de nota que no se hayan guardado', async () => {
    publishedGrade();
    const wrapper = await openPublishedGrade();
    await wrapper.get('.published-grade-editor button').trigger('click');
    await wrapper.get('.valuation-editor select').setValue('4');
    await wrapper.get('.valuation-editor textarea').setValue('Borrador sin guardar');
    await wrapper.get('.published-grade-editor button').trigger('click');
    expect((wrapper.get('.valuation-editor select').element as HTMLSelectElement).value).toBe('3');
    expect((wrapper.get('.valuation-editor textarea').element as HTMLTextAreaElement).value).toBe('Comentario publicado');
    expect((wrapper.get('.published-grade-form input').element as HTMLInputElement).value).toBe('66.67');
    expect(apiMock.mock.calls.some(([, options]) => options?.method === 'PUT')).toBe(false);
    wrapper.unmount();
  });

  it('conserva la nota publicada si falla el guardado y permite reintentar', async () => {
    publishedGrade();
    const wrapper = await openPublishedGrade();
    await wrapper.get('.published-grade-editor button').trigger('click');
    await wrapper.get('.valuation-editor select').setValue('4');
    apiMock.mockRejectedValueOnce(new Error('No fue posible guardar la corrección'));
    await wrapper.get('.valuation-editor button').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('No fue posible guardar la corrección');
    expect((wrapper.get('.published-grade-form input').element as HTMLInputElement).value).toBe('66.67');
    expect(wrapper.get('.valuation-editor button').attributes('disabled')).toBeUndefined();
    await wrapper.get('.valuation-editor button').trigger('click');
    await flushPromises();
    expect((wrapper.get('.published-grade-form input').element as HTMLInputElement).value).toBe('100');
    wrapper.unmount();
  });

  it('vuelve a bloquear los campos al abrir otra vez una entrega publicada', async () => {
    publishedGrade();
    const wrapper = await openPublishedGrade();
    await wrapper.get('.published-grade-editor button').trigger('click');
    await wrapper.get('.submission-list button').trigger('click');
    await flushPromises();
    expect(wrapper.get('.published-grade-editor button').text()).toBe('Editar nota publicada');
    expect(wrapper.get('.valuation-editor select').attributes('disabled')).toBeDefined();
    wrapper.unmount();
  });

  it('edita directamente la nota 0 a 100 en la tarjeta confirmada y permite guardarla otra vez', async () => {
    publishedGrade();
    const base = apiMock.getMockImplementation()!;
    apiMock.mockImplementation(async (path: string, options?: RequestInit) => {
      if (path === '/teacher/submissions/7/published-grade') {
        return { submissionId: 7, gradePercentage: JSON.parse(String(options?.body)).gradePercentage };
      }
      return base(path, options);
    });
    const wrapper = await openPublishedGrade();
    const form = wrapper.get('.grade-comparison .published-grade-form');
    expect(form.get('input').attributes()).toMatchObject({ type: 'number', min: '0', max: '100', step: '0.01' });
    for (const grade of [90.48, 0, 100, 82.25]) {
      await form.get('input').setValue(String(grade));
      await form.trigger('submit');
      await flushPromises();
      expect(apiMock).toHaveBeenLastCalledWith('/teacher/submissions/7/published-grade', { method: 'PUT', body: JSON.stringify({ gradePercentage: grade }) });
      expect((form.get('input').element as HTMLInputElement).value).toBe(String(grade));
      expect(wrapper.get('.valuation-panel-header [data-status="evaluated"]').text()).toBe('Publicada');
    }
    await wrapper.get('.published-grade-editor button').trigger('click');
    await wrapper.get('.valuation-editor select').setValue('4');
    await wrapper.get('.valuation-editor button').trigger('click');
    await flushPromises();
    expect((form.get('input').element as HTMLInputElement).value).toBe('82.25');
    wrapper.unmount();
  });

  it('rechaza notas fuera de rango y conserva el borrador si falla el guardado', async () => {
    publishedGrade();
    const wrapper = await openPublishedGrade();
    const form = wrapper.get('.published-grade-form');
    for (const invalid of ['', '-1', '101', '90.481']) {
      await form.get('input').setValue(invalid);
      expect(form.get('button').attributes('disabled')).toBeDefined();
      const calls = apiMock.mock.calls.length;
      await form.trigger('submit');
      await flushPromises();
      expect(apiMock.mock.calls).toHaveLength(calls);
    }
    await form.get('input').setValue('90.48');
    apiMock.mockRejectedValueOnce(new Error('No se pudo guardar la nota'));
    await form.trigger('submit');
    await flushPromises();
    expect(wrapper.text()).toContain('No se pudo guardar la nota');
    expect((form.get('input').element as HTMLInputElement).value).toBe('90.48');
    expect(form.get('button').attributes('disabled')).toBeUndefined();
    wrapper.unmount();
  });

  it('descarga desde Azure sin pasar el PDF grande por la API', async () => {
    const baseImplementation = apiMock.getMockImplementation()!;
    apiMock.mockImplementation(async (path: string) => {
      if (path === '/teacher/submissions/7/file-download') {
        return { url: 'https://storage.example/trabajo.pdf?read-only' };
      }
      const result = await baseImplementation(path);
      return path === '/teacher/submissions/7' ? { ...result, fileName: 'trabajo.pdf' } : result;
    });
    let clickedAnchor: HTMLAnchorElement | undefined;
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clickedAnchor = this;
    });
    try {
      const wrapper = mount(TeacherSubmissionsView, {
        global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } },
      });
      await flushPromises();
      await wrapper.get('.submission-list button').trigger('click');
      await flushPromises();
      await wrapper.findAll('button').find((button) => button.text().includes('Descargar trabajo.pdf'))!.trigger('click');
      await flushPromises();
      expect(apiMock).toHaveBeenCalledWith('/teacher/submissions/7/file-download');
      expect(apiBlobMock).not.toHaveBeenCalled();
      expect(click).toHaveBeenCalledOnce();
      const anchor = clickedAnchor!;
      expect(anchor.href).toBe('https://storage.example/trabajo.pdf?read-only');
      expect(anchor.referrerPolicy).toBe('no-referrer');
      wrapper.unmount();
    } finally {
      click.mockRestore();
    }
  });

  it('muestra al docente el resumen de prompts persistido', async () => {
    const wrapper = mount(TeacherSubmissionsView, {
      global: {
        stubs: { RouterLink: { template: '<a><slot /></a>' } },
      },
    });
    await flushPromises();
    await wrapper.get('.submission-list button').trigger('click');
    await flushPromises();

    const labels = wrapper.findAll('dt').map((item) => item.text());
    const values = wrapper.findAll('dd');
    const summaryIndex = labels.indexOf('Resumen de prompts');
    expect(summaryIndex).toBeGreaterThanOrEqual(0);
    expect(values[summaryIndex].text()).toBe('Primer prompt.\n\nSegundo prompt.');
  });

  it('informa correctamente cuando un lote queda analizado solo de forma parcial', async () => {
    const baseImplementation = apiMock.getMockImplementation();
    apiMock.mockImplementation((path: string) => {
      if (path === '/entregas/actividad/12/evaluar') {
        return Promise.resolve({
          implemented: true,
          processed: 2,
          analyzed: 1,
          failed: 1,
          pendingManualReview: 2,
          reason: 'El proveedor de IA respondió HTTP 503',
        });
      }
      return baseImplementation?.(path);
    });
    const wrapper = mount(TeacherSubmissionsView, {
      global: {
        stubs: { RouterLink: { template: '<a><slot /></a>' } },
      },
    });
    await flushPromises();

    const analyzeButton = wrapper.findAll('button').find((button) =>
      button.text().includes('Analizar con IA'),
    );
    expect(analyzeButton).toBeDefined();
    await analyzeButton!.trigger('click');
    await flushPromises();

    expect(wrapper.text()).toContain('Análisis parcial: 1 entrega(s) analizadas y 1 pendientes');
    expect(wrapper.text()).toContain('HTTP 503');
  });

  it('ofrece regreso directo a actividades y aprovecha el ancho de la pantalla', async () => {
    const wrapper = mount(TeacherSubmissionsView, {
      global: {
        stubs: { RouterLink: { template: '<a><slot /></a>' } },
      },
    });
    await flushPromises();

    expect(wrapper.get('.teacher-submissions-nav').text()).toContain('Regresar a actividades');
    expect(wrapper.classes()).toContain('teacher-submissions-page');
    expect(wrapper.findAll('.teacher-submissions-nav .ui-icon')).toHaveLength(2);
  });

  it('muestra comprensión, nota sugerida y valoración cronológica de prompts', async () => {
    const wrapper = mount(TeacherSubmissionsView, {
      global: {
        stubs: { RouterLink: { template: '<a><slot /></a>' } },
      },
    });
    await flushPromises();
    await wrapper.get('.submission-list button').trigger('click');
    await flushPromises();

    const text = wrapper.text();
    expect(text).toContain('Comprensión del tema y propósito');
    expect(text).toContain('82/100');
    expect(text).toContain('Argumenta una solución usando evidencia verificable.');
    expect(text).toContain('Contrasta dos casos en el producto final.');
    expect(text).toContain('no constituye una calificación');
    expect(text).toContain('Calificación final del docente');
    expect(text).toContain('Sugerencia IA66.67%');
    expect((wrapper.get('.published-grade-form input').element as HTMLInputElement).value).toBe('');
    expect(text).toContain('no publica ni reemplaza la calificación');
    expect(text).toContain('Valoración de prompts');
    expect(text).toContain('66.67%');
    expect(text).toContain('Pertinencia4/4');
    expect(text).toContain('Verificación2/4');

    const transcript = wrapper.findAll('.conversation-transcript li').map((item) => item.text());
    expect(transcript).toEqual([
      'Mensaje 1 · EstudiantePrimer prompt para contrastar evidencia.',
      'Mensaje 2 · IAPrimera respuesta.',
      'Mensaje 3 · EstudianteSegundo prompt para refinar la conclusión.',
      'Mensaje 4 · IASegunda respuesta.',
    ]);
    const orderedPrompts = wrapper.findAll('.ordered-prompt-list li');
    expect(orderedPrompts).toHaveLength(2);
    expect(orderedPrompts[0].text()).toContain('Prompt 1 · Verificación');
    expect(orderedPrompts[0].text()).toContain('Primer prompt para contrastar evidencia.');
    expect(orderedPrompts[1].text()).toContain('Prompt 2 · Refinamiento');
  });

  it('pondera los criterios 70/30 sin cambiar el diseño ni volver a cargar la entrega', async () => {
    const base = apiMock.getMockImplementation()!;
    let detailRequests = 0;
    const valuations = [
      { id: 21, criterion: 'Argumentación', dimension: 'Criterio 1', aiValue: 4, aiExplanation: 'Argumentación verificable.', teacherValue: null, teacherComment: '', confirmed: false, maxPoints: 70 },
      { id: 22, criterion: 'Pruebas', dimension: 'Criterio 2', aiValue: 1, aiExplanation: 'No aporta pruebas.', teacherValue: null, teacherComment: '', confirmed: false, maxPoints: 30 },
    ];
    apiMock.mockImplementation(async (path: string, options?: RequestInit) => {
      if (options?.method === 'PUT') {
        const id = Number(path.split('/').at(-1));
        return { ...valuations.find((valuation) => valuation.id === id), ...JSON.parse(String(options.body)), confirmed: true };
      }
      const result = await base(path, options);
      if (path !== '/teacher/submissions/7') return result;
      detailRequests++;
      return { ...result, teacherGradePercentage: null, valuations };
    });
    const wrapper = mount(TeacherSubmissionsView, { global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } } });
    await flushPromises();
    await wrapper.get('.submission-list button').trigger('click');
    await flushPromises();
    expect(wrapper.find('.split-view').exists()).toBe(true);
    expect(wrapper.find('.teacher-evaluation-center').exists()).toBe(false);
    const cards = wrapper.findAll('.valuation-editor');
    await cards[0].get('select').setValue('4');
    await cards[0].get('button').trigger('click');
    await flushPromises();
    await cards[1].get('select').setValue('1');
    await cards[1].get('button').trigger('click');
    await flushPromises();
    expect((wrapper.get('.published-grade-form input').element as HTMLInputElement).value).toBe('70');
    expect(detailRequests).toBe(1);
    wrapper.unmount();
  });

  it('actualiza la decisión porcentual después de confirmar el criterio docente', async () => {
    const baseImplementation = apiMock.getMockImplementation();
    let detailRequests = 0;
    apiMock.mockImplementation((path: string, options?: { method?: string }) => {
      if (path === '/teacher/submissions/7/valuations/21' && options?.method === 'PUT') {
        return Promise.resolve({
          id: 21,
          criterion: 'Argumentación',
          dimension: 'Análisis',
          aiValue: 3,
          aiExplanation: 'Evidencia suficiente.',
          teacherValue: 4,
          teacherComment: '',
          confirmed: true,
        });
      }
      if (path === '/teacher/submissions/7') {
        detailRequests += 1;
        return Promise.resolve(baseImplementation?.(path)).then((detail) => ({
          ...(detail as Record<string, unknown>),
          teacherGradePercentage: null,
          valuations: [{
            id: 21,
            criterion: 'Argumentación',
            dimension: 'Análisis',
            aiValue: 3,
            aiExplanation: 'Evidencia suficiente.',
            teacherValue: null,
            teacherComment: '',
            confirmed: false,
          }],
        }));
      }
      return baseImplementation?.(path);
    });
    const wrapper = mount(TeacherSubmissionsView, {
      global: {
        stubs: { RouterLink: { template: '<a><slot /></a>' } },
      },
    });
    await flushPromises();
    await wrapper.get('.submission-list button').trigger('click');
    await flushPromises();

    expect((wrapper.get('.published-grade-form input').element as HTMLInputElement).value).toBe('');
    expect(wrapper.find('.valuation-grid').exists()).toBe(true);
    expect(wrapper.get('.valuation-editor button .ui-icon').element.tagName.toLowerCase()).toBe('svg');
    const confirmButton = wrapper.get('.valuation-editor button');
    await wrapper.get('.valuation-editor select').setValue('4');
    await confirmButton.trigger('click');
    await flushPromises();

    expect((wrapper.get('.published-grade-form input').element as HTMLInputElement).value).toBe('100');
    expect(detailRequests).toBe(1);
    expect(wrapper.get('.valuation-editor button').element).toBe(confirmButton.element);
    expect(wrapper.text()).toContain('Evidencia suficiente.');
    expect(wrapper.get('.valuation-save-toast').text()).toContain('Criterio "Argumentación" guardado');
    expect(apiMock).toHaveBeenCalledWith(
      '/teacher/submissions/7/valuations/21',
      expect.objectContaining({ method: 'PUT' }),
    );
  });
});
