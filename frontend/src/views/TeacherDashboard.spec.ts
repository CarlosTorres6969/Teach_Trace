import { flushPromises, mount } from '@vue/test-utils';
import readXlsxFile from 'read-excel-file';
import { nextTick } from 'vue';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import TeacherDashboard from './TeacherDashboard.vue';

const { routeMock } = vi.hoisted(() => ({
  routeMock: { query: {} as Record<string, string> },
}));

vi.mock('../api', () => ({ api: vi.fn() }));
vi.mock('../auth', () => ({ auth: { user: { id: 1, name: 'Docente de prueba' } } }));
vi.mock('read-excel-file', () => ({ default: vi.fn() }));
vi.mock('vue-router', () => ({ useRoute: () => routeMock }));

const apiMock = vi.mocked(api);
const readXlsxFileMock = vi.mocked(readXlsxFile);

const classes = [
  {
    id: 2,
    code: 'IS-202',
    name: 'Ingeniería del Software',
    section: '1200',
    period: '2026-III',
    studentCount: 12,
    competencies: ['Argumenta sus decisiones', 'Verifica mediante pruebas'],
    students: [],
  },
  {
    id: 1,
    code: 'PW-101',
    name: 'Programación Web',
    section: '1300',
    period: '2026-III',
    studentCount: 20,
    competencies: ['Diseña aplicaciones web'],
    students: [],
  },
];

let currentActivities: Array<Record<string, unknown>>;
let currentArchivedActivities: Array<Record<string, unknown>>;

describe('TeacherDashboard - organización y eliminación de actividades', () => {
  beforeEach(() => {
    routeMock.query = {};
    currentActivities = [
      {
        id: 12,
        title: 'Plan de pruebas',
        academicClass: { id: 2, code: 'IS-202', name: 'Ingeniería del Software' },
        dueDate: '2026-10-20',
        activityType: 'Proyecto',
        evaluationPhase: 'pilot',
        published: false,
        submissionCount: 2,
        learningOutcomes: [],
        rubric: null,
      },
      {
        id: 11,
        title: 'Aplicación con Vue',
        academicClass: { id: 1, code: 'PW-101', name: 'Programación Web' },
        dueDate: '2026-10-10',
        activityType: 'Proyecto',
        evaluationPhase: 'pilot',
        published: false,
        submissionCount: 1,
        learningOutcomes: [],
        rubric: null,
      },
    ];
    currentArchivedActivities = [];
    apiMock.mockReset();
    readXlsxFileMock.mockReset();
    apiMock.mockImplementation(async (path, options = {}) => {
      if (path === '/teacher/classes' && options.method === 'POST') return { id: 3 } as never;
      if (path === '/teacher/classes') return classes as never;
      if (path === '/teacher/activities' && !options.method) return currentActivities as never;
      if (path === '/teacher/activities/archived' && !options.method) return currentArchivedActivities as never;
      if (path === '/teacher/rubrics') return [] as never;
      if (path.endsWith('/teacher-context') && !options.method) return { document: null } as never;
      if (path === '/teacher/activities/11' && options.method === 'DELETE') {
        const archived = currentActivities.find((activity) => activity.id === 11);
        currentActivities = currentActivities.filter((activity) => activity.id !== 11);
        if (archived) currentArchivedActivities.push({ ...archived, archivedAt: '2026-11-25T00:00:00.000Z' });
        return { id: 11, archived: true } as never;
      }
      if (path === '/teacher/activities/11/restore' && options.method === 'PUT') {
        const restored = currentArchivedActivities.find((activity) => activity.id === 11);
        currentArchivedActivities = currentArchivedActivities.filter((activity) => activity.id !== 11);
        if (restored) currentActivities.push(restored);
        return { id: 11, restored: true } as never;
      }
      if (path === '/teacher/activities/11/permanent' && options.method === 'DELETE') {
        currentArchivedActivities = currentArchivedActivities.filter((activity) => activity.id !== 11);
        return { id: 11, deleted: true } as never;
      }
      throw new Error(`Solicitud inesperada: ${path}`);
    });
  });

  async function mountClassDashboard(classIndex = 0) {
    const wrapper = mount(TeacherDashboard, {
      global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } },
    });
    await flushPromises();
    await wrapper.findAll('.teacher-catalog-card')[classIndex].findAll('button')[0].trigger('click');
    return wrapper;
  }

  it('crea una clase solicitando solamente nombre, sección, código y periodo', async () => {
    const wrapper = mount(TeacherDashboard, {
      global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } },
    });
    await flushPromises();
    await wrapper.get('.management-toolbar .button.primary').trigger('click');

    const inputs = wrapper.findAll('[aria-labelledby="create-class-title"] input');
    expect(inputs).toHaveLength(4);
    await inputs[0].setValue('Tópicos Especiales y Avanzados');
    await inputs[1].setValue('1200');
    await inputs[2].setValue('IS-901');
    await inputs[3].setValue('III PAC 2026');
    await wrapper.get('[aria-labelledby="create-class-title"] form').trigger('submit');
    await flushPromises();

    expect(apiMock).toHaveBeenCalledWith('/teacher/classes', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Tópicos Especiales y Avanzados',
        section: '1200',
        code: 'IS-901',
        period: 'III PAC 2026',
        competencies: [],
      }),
    });
  });

  it('presenta el nombre de la clase como dato principal y la sección como secundaria', async () => {
    const wrapper = mount(TeacherDashboard, {
      global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } },
    });
    await flushPromises();

    const cards = wrapper.findAll('.teacher-catalog-card');
    expect(cards[0].get('.class-name').text()).toBe('Ingeniería del Software');
    expect(cards[0].get('.class-section').text()).toBe('Sección 1200');
    expect(cards[0].get('.class-name').element.compareDocumentPosition(
      cards[0].get('.class-section').element,
    ) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('muestra un loader y bloquea el formulario durante la matrícula individual', async () => {
    const wrapper = mount(TeacherDashboard, {
      global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } },
    });
    await flushPromises();
    await wrapper.findAll('.teacher-catalog-card')[0].get('button').trigger('click');
    await wrapper.findAll('.enrollment-mode-tabs button')[1].trigger('click');

    let resolveEnrollment!: (value: unknown) => void;
    const pendingEnrollment = new Promise((resolve) => { resolveEnrollment = resolve; });
    apiMock.mockImplementation(async (path, options = {}) => {
      if (path === '/teacher/classes/2/enrollments' && options.method === 'POST') {
        return pendingEnrollment as never;
      }
      if (path === '/teacher/classes') return classes as never;
      if (path === '/teacher/activities' && !options.method) return currentActivities as never;
      if (path === '/teacher/rubrics') return [] as never;
      throw new Error(`Solicitud inesperada: ${path}`);
    });

    const inputs = wrapper.findAll('.individual-enrollment input');
    await inputs[0].setValue('Ana Pérez');
    await inputs[1].setValue('ana.perez@unah.edu.hn');
    await wrapper.get('.individual-enrollment').trigger('submit');
    await nextTick();

    const submitButton = wrapper.get('.individual-enrollment button');
    expect(submitButton.attributes('disabled')).toBeDefined();
    expect(submitButton.text()).toContain('Matriculando');
    expect(wrapper.get('.individual-enrollment .enrollment-loader').text()).toContain(
      'Creando o matriculando',
    );
    expect(wrapper.find('.individual-enrollment .icon-spin').exists()).toBe(true);

    resolveEnrollment({
      accountCreated: false,
      invitationEmailSent: null,
      enrollmentEmailSent: true,
    });
    await flushPromises();

    expect(wrapper.find('.individual-enrollment .enrollment-loader').exists()).toBe(false);
    expect(wrapper.text()).toContain('Estudiante matriculado');
  });

  it('muestra un loader mientras procesa la matrícula desde Excel', async () => {
    const wrapper = mount(TeacherDashboard, {
      global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } },
    });
    await flushPromises();
    await wrapper.findAll('.teacher-catalog-card')[0].get('button').trigger('click');

    let resolveRows!: (value: unknown[][]) => void;
    const pendingRows = new Promise<unknown[][]>((resolve) => { resolveRows = resolve; });
    readXlsxFileMock.mockReturnValue(pendingRows as never);
    apiMock.mockImplementation(async (path, options = {}) => {
      if (path === '/teacher/classes/2/enrollments/bulk' && options.method === 'POST') {
        return {
          processedCount: 1,
          enrolledCount: 1,
          alreadyEnrolledCount: 0,
          createdAccountCount: 1,
          notificationFailedEmails: [],
        } as never;
      }
      if (path === '/teacher/classes') return classes as never;
      if (path === '/teacher/activities' && !options.method) return currentActivities as never;
      if (path === '/teacher/rubrics') return [] as never;
      throw new Error(`Solicitud inesperada: ${path}`);
    });

    const fileInput = wrapper.get('.excel-file-picker input');
    Object.defineProperty(fileInput.element, 'files', {
      configurable: true,
      value: [new File(['excel'], 'estudiantes.xlsx')],
    });
    await fileInput.trigger('change');
    const importButton = wrapper.get('.excel-enrollment > .button.primary');
    await importButton.trigger('click');
    await nextTick();

    expect(importButton.attributes('disabled')).toBeDefined();
    expect(importButton.text()).toContain('Procesando matrícula');
    expect(wrapper.get('.excel-enrollment .enrollment-loader').text()).toContain(
      'Validando el Excel',
    );
    expect(wrapper.find('.excel-enrollment .icon-spin').exists()).toBe(true);

    resolveRows([
      ['nombre', 'correo'],
      ['Ana Pérez', 'ana.perez@unah.edu.hn'],
    ]);
    await flushPromises();

    expect(wrapper.find('.excel-enrollment .enrollment-loader').exists()).toBe(false);
    expect(wrapper.text()).toContain('Importación de matrícula completada');
  });

  it('confirma y retira un estudiante de la clase actualizando la matrícula', async () => {
    const removableClasses: Array<{
      id: number;
      code: string;
      name: string;
      section: string;
      period: string;
      studentCount: number;
      students: Array<{ id: number; name: string; email: string }>;
    }> = classes.map((academicClass, index) => ({
      ...academicClass,
      studentCount: index === 0 ? 1 : academicClass.studentCount,
      students: index === 0
        ? [{ id: 21, name: 'Ana Pérez', email: 'ana.perez@unah.edu.hn' }]
        : [],
    }));
    let resolveRemoval!: (value: unknown) => void;
    const pendingRemoval = new Promise((resolve) => { resolveRemoval = resolve; });
    apiMock.mockImplementation(async (path, options = {}) => {
      if (path === '/teacher/classes/2/enrollments/21' && options.method === 'DELETE') {
        return pendingRemoval as never;
      }
      if (path === '/teacher/classes') return removableClasses as never;
      if (path === '/teacher/activities' && !options.method) return currentActivities as never;
      if (path === '/teacher/activities/archived') return currentArchivedActivities as never;
      if (path === '/teacher/rubrics') return [] as never;
      throw new Error(`Solicitud inesperada: ${path}`);
    });

    const wrapper = await mountClassDashboard();
    expect(wrapper.get('.roster-student-info').text()).toContain('Ana Pérez');
    await wrapper.get('.roster-remove-button').trigger('click');

    const dialog = wrapper.get('[aria-labelledby="remove-student-title"]');
    expect(dialog.text()).toContain('Ana Pérez');
    expect(dialog.text()).toContain('evidencia académica registrada no se eliminarán');
    await dialog.get('.remove-student-confirm').trigger('click');
    await nextTick();

    expect(dialog.get('.remove-student-confirm').attributes('disabled')).toBeDefined();
    expect(dialog.get('.remove-student-confirm').text()).toContain('Retirando');
    expect(dialog.find('.icon-spin').exists()).toBe(true);

    removableClasses[0].studentCount = 0;
    removableClasses[0].students = [];
    resolveRemoval({ removed: true });
    await flushPromises();

    expect(apiMock).toHaveBeenCalledWith('/teacher/classes/2/enrollments/21', {
      method: 'DELETE',
    });
    expect(wrapper.text()).toContain('Se retiró a Ana Pérez de la clase');
    expect(wrapper.text()).toContain('Esta clase todavía no tiene estudiantes matriculados');
    expect(wrapper.find('.roster-remove-button').exists()).toBe(false);
  });

  it('redirige la URL anterior de actividades al catálogo de clases', async () => {
    routeMock.query = { section: 'activities' };
    const wrapper = mount(TeacherDashboard, {
      global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } },
    });
    await flushPromises();

    expect(wrapper.findAll('.teacher-tabs button')).toHaveLength(2);
    expect(wrapper.findAll('.teacher-tabs button')[0].classes()).toContain('active');
    expect(wrapper.findAll('.teacher-catalog-card')[0].text()).toContain('Crear actividad');
  });

  it('muestra dentro de la clase únicamente sus actividades', async () => {
    const wrapper = await mountClassDashboard();
    const dashboard = wrapper.get('.class-activities-dashboard');

    expect(dashboard.text()).toContain('Plan de pruebas');
    expect(dashboard.text()).toContain('2 entregas');
    expect(dashboard.text()).not.toContain('Aplicación con Vue');
  });

  it('renombra la actividad publicada y conserva la fecha y el número de entregas', async () => {
    currentActivities[1].published = true;
    const wrapper = await mountClassDashboard(1);
    await wrapper.get('.class-activities-dashboard .catalog-actions button').trigger('click');
    await flushPromises();
    const form = wrapper.get('form[aria-labelledby="edit-activity-name-title"]');
    expect(form.get('button').attributes('disabled')).toBeDefined();
    await form.get('input').setValue('  Aplicación web corregida  ');
    apiMock.mockResolvedValueOnce({ id: 11, title: 'Aplicación web corregida' } as never);
    await form.trigger('submit');
    await flushPromises();
    expect(apiMock).toHaveBeenLastCalledWith('/teacher/activities/11/title', { method: 'PUT', body: JSON.stringify({ title: 'Aplicación web corregida' }) });
    expect(wrapper.get('.modal-header').text()).toContain('Aplicación web corregida');
    expect(wrapper.get('.modal-header').text()).toContain('2026-10-10');
    expect(wrapper.text()).toContain('publicada y visible');
    await wrapper.get('[aria-label="Volver a la clase"]').trigger('click');
    expect(wrapper.get('.class-activities-dashboard').text()).toContain('Aplicación web corregida');
    expect(wrapper.get('.class-activities-dashboard').text()).toContain('1 entrega');
  });

  it('adjunta Word como contexto privado sin enviar cambios de actividad', async () => {
    const base = apiMock.getMockImplementation()!;
    apiMock.mockImplementation(async (path, options = {}) => {
      if (path.endsWith('/teacher-context/upload')) return { mode: 'multipart', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' } as never;
      if (path.endsWith('/teacher-context') && options.method === 'PUT') return { document: { fileName: 'definicion.docx', size: 1000, mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' } } as never;
      return base(path, options);
    });
    const wrapper = await mountClassDashboard(1);
    await wrapper.get('.class-activities-dashboard .catalog-actions button').trigger('click');
    await flushPromises();
    const section = wrapper.get('[aria-labelledby="teacher-context-title"]');
    expect(section.text()).toContain('los estudiantes no tienen acceso');
    expect(section.text()).toContain('PDF o Word');
    const input = section.get('input[type="file"]');
    const file = new File(['Word'], 'definicion.docx', { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
    Object.defineProperty(input.element, 'files', { configurable: true, value: [file] });
    await input.trigger('change');
    await section.findAll('button').find((button) => button.text() === 'Guardar contexto')!.trigger('click');
    await flushPromises();
    const saved = apiMock.mock.calls.find(([path, options]) => path.endsWith('/teacher-context') && options?.method === 'PUT');
    expect(saved?.[1]?.body).toBeInstanceOf(FormData);
    expect((saved![1]!.body as FormData).get('file')).toBe(file);
    expect(section.text()).toContain('definicion.docx');
    expect(wrapper.text()).toContain('Contexto privado guardado');
    expect(wrapper.get('.modal-header').text()).toContain('2026-10-10');
  });

  it('conserva el documento anterior si falla el reemplazo', async () => {
    const base = apiMock.getMockImplementation()!;
    apiMock.mockImplementation(async (path, options = {}) => {
      if (path.endsWith('/teacher-context/upload')) return { mode: 'multipart', mimeType: 'application/pdf' } as never;
      if (path.endsWith('/teacher-context')) {
        if (options.method === 'PUT') throw new Error('El documento está dañado');
        return { document: { fileName: 'contexto-anterior.pdf', size: 1000, mimeType: 'application/pdf' } } as never;
      }
      return base(path, options);
    });
    const wrapper = await mountClassDashboard(1);
    await wrapper.get('.class-activities-dashboard .catalog-actions button').trigger('click');
    await flushPromises();
    const section = wrapper.get('[aria-labelledby="teacher-context-title"]');
    const input = section.get('input[type="file"]');
    Object.defineProperty(input.element, 'files', { configurable: true, value: [new File(['%PDF-'], 'nuevo.pdf', { type: 'application/pdf' })] });
    await input.trigger('change');
    await section.findAll('button').find((button) => button.text() === 'Reemplazar contexto')!.trigger('click');
    await flushPromises();
    expect(section.text()).toContain('contexto-anterior.pdf');
    expect(wrapper.get('.modal-body').text()).toContain('El documento está dañado');
    expect(section.findAll('button').find((button) => button.text() === 'Reemplazar contexto')!.attributes('disabled')).toBeUndefined();
  });

  it('modifica la fecha de una actividad publicada y conserva sus entregas y estado', async () => {
    currentActivities[1].published = true;
    const wrapper = await mountClassDashboard(1);
    await wrapper.get('.class-activities-dashboard .catalog-actions button').trigger('click');
    const form = wrapper.get('form[aria-labelledby="edit-activity-title"]');
    expect((form.get('input').element as HTMLInputElement).value).toBe('2026-10-10');
    expect(form.get('button').attributes('disabled')).toBeDefined();

    let resolveUpdate!: (value: { id: number; dueDate: string }) => void;
    const pendingUpdate = new Promise<{ id: number; dueDate: string }>((resolve) => { resolveUpdate = resolve; });
    apiMock.mockImplementationOnce(() => pendingUpdate as never);
    await form.get('input').setValue('2026-11-30');
    await form.trigger('submit');
    await nextTick();
    expect(form.get('button').text()).toContain('Guardando');
    expect(form.get('button').attributes('disabled')).toBeDefined();
    expect(form.get('input').attributes('disabled')).toBeDefined();
    expect(apiMock).toHaveBeenLastCalledWith('/teacher/activities/11/due-date', {
      method: 'PUT', body: JSON.stringify({ dueDate: '2026-11-30' }),
    });

    resolveUpdate({ id: 11, dueDate: '2026-11-30' });
    await flushPromises();
    expect(wrapper.get('.modal-header').text()).toContain('Fecha de entrega: 2026-11-30');
    expect(wrapper.text()).toContain('Fecha de entrega actualizada');
    expect(wrapper.text()).toContain('publicada y visible');
    await wrapper.get('[aria-label="Volver a la clase"]').trigger('click');
    expect(wrapper.get('.class-activities-dashboard').text()).toContain('2026-11-30');
    expect(wrapper.get('.class-activities-dashboard').text()).toContain('1 entrega');
  });

  it('mantiene la fecha original y permite reintentar si falla el guardado', async () => {
    const wrapper = await mountClassDashboard(1);
    await wrapper.get('.class-activities-dashboard .catalog-actions button').trigger('click');
    const form = wrapper.get('form[aria-labelledby="edit-activity-title"]');
    await form.get('input').setValue('2026-11-30');
    apiMock.mockRejectedValueOnce(new Error('No fue posible guardar la fecha'));
    await form.trigger('submit');
    await flushPromises();
    expect(wrapper.get('.modal-header').text()).toContain('2026-10-10');
    expect(wrapper.get('.modal-body').text()).toContain('No fue posible guardar la fecha');
    expect(form.get('button').attributes('disabled')).toBeUndefined();
    expect((form.get('input').element as HTMLInputElement).value).toBe('2026-11-30');
  });

  it('crea la actividad desde su clase con rúbrica e instrucciones, sin fase', async () => {
    const availableRubric = {
      id: 7,
      name: 'Rúbrica de proyecto',
      criteria: [],
      activityId: null,
    };
    apiMock.mockImplementation(async (path, options = {}) => {
      if (path === '/teacher/classes') return classes as never;
      if (path === '/teacher/activities' && options.method === 'POST') return { id: 13 } as never;
      if (path === '/teacher/activities') return currentActivities as never;
      if (path === '/teacher/activities/archived') return currentArchivedActivities as never;
      if (path === '/teacher/rubrics') return [availableRubric] as never;
      throw new Error(`Solicitud inesperada: ${path}`);
    });
    const wrapper = mount(TeacherDashboard, {
      global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } },
    });
    await flushPromises();
    await wrapper.findAll('.teacher-catalog-card')[0].findAll('button')[1].trigger('click');

    const form = wrapper.get('[aria-labelledby="create-activity-title"] form');
    const inputs = form.findAll('input');
    await inputs[0].setValue('Diseño de pruebas');
    await inputs[1].setValue('2026-10-30');
    await inputs[2].setValue('Proyecto');
    await form.get('input[type="checkbox"]').setValue(true);
    await form.get('[aria-label="Descripción del criterio 1"]').setValue('Justifica la solución');
    await form.get('textarea[maxlength="5000"]').setValue('Prioriza la justificación de decisiones.');

    expect(form.text()).not.toContain('Fase de evaluación');
    await form.trigger('submit');
    await flushPromises();

    expect(apiMock).toHaveBeenCalledWith('/teacher/activities', {
      method: 'POST',
      body: JSON.stringify({
        title: 'Diseño de pruebas',
        classId: 2,
        dueDate: '2026-10-30',
        activityType: 'Proyecto',
        agentInstructions: 'Prioriza la justificación de decisiones.',
        learningOutcomes: ['Argumenta sus decisiones'],
        rubric: { rows: [{ description: 'Justifica la solución', points: 100 }] },
      }),
    });
    expect(wrapper.find('.class-activities-dashboard').exists()).toBe(true);
  });

  it('exige una tabla de 100 puntos dentro de la actividad y no crea rúbricas separadas', async () => {
    const wrapper = await mountClassDashboard();
    await wrapper.get('.class-activities-heading button').trigger('click');
    const form = wrapper.get('[aria-labelledby="create-activity-title"] form');
    const submit = form.get('.modal-actions .button.primary');
    expect(submit.attributes('disabled')).toBeDefined();
    await form.get('input[type="checkbox"]').setValue(true);
    await form.get('[aria-label="Descripción del criterio 1"]').setValue('Justifica sus decisiones');
    expect(submit.attributes('disabled')).toBeUndefined();
    await form.get('[aria-label="Valoración del criterio 1"]').setValue(70);
    expect(form.text()).toContain('Faltan 30.00 puntos');
    expect(submit.attributes('disabled')).toBeDefined();
    await form.get('.activity-rubric-editor .class-activities-heading button').trigger('click');
    await form.get('[aria-label="Descripción del criterio 2"]').setValue('Valida mediante pruebas');
    await form.get('[aria-label="Valoración del criterio 2"]').setValue(30);
    expect(submit.attributes('disabled')).toBeUndefined();
    expect(form.text()).toContain('100.00 / 100');
    expect(apiMock.mock.calls.some(([path, options]) => path === '/teacher/rubrics' && options?.method === 'POST')).toBe(false);
    wrapper.unmount();
  });

  it('permite elegir competencias de la clase y limpia la selección al cambiar de clase', async () => {
    const wrapper = await mountClassDashboard();
    await wrapper.get('.class-activities-heading button').trigger('click');
    const form = wrapper.get('[aria-labelledby="create-activity-title"] form');
    expect(form.text()).toContain('Argumenta sus decisiones');
    expect(form.text()).not.toContain('Diseña aplicaciones web');
    await form.get('input[type="checkbox"]').setValue(true);
    await form.get('select').setValue('1');
    expect(form.text()).toContain('Diseña aplicaciones web');
    expect(form.findAll('input[type="checkbox"]')).toHaveLength(1);
    expect((form.get('input[type="checkbox"]').element as HTMLInputElement).checked).toBe(false);
    wrapper.unmount();
  });

  it('archiva una actividad con entregas y permite restaurarla desde Archivo', async () => {
    const wrapper = await mountClassDashboard(1);
    const configureButton = wrapper.get('.class-activities-dashboard')
      .findAll('button')
      .find((button) => button.text() === 'Configurar');
    await configureButton?.trigger('click');

    const deleteButton = wrapper
      .findAll('button')
      .find((button) => button.text() === 'Archivar actividad');
    await deleteButton?.trigger('click');
    expect(wrapper.find('[role="alertdialog"]').text()).toContain('Aplicación con Vue');

    const confirmButton = wrapper
      .findAll('button')
      .find((button) => button.text() === 'Sí, archivar actividad');
    await confirmButton?.trigger('click');
    await flushPromises();

    expect(apiMock).toHaveBeenCalledWith('/teacher/activities/11', { method: 'DELETE' });
    expect(wrapper.text()).toContain('Actividad "Aplicación con Vue" archivada');
    expect(wrapper.get('.class-activities-dashboard').text()).not.toContain('Aplicación con Vue');

    await wrapper.get('.class-dashboard-dialog .modal-close').trigger('click');
    const archiveTab = wrapper.findAll('.teacher-tabs button').find((button) => button.text().includes('Archivo de actividades'));
    await archiveTab?.trigger('click');
    expect(wrapper.get('.archived-activity-card').text()).toContain('1 entrega conservada');
    await wrapper.get('.archived-activity-card .button.secondary').trigger('click');
    await flushPromises();
    expect(apiMock).toHaveBeenCalledWith('/teacher/activities/11/restore', { method: 'PUT' });
    expect(wrapper.text()).toContain('Actividad restaurada a su clase.');
    expect(currentActivities.some((activity) => activity.id === 11)).toBe(true);
  });

  it('requiere confirmación explícita para eliminar definitivamente las evidencias archivadas', async () => {
    currentArchivedActivities = [{
      ...currentActivities[1],
      archivedAt: '2026-11-25T00:00:00.000Z',
    }];
    routeMock.query = { section: 'archive' };
    const wrapper = mount(TeacherDashboard, {
      global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } },
    });
    await flushPromises();

    await wrapper.get('.archived-activity-card .button.danger').trigger('click');
    const dialog = wrapper.get('[aria-labelledby="permanent-delete-title"]');
    expect(dialog.text()).toContain('entregas, notas, bitácoras, conversaciones y archivos');
    await dialog.get('button.button.danger').trigger('click');
    await flushPromises();

    expect(apiMock).toHaveBeenCalledWith('/teacher/activities/11/permanent', { method: 'DELETE' });
    expect(wrapper.text()).toContain('El archivo está vacío');
  });
});
