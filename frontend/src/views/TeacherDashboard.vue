<script setup lang="ts">
import { LightbulbIcon, LoaderCircleIcon, PlusIcon, Trash2Icon } from '@lucide/vue';
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import readXlsxFile from 'read-excel-file';
import { useRoute } from 'vue-router';
import { api, apiBlob } from '../api';
import { prepareTeacherContextFile } from '../teacher-context-upload';
import { auth } from '../auth';
import PageLoader from '../components/PageLoader.vue';
import {
  extractEnrollmentStudents,
  MAX_ENROLLMENT_FILE_SIZE,
} from '../excel-enrollments';
import type { AcademicClass, Activity, Criterion, Rubric } from '../types';

const classes = ref<AcademicClass[]>([]);
const activities = ref<Activity[]>([]);
const rubrics = ref<Rubric[]>([]);
const loading = ref(true);
const error = ref('');
const message = ref('');
type TeacherSection = 'classes' | 'rubrics';
const route = useRoute();

function sectionFromQuery(value: unknown): TeacherSection {
  return value === 'rubrics' ? value : 'classes';
}

const section = ref<TeacherSection>(sectionFromQuery(route.query.section));
const classForm = reactive({ name: '', section: '', code: '', period: '' });
const classCompetenciesText = ref('');
const competenciesDraft = ref('');
const savingCompetencies = ref(false);
const creatingActivity = ref(false);
const selectedCompetencies = ref<string[]>([]);
const activityClass = computed(() => classes.value.find((item) => item.id === activityForm.classId));
const activityCompetencies = computed(() => activityClass.value?.competencies ?? []);
const enrollmentEmails = reactive<Record<number, string>>({});
const enrollmentNames = reactive<Record<number, string>>({});
const activityForm = reactive({
  title: '',
  classId: 0,
  dueDate: '',
  activityType: '',
  rubricId: 0,
  agentInstructions: '',
});
const outcomes = reactive<Record<number, string>>({});
const selectedRubrics = reactive<Record<number, number | undefined>>({});
const rubricName = ref('');
const criteria = ref<Criterion[]>(emptyRubric());
const MAX_LEARNING_OUTCOMES = 20;
const MAX_LEARNING_OUTCOME_LENGTH = 500;
const MAX_LEARNING_OUTCOMES_TEXT_LENGTH =
  MAX_LEARNING_OUTCOMES * MAX_LEARNING_OUTCOME_LENGTH + MAX_LEARNING_OUTCOMES - 1;
type TeacherModal =
  | 'create-class'
  | 'class-detail'
  | 'create-activity'
  | 'activity-detail'
  | 'remove-student'
  | 'delete-activity'
  | null;
type EnrollmentMode = 'excel' | 'individual';
type BulkEnrollmentResult = {
  processedCount: number;
  enrolledCount: number;
  alreadyEnrolledCount: number;
  createdAccountCount: number;
  notificationFailedEmails: string[];
};
const activeModal = ref<TeacherModal>(null);
const selectedClassId = ref<number | null>(null);
const selectedActivityId = ref<number | null>(null);
const selectedStudentId = ref<number | null>(null);
const enrollmentMode = ref<EnrollmentMode>('excel');
const selectedEnrollmentFile = ref<File | null>(null);
const bulkEnrollmentResult = ref<BulkEnrollmentResult | null>(null);
const bulkEnrollmentBusy = ref(false);
const individualEnrollmentBusy = ref(false);
const enrollmentBusy = computed(
  () => bulkEnrollmentBusy.value || individualEnrollmentBusy.value,
);
const deletingActivity = ref(false);
const editedDueDate = ref('');
const savingDueDate = ref(false);
const editedTitle = ref('');
const savingTitle = ref(false);
type ContextDocument = { fileName: string; mimeType: string; size: number };
const contextDocument = ref<ContextDocument | null>(null);
const loadingContext = ref(false);
const contextBusy = ref(false);
const contextLoaded = ref(false);
const selectedContextFile = ref<File | null>(null);
const contextInputVersion = ref(0);
const removingStudent = ref(false);
const selectedClass = computed(
  () => classes.value.find((academicClass) => academicClass.id === selectedClassId.value) ?? null,
);
const selectedStudent = computed(
  () => selectedClass.value?.students.find((student) => student.id === selectedStudentId.value) ?? null,
);
const selectedActivity = computed(
  () => activities.value.find((activity) => activity.id === selectedActivityId.value) ?? null,
);
const availableRubrics = computed(() => rubrics.value.filter((rubric) => rubric.activityId == null && !rubric.criteria.some((criterion) => criterion.maxPoints != null)));
const selectedClassActivities = computed(() =>
  selectedClassId.value == null
    ? []
    : activities.value
        .filter((activity) => activity.academicClass?.id === selectedClassId.value)
        .sort((first, second) =>
          (first.dueDate ?? '').localeCompare(second.dueDate ?? '') ||
          first.title.localeCompare(second.title),
        ),
);

// Índice de los niveles para iterar en el template
const LEVELS = [1, 2, 3, 4] as const;
const DESCRIPTOR_MAX = 1000;
const MIN_RUBRIC_CRITERIA = 1;
const MAX_RUBRIC_CRITERIA = 20;
const LEVEL_PLACEHOLDERS: Record<(typeof LEVELS)[number], string> = {
  1: 'Ej. No presenta evidencia suficiente del criterio.',
  2: 'Ej. Presenta evidencia parcial y requiere mejoras importantes.',
  3: 'Ej. Cumple el criterio de forma clara, con detalles por mejorar.',
  4: 'Ej. Cumple el criterio de forma completa, clara y fundamentada.',
};

function duplicateTextErrors(
  field: 'name' | 'dimension',
  label: 'criterio' | 'dimensión',
): Record<number, string> {
  const article = label === 'dimensión' ? 'La' : 'El';
  const seen = new Map<string, number>();
  const errors: Record<number, string> = {};
  criteria.value.forEach((criterion, index) => {
    const value = criterion[field].trim();
    const key = value.toLowerCase();
    if (!key) return;
    if (seen.has(key)) {
      const firstIndex = seen.get(key)!;
      errors[index] = `${article} ${label} "${value}" ya está usado en el criterio ${firstIndex + 1}.`;
      errors[firstIndex] ??= `${article} ${label} "${value}" está duplicado.`;
    } else {
      seen.set(key, index);
    }
  });
  return errors;
}

// Detecta dimensiones duplicadas y devuelve un mapa índice → error
const duplicateDimensionErrors = computed<Record<number, string>>(() =>
  duplicateTextErrors('dimension', 'dimensión'),
);
const duplicateNameErrors = computed<Record<number, string>>(() =>
  duplicateTextErrors('name', 'criterio'),
);

const hasDuplicateDimensions = computed(() => Object.keys(duplicateDimensionErrors.value).length > 0);
const hasDuplicateNames = computed(() => Object.keys(duplicateNameErrors.value).length > 0);
const hasRubricDuplicates = computed(() => hasDuplicateDimensions.value || hasDuplicateNames.value);

function emptyCriterion(): Criterion {
  return { name: '', dimension: '', descriptors: { level1: '', level2: '', level3: '', level4: '' } };
}

function emptyRubric(): Criterion[] {
  return [emptyCriterion()];
}

function addCriterion() {
  if (criteria.value.length >= MAX_RUBRIC_CRITERIA) {
    error.value = `Una rúbrica puede tener hasta ${MAX_RUBRIC_CRITERIA} criterios.`;
    return;
  }
  error.value = '';
  criteria.value.push(emptyCriterion());
}

function removeCriterion(index: number) {
  if (criteria.value.length <= MIN_RUBRIC_CRITERIA) return;
  criteria.value.splice(index, 1);
  error.value = '';
}

async function load() {
  try {
    [classes.value, activities.value, rubrics.value] = await Promise.all([
      api<AcademicClass[]>('/teacher/classes'),
      api<Activity[]>('/teacher/activities'),
      api<Rubric[]>('/teacher/rubrics'),
    ]);
    activities.value.forEach((activity) => {
      outcomes[activity.id] = (activity.learningOutcomes ?? []).join('\n');
      selectedRubrics[activity.id] = activity.rubric?.id;
    });
  } catch (cause) {
    showError(cause);
  } finally {
    loading.value = false;
  }
}

async function createClass() {
  const created = await act('Clase creada', async () => {
    const competencies = parseCompetencies(classCompetenciesText.value);
    await api('/teacher/classes', { method: 'POST', body: JSON.stringify({ ...classForm, competencies }) });
    Object.assign(classForm, { name: '', section: '', code: '', period: '' });
    classCompetenciesText.value = '';
    await load();
  });
  if (created) closeModal();
}

async function enrollStudent(classId: number) {
  if (individualEnrollmentBusy.value) return;
  const email = enrollmentEmails[classId]?.trim();
  const name = enrollmentNames[classId]?.trim();
  if (!email || !name) return;
  error.value = '';
  message.value = '';
  individualEnrollmentBusy.value = true;
  try {
    const result = await api<{
      accountCreated: boolean;
      invitationEmailSent: boolean | null;
      enrollmentEmailSent: boolean | null;
    }>(`/teacher/classes/${classId}/enrollments`, {
      method: 'POST',
      body: JSON.stringify({ email, name }),
    });
    enrollmentEmails[classId] = '';
    enrollmentNames[classId] = '';
    await load();
    message.value = result.accountCreated
      ? result.invitationEmailSent
        ? 'Estudiante creado y matriculado. La contraseña temporal fue enviada por correo.'
        : 'Estudiante creado y matriculado, pero no fue posible enviar el correo con la contraseña temporal.'
      : result.enrollmentEmailSent === true
        ? 'Estudiante matriculado. La notificación fue enviada por correo.'
        : result.enrollmentEmailSent === false
          ? 'Estudiante matriculado, pero no fue posible enviar la notificación por correo.'
          : 'El estudiante ya estaba matriculado en esta clase.';
  } catch (cause) {
    showError(cause);
  } finally {
    individualEnrollmentBusy.value = false;
  }
}

function selectEnrollmentFile(event: Event) {
  clearFeedback();
  bulkEnrollmentResult.value = null;
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0] ?? null;
  if (!file) {
    selectedEnrollmentFile.value = null;
    return;
  }
  if (!file.name.toLowerCase().endsWith('.xlsx')) {
    selectedEnrollmentFile.value = null;
    input.value = '';
    error.value = 'Selecciona un archivo de Excel con extensión .xlsx.';
    return;
  }
  if (file.size > MAX_ENROLLMENT_FILE_SIZE) {
    selectedEnrollmentFile.value = null;
    input.value = '';
    error.value = 'El archivo no puede superar los 5 MB.';
    return;
  }
  selectedEnrollmentFile.value = file;
}

async function importEnrollments(classId: number) {
  if (!selectedEnrollmentFile.value || bulkEnrollmentBusy.value) return;
  clearFeedback();
  bulkEnrollmentBusy.value = true;
  try {
    const rows = await readXlsxFile(selectedEnrollmentFile.value);
    const students = extractEnrollmentStudents(rows);
    bulkEnrollmentResult.value = await api<BulkEnrollmentResult>(
      `/teacher/classes/${classId}/enrollments/bulk`,
      { method: 'POST', body: JSON.stringify({ students }) },
    );
    message.value = 'Importación de matrícula completada';
    await load();
  } catch (cause) {
    showError(cause);
  } finally {
    bulkEnrollmentBusy.value = false;
  }
}

function resetEnrollmentImport() {
  enrollmentMode.value = 'excel';
  selectedEnrollmentFile.value = null;
  bulkEnrollmentResult.value = null;
}

function formatFileSize(bytes: number) {
  return bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function createActivity() {
  if (creatingActivity.value) return;
  if (!activityForm.rubricId || !selectedCompetencies.value.length) {
    error.value = 'Selecciona al menos una competencia y una rúbrica de evaluación disponible.';
    return;
  }
  creatingActivity.value = true;
  const classId = activityForm.classId;
  const created = await act('Actividad creada como borrador', async () => {
    await api('/teacher/activities', { method: 'POST', body: JSON.stringify({ ...activityForm, learningOutcomes: selectedCompetencies.value }) });
    Object.assign(activityForm, {
      title: '',
      classId: 0,
      dueDate: '',
      activityType: '',
      rubricId: 0,
      agentInstructions: '',
    });
    await load();
  });
  creatingActivity.value = false;
  if (created) {
    selectedClassId.value = classId;
    competenciesDraft.value = (selectedClass.value?.competencies ?? []).join('\n');
    activeModal.value = 'class-detail';
  }
}

function parseCompetencies(text: string) {
  const values = text.split('\n').map((item) => item.trim()).filter(Boolean);
  if (values.length > 20 || values.some((item) => item.length > 500) || new Set(values.map((item) => item.toLowerCase())).size !== values.length) {
    throw new Error('Agrega hasta 20 competencias diferentes, con hasta 500 caracteres cada una.');
  }
  return values;
}

async function saveClassCompetencies() {
  if (!selectedClass.value || savingCompetencies.value) return;
  savingCompetencies.value = true;
  await act('Competencias de la clase guardadas', async () => {
    const competencies = parseCompetencies(competenciesDraft.value);
    await api(`/teacher/classes/${selectedClass.value!.id}/competencies`, { method: 'PUT', body: JSON.stringify({ competencies }) });
    await load();
  });
  savingCompetencies.value = false;
}

async function saveTitle() {
  const activity = selectedActivity.value;
  const title = editedTitle.value.trim();
  if (!activity || !title || title === activity.title || savingTitle.value) return;
  clearFeedback();
  savingTitle.value = true;
  try {
    const updated = await api<{ id: number; title: string }>(`/teacher/activities/${activity.id}/title`, {
      method: 'PUT', body: JSON.stringify({ title }),
    });
    activities.value = activities.value.map((item) => item.id === updated.id ? { ...item, title: updated.title } : item);
    editedTitle.value = updated.title;
    message.value = 'Nombre de la actividad actualizado';
  } catch (cause) {
    showError(cause);
  } finally {
    savingTitle.value = false;
  }
}

async function loadTeacherContext(activityId: number) {
  loadingContext.value = true;
  contextLoaded.value = false;
  try {
    const result = await api<{ document: ContextDocument | null }>(`/teacher/activities/${activityId}/teacher-context`);
    if (selectedActivityId.value === activityId) {
      contextDocument.value = result.document;
      contextLoaded.value = true;
    }
  } catch (cause) {
    if (selectedActivityId.value === activityId) showError(cause);
  } finally {
    if (selectedActivityId.value === activityId) loadingContext.value = false;
  }
}

function selectContextFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0] ?? null;
  clearFeedback();
  selectedContextFile.value = null;
  if (!file) return;
  if (!/\.(pdf|docx)$/i.test(file.name)) {
    error.value = 'Selecciona un PDF o Word (.docx).';
    input.value = '';
    return;
  }
  if (file.size > 10 * 1024 * 1024) {
    error.value = 'El documento no puede superar 10 MB.';
    input.value = '';
    return;
  }
  selectedContextFile.value = file;
}

async function saveTeacherContext() {
  const activityId = selectedActivityId.value;
  const file = selectedContextFile.value;
  if (!activityId || !file || contextBusy.value) return;
  contextBusy.value = true;
  clearFeedback();
  try {
    const form = await prepareTeacherContextFile(activityId, file);
    const result = await api<{ document: ContextDocument }>(`/teacher/activities/${activityId}/teacher-context`, { method: 'PUT', body: form });
    if (selectedActivityId.value === activityId) {
      contextDocument.value = result.document;
      contextLoaded.value = true;
      selectedContextFile.value = null;
      contextInputVersion.value++;
      message.value = 'Contexto privado guardado para las próximas evaluaciones de IA';
    }
  } catch (cause) {
    showError(cause);
  } finally {
    contextBusy.value = false;
  }
}

async function removeTeacherContext() {
  const activityId = selectedActivityId.value;
  if (!activityId || contextBusy.value) return;
  contextBusy.value = true;
  clearFeedback();
  try {
    await api(`/teacher/activities/${activityId}/teacher-context`, { method: 'DELETE' });
    if (selectedActivityId.value === activityId) {
      contextDocument.value = null;
      selectedContextFile.value = null;
      contextInputVersion.value++;
      message.value = 'Contexto privado retirado de la actividad';
    }
  } catch (cause) {
    showError(cause);
  } finally {
    contextBusy.value = false;
  }
}

async function downloadTeacherContext() {
  const activityId = selectedActivityId.value;
  const documentName = contextDocument.value?.fileName;
  if (!activityId || !documentName) return;
  try {
    const path = `/teacher/activities/${activityId}/teacher-context`;
    const result = await api<{ url: string | null }>(`${path}/download`);
    const url = result.url ?? URL.createObjectURL(await apiBlob(`${path}/file`));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.rel = 'noreferrer';
    anchor.referrerPolicy = 'no-referrer';
    anchor.download = documentName;
    anchor.click();
    if (!result.url) URL.revokeObjectURL(url);
  } catch (cause) {
    showError(cause);
  }
}

async function saveDueDate() {
  const activity = selectedActivity.value;
  const dueDate = editedDueDate.value;
  if (!activity || !dueDate || savingDueDate.value || dueDate === activity.dueDate) return;
  clearFeedback();
  savingDueDate.value = true;
  try {
    const updated = await api<{ id: number; dueDate: string }>(
      `/teacher/activities/${activity.id}/due-date`,
      { method: 'PUT', body: JSON.stringify({ dueDate }) },
    );
    activities.value = activities.value.map((item) =>
      item.id === updated.id ? { ...item, dueDate: updated.dueDate } : item,
    );
    message.value = 'Fecha de entrega actualizada';
  } catch (cause) {
    showError(cause);
  } finally {
    savingDueDate.value = false;
  }
}

async function saveOutcomes(activityId: number) {
  await act('Resultados de aprendizaje actualizados', async () => {
    const learningOutcomes = (outcomes[activityId] ?? '')
      .split('\n')
      .map((item) => item.trim())
      .filter(Boolean);
    if (!learningOutcomes.length) {
      throw new Error('Agrega al menos un resultado de aprendizaje válido.');
    }
    if (learningOutcomes.length > MAX_LEARNING_OUTCOMES) {
      throw new Error(`Solo puedes registrar hasta ${MAX_LEARNING_OUTCOMES} resultados.`);
    }
    const invalidIndex = learningOutcomes.findIndex(
      (outcome) => outcome.length > MAX_LEARNING_OUTCOME_LENGTH,
    );
    if (invalidIndex >= 0) {
      throw new Error(
        `El resultado ${invalidIndex + 1} supera los ${MAX_LEARNING_OUTCOME_LENGTH} caracteres.`,
      );
    }
    await api(`/teacher/activities/${activityId}/learning-outcomes`, {
      method: 'PUT', body: JSON.stringify({ learningOutcomes }),
    });
    await load();
  });
}

async function associateRubric(activityId: number) {
  const rubricId = selectedRubrics[activityId];
  if (!rubricId) return;
  await act('Rúbrica asociada a la actividad', async () => {
    await api(`/teacher/activities/${activityId}/rubric`, { method: 'PUT', body: JSON.stringify({ rubricId }) });
    await load();
  });
}

async function publishActivity(activityId: number) {
  await act('Actividad publicada para los estudiantes', async () => {
    await api(`/teacher/activities/${activityId}/publish`, { method: 'PUT' });
    await load();
  });
}

function requestActivityDeletion(activityId: number) {
  clearFeedback();
  selectedActivityId.value = activityId;
  activeModal.value = 'delete-activity';
}

function cancelActivityDeletion() {
  clearFeedback();
  activeModal.value = 'activity-detail';
}

async function deleteActivity() {
  const activity = selectedActivity.value;
  if (!activity || deletingActivity.value) return;
  clearFeedback();
  deletingActivity.value = true;
  try {
    await api(`/teacher/activities/${activity.id}`, { method: 'DELETE' });
    const deletedTitle = activity.title;
    activeModal.value = selectedClass.value ? 'class-detail' : null;
    selectedActivityId.value = null;
    await load();
    message.value = `Actividad "${deletedTitle}" eliminada`;
  } catch (cause) {
    showError(cause);
  } finally {
    deletingActivity.value = false;
  }
}

function requestStudentRemoval(studentId: number) {
  clearFeedback();
  selectedStudentId.value = studentId;
  activeModal.value = 'remove-student';
}

function cancelStudentRemoval() {
  clearFeedback();
  selectedStudentId.value = null;
  activeModal.value = selectedClass.value ? 'class-detail' : null;
}

async function removeStudent() {
  const academicClass = selectedClass.value;
  const student = selectedStudent.value;
  if (!academicClass || !student || removingStudent.value) return;
  clearFeedback();
  removingStudent.value = true;
  try {
    await api(`/teacher/classes/${academicClass.id}/enrollments/${student.id}`, {
      method: 'DELETE',
    });
    const studentName = student.name;
    await load();
    selectedStudentId.value = null;
    activeModal.value = 'class-detail';
    message.value = `Se retiró a ${studentName} de la clase.`;
  } catch (cause) {
    showError(cause);
  } finally {
    removingStudent.value = false;
  }
}

async function createRubric() {
  // Validación de duplicados en cliente antes de enviar
  if (hasRubricDuplicates.value) {
    error.value = 'Cada criterio debe tener un nombre y una dimensión únicos.';
    return;
  }
  await act('Rúbrica creada', async () => {
    await api('/teacher/rubrics', {
      method: 'POST', body: JSON.stringify({ name: rubricName.value, criteria: criteria.value }),
    });
    rubricName.value = '';
    criteria.value = emptyRubric();
    await load();
  });
}

async function act(success: string, action: () => Promise<unknown>): Promise<boolean> {
  error.value = ''; message.value = '';
  try {
    await action();
    message.value = success;
    return true;
  } catch (cause) {
    showError(cause);
    return false;
  }
}

function showError(cause: unknown) {
  error.value = cause instanceof Error ? cause.message : 'No fue posible completar la operación';
}

function classActivityCount(classId: number) {
  return activities.value.filter((activity) => activity.academicClass?.id === classId).length;
}

function openCreateClass() {
  clearFeedback();
  activeModal.value = 'create-class';
}

function openClassDetail(classId: number) {
  clearFeedback();
  resetEnrollmentImport();
  selectedClassId.value = classId;
  competenciesDraft.value = (selectedClass.value?.competencies ?? []).join('\n');
  activeModal.value = 'class-detail';
}

function openCreateActivity(classId: number) {
  clearFeedback();
  selectedClassId.value = classId;
  activityForm.classId = classId;
  activityForm.rubricId = 0;
  selectedCompetencies.value = [];
  activeModal.value = 'create-activity';
}


function openRubrics() {
  closeModal();
  section.value = 'rubrics';
}

function openActivityDetail(activityId: number) {
  clearFeedback();
  selectedActivityId.value = activityId;
  editedDueDate.value = selectedActivity.value?.dueDate ?? '';
  editedTitle.value = selectedActivity.value?.title ?? '';
  contextDocument.value = null;
  selectedContextFile.value = null;
  contextInputVersion.value++;
  const classId = activities.value.find((activity) => activity.id === activityId)?.academicClass?.id;
  if (classId) selectedClassId.value = classId;
  activeModal.value = 'activity-detail';
  void loadTeacherContext(activityId);
}

function returnToClassDashboard() {
  if (creatingActivity.value) return;
  clearFeedback();
  competenciesDraft.value = (selectedClass.value?.competencies ?? []).join('\n');
  activeModal.value = selectedClass.value ? 'class-detail' : null;
}

function closeModal() {
  if (creatingActivity.value || savingCompetencies.value) return;
  selectedStudentId.value = null;
  activeModal.value = null;
}

function clearFeedback() {
  error.value = '';
  message.value = '';
}

function handleEscape(event: KeyboardEvent) {
  if (event.key === 'Escape' && activeModal.value) closeModal();
}

watch(activeModal, (modal) => {
  document.body.classList.toggle('modal-open', Boolean(modal));
});

watch(
  () => route.query.section,
  (requestedSection) => {
    section.value = sectionFromQuery(requestedSection);
  },
);

onMounted(() => {
  window.addEventListener('keydown', handleEscape);
  void load();
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleEscape);
  document.body.classList.remove('modal-open');
});
</script>

<template>
  <main class="page">
    <section class="page-heading">
      <div><span class="eyebrow">Panel docente</span><h1>Hola, {{ auth.user?.name }}</h1></div>
      <RouterLink class="button primary" to="/teacher/evaluations">Ver entregas por filtros</RouterLink>
      <p>Configura las actividades y las rúbricas del piloto.</p>
    </section>
    <nav class="tabs teacher-tabs">
      <button :class="{ active: section === 'classes' }" @click="section = 'classes'">Clases y matrícula</button>
      <button :class="{ active: section === 'rubrics' }" @click="section = 'rubrics'">Rúbricas</button>
    </nav>
    <p v-if="message" class="alert success">{{ message }}</p>
    <p v-if="error" class="alert error">{{ error }}</p>

    <PageLoader
      v-if="loading"
      label="Cargando el panel docente…"
      detail="Estamos consultando tus clases, actividades y rúbricas."
    />

    <template v-else-if="section === 'classes'">
      <section class="section-block catalog-section">
        <div class="management-toolbar">
          <div>
            <span class="eyebrow">Organización académica</span>
            <div class="section-title"><h2>Mis clases</h2><span>{{ classes.length }}</span></div>
            <p class="muted">Consulta cada clase, su matrícula y las actividades asignadas.</p>
          </div>
          <button class="button primary" type="button" @click="openCreateClass">Nueva clase</button>
        </div>

        <div v-if="classes.length" class="teacher-catalog-grid">
          <article v-for="academicClass in classes" :key="academicClass.id" class="teacher-catalog-card">
            <div class="catalog-card-header">
              <span class="catalog-code">{{ academicClass.code }}</span>
              <span class="status">{{ academicClass.period }}</span>
            </div>
            <div class="catalog-card-content class-identity">
              <h3 class="class-name">{{ academicClass.name }}</h3>
              <p class="class-section">Sección {{ academicClass.section }}</p>
            </div>
            <div class="catalog-stats" aria-label="Resumen de la clase">
              <div><strong>{{ academicClass.studentCount }}</strong><span>Estudiantes</span></div>
              <div><strong>{{ classActivityCount(academicClass.id) }}</strong><span>Actividades</span></div>
            </div>
            <div class="catalog-actions">
              <button class="button secondary" type="button" @click="openClassDetail(academicClass.id)">
                Gestionar clase
              </button>
              <button class="button primary" type="button" @click="openCreateActivity(academicClass.id)">
                Crear actividad
              </button>
            </div>
          </article>
        </div>
        <div v-else class="panel empty-state">
          <h3>Aún no tienes clases</h3>
          <p>Crea tu primera clase para comenzar a matricular estudiantes y preparar actividades.</p>
          <button class="button primary" type="button" @click="openCreateClass">Crear primera clase</button>
        </div>
      </section>
    </template>

    <template v-else>
      <form class="panel form-stack rubric-builder" @submit.prevent="createRubric">
        <div>
          <h2>Nueva rúbrica</h2>
          <p class="muted">
            Agrega únicamente los criterios que necesitas. Cada criterio debe tener una dimensión
            y cuatro descriptores diferentes, desde el desempeño inicial hasta el avanzado.
          </p>
        </div>
        <details class="rubric-example">
          <summary><LightbulbIcon class="ui-icon" aria-hidden="true" /> Ver un ejemplo</summary>
          <div>
            <strong>Dimensión:</strong> Argumentación
            <span><strong>Criterio:</strong> Sustenta sus ideas con evidencia pertinente.</span>
            <span><strong>Nivel 1:</strong> Presenta afirmaciones sin evidencia.</span>
            <span><strong>Nivel 4:</strong> Integra evidencia confiable y explica cómo respalda sus ideas.</span>
          </div>
        </details>
        <label>
          Nombre de la rúbrica
          <input
            v-model.trim="rubricName"
            required
            maxlength="160"
            placeholder="Ej. Rúbrica para ensayo argumentativo"
          />
        </label>
        <div class="rubric-builder-heading">
          <div>
            <h3>Criterios de evaluación</h3>
            <p class="muted">Completa el primero y agrega más cuando los necesites.</p>
          </div>
          <span>{{ criteria.length }} de {{ MAX_RUBRIC_CRITERIA }}</span>
        </div>
        <fieldset
          v-for="(criterion, index) in criteria"
          :key="index"
          class="criterion-box"
          :class="{ 'criterion-box--error': duplicateDimensionErrors[index] || duplicateNameErrors[index] }"
        >
          <legend class="criterion-legend">
            <span>Criterio {{ index + 1 }}</span>
            <button
              v-if="criteria.length > MIN_RUBRIC_CRITERIA"
              class="criterion-remove"
              type="button"
              :aria-label="`Eliminar criterio ${index + 1}`"
              :title="`Eliminar criterio ${index + 1}`"
              @click="removeCriterion(index)"
            >
              <Trash2Icon class="ui-icon" aria-hidden="true" />
              Eliminar
            </button>
          </legend>
          <div class="form-grid">
            <label>
              Criterio que se evaluará
              <input
                v-model.trim="criterion.name"
                required
                maxlength="120"
                placeholder="Ej. Sustenta sus ideas con evidencia pertinente"
                :aria-invalid="!!duplicateNameErrors[index]"
              />
              <span class="char-hint muted">{{ criterion.name.length }}/120</span>
              <span v-if="duplicateNameErrors[index]" class="field-error" role="alert">
                {{ duplicateNameErrors[index] }}
              </span>
            </label>
            <label>
              Dimensión
              <input
                v-model.trim="criterion.dimension"
                required
                maxlength="120"
                placeholder="Ej. Argumentación"
                :aria-invalid="!!duplicateDimensionErrors[index]"
              />
              <span class="char-hint muted">{{ criterion.dimension.length }}/120</span>
              <span v-if="duplicateDimensionErrors[index]" class="field-error" role="alert">
                {{ duplicateDimensionErrors[index] }}
              </span>
            </label>
            <label v-for="level in LEVELS" :key="level">
              Nivel {{ level }}
              <textarea
                v-model.trim="criterion.descriptors[`level${level}` as keyof typeof criterion.descriptors]"
                rows="2"
                required
                :maxlength="DESCRIPTOR_MAX"
                :placeholder="LEVEL_PLACEHOLDERS[level]"
              />
              <span class="char-hint muted">
                {{ criterion.descriptors[`level${level}` as keyof typeof criterion.descriptors].length }}/{{ DESCRIPTOR_MAX }}
              </span>
            </label>
          </div>
        </fieldset>
        <div class="rubric-builder-actions">
          <button
            class="button secondary"
            type="button"
            :disabled="criteria.length >= MAX_RUBRIC_CRITERIA"
            @click="addCriterion"
          >
            <PlusIcon class="ui-icon" aria-hidden="true" />
            Agregar otro criterio
          </button>
          <small class="muted">Puedes agregar hasta {{ MAX_RUBRIC_CRITERIA }} criterios.</small>
        </div>
        <p v-if="hasRubricDuplicates" class="alert error" role="alert">
          Revisa los criterios marcados: los nombres y las dimensiones no pueden repetirse.
        </p>
        <button class="button primary rubric-submit" :disabled="hasRubricDuplicates">Crear rúbrica</button>
      </form>
      <section class="section-block">
        <div class="section-title"><h2>Rúbricas disponibles</h2><span>{{ rubrics.length }}</span></div>
        <article v-for="rubric in rubrics" :key="rubric.id" class="panel">
          <h3>{{ rubric.name }}</h3><p class="muted">{{ rubric.criteria.length }} criterio(s)</p>
          <details v-for="(criterion, index) in rubric.criteria" :key="index">
            <summary>{{ criterion.name }} — {{ criterion.dimension }}</summary>
            <ol><li v-for="level in 4" :key="level">Nivel {{ level }}: {{ criterion.descriptors[`level${level}` as keyof typeof criterion.descriptors] }}</li></ol>
          </details>
        </article>
      </section>
    </template>

    <div v-if="activeModal === 'create-class'" class="modal-backdrop" @click.self="closeModal">
      <section class="modal-dialog" role="dialog" aria-modal="true" aria-labelledby="create-class-title">
        <header class="modal-header">
          <div>
            <span class="eyebrow">Nueva clase</span>
            <h2 id="create-class-title">Configura la clase</h2>
          </div>
          <button class="modal-close" type="button" aria-label="Cerrar modal" @click="closeModal">×</button>
        </header>
        <form class="modal-body form-grid" @submit.prevent="createClass">
          <p class="muted span-2">Define la clase antes de crear actividades o matricular estudiantes.</p>
          <p v-if="error" class="alert error span-2">{{ error }}</p>
          <label>Nombre de la clase
            <input v-model.trim="classForm.name" required maxlength="120" placeholder="Ej. Tópicos Especiales y Avanzados" autofocus />
          </label>
          <label>Sección
            <input v-model.trim="classForm.section" required maxlength="30" placeholder="Ej. 1200" />
          </label>
          <label>Código de la clase
            <input v-model.trim="classForm.code" required maxlength="30" placeholder="Ej. IS-901" />
          </label>
          <label>Periodo académico
            <input v-model.trim="classForm.period" required maxlength="40" placeholder="Ej. III PAC 2026" />
          </label>
          <label class="span-2">Competencias de la clase — una por línea
            <textarea v-model="classCompetenciesText" rows="4" maxlength="10019" placeholder="Ej. Diseña soluciones justificando sus decisiones.&#10;Verifica el funcionamiento mediante pruebas." />
            <small class="muted">Hasta 20 competencias de 500 caracteres. Podrás añadirlas o actualizarlas desde la clase.</small>
          </label>
          <div class="modal-actions span-2">
            <button class="button secondary" type="button" @click="closeModal">Cancelar</button>
            <button class="button primary">Crear clase</button>
          </div>
        </form>
      </section>
    </div>

    <div v-if="activeModal === 'class-detail' && selectedClass" class="modal-backdrop" @click.self="closeModal">
      <section class="modal-dialog wide class-dashboard-dialog" role="dialog" aria-modal="true" aria-labelledby="class-detail-title">
        <header class="modal-header">
          <div>
            <span class="eyebrow">{{ selectedClass.code }} · {{ selectedClass.period }}</span>
            <h2 id="class-detail-title" class="class-name">{{ selectedClass.name }}</h2>
            <p class="class-section">Sección {{ selectedClass.section }}</p>
          </div>
          <button class="modal-close" type="button" aria-label="Cerrar modal" @click="closeModal">×</button>
        </header>
        <div class="modal-body">
          <div class="class-summary-grid">
            <div><strong>{{ selectedClass.studentCount }}</strong><span>Estudiantes matriculados</span></div>
            <div><strong>{{ classActivityCount(selectedClass.id) }}</strong><span>Actividades asignadas</span></div>
          </div>
          <p v-if="error" class="alert error" role="alert">{{ error }}</p>
          <p v-if="message" class="alert success" role="status">{{ message }}</p>

          <form class="modal-section class-competencies-form" :aria-busy="savingCompetencies" @submit.prevent="saveClassCompetencies">
            <div><h3>Competencias de la clase</h3><p class="muted">Define aquí qué podrán demostrar los estudiantes y selecciona las competencias al crear cada actividad.</p></div>
            <label>Competencias — una por línea<textarea v-model="competenciesDraft" rows="4" maxlength="10019" :disabled="savingCompetencies" placeholder="Ej. Argumenta sus decisiones con evidencia verificable." /></label>
            <small class="muted">Hasta 20 competencias de 500 caracteres. Las actividades existentes conservan las competencias con las que fueron creadas.</small>
            <button class="button secondary" :disabled="savingCompetencies"><LoaderCircleIcon v-if="savingCompetencies" class="ui-icon icon-spin" aria-hidden="true" />{{ savingCompetencies ? 'Guardando…' : 'Guardar competencias' }}</button>
          </form>

          <section class="modal-section class-activities-dashboard">
            <div class="class-activities-heading">
              <div>
                <h3>Actividades de la clase</h3>
                <p class="muted">Consulta las entregas pendientes y configura cada actividad desde esta clase.</p>
              </div>
              <button class="button primary" type="button" @click="openCreateActivity(selectedClass.id)">
                Crear actividad
              </button>
            </div>
            <div v-if="selectedClassActivities.length" class="class-activity-grid">
              <article
                v-for="activity in selectedClassActivities"
                :key="activity.id"
                class="class-activity-card"
              >
                <div class="catalog-card-header">
                  <span class="eyebrow">{{ activity.activityType }}</span>
                  <span class="status" :data-status="activity.published ? 'evaluated' : 'not_submitted'">
                    {{ activity.published ? 'Publicada' : 'Borrador' }}
                  </span>
                </div>
                <div>
                  <h4>{{ activity.title }}</h4>
                  <p class="muted">Entrega: {{ activity.dueDate }}</p>
                </div>
                <div class="catalog-badges">
                  <span class="submission-count">
                    {{ activity.submissionCount ?? 0 }}
                    {{ (activity.submissionCount ?? 0) === 1 ? 'entrega' : 'entregas' }}
                  </span>
                  <span :class="{ pending: !activity.rubric }">
                    {{ activity.rubric?.name ?? 'Sin rúbrica' }}
                  </span>
                </div>
                <p v-if="(activity.pendingEvaluationCount ?? 0) > 0" class="catalog-warning">
                  {{ activity.pendingEvaluationCount }}
                  {{ activity.pendingEvaluationCount === 1 ? 'entrega pendiente' : 'entregas pendientes' }} de evaluación
                </p>
                <div class="catalog-actions">
                  <button class="button secondary" type="button" @click="openActivityDetail(activity.id)">
                    Configurar
                  </button>
                  <RouterLink class="button primary" :to="`/teacher/activities/${activity.id}/submissions`">
                    Ver entregas
                  </RouterLink>
                </div>
              </article>
            </div>
            <div v-else class="empty-inline class-activities-empty">
              <p>Esta clase todavía no tiene actividades.</p>
              <button class="button secondary" type="button" @click="openCreateActivity(selectedClass.id)">
                Crear la primera actividad
              </button>
            </div>
          </section>

          <section class="modal-section">
            <div class="section-title"><h3>Estudiantes</h3><span>{{ selectedClass.studentCount }}</span></div>
            <div v-if="selectedClass.students.length" class="roster-list roster-modal-list">
              <div v-for="student in selectedClass.students" :key="student.id">
                <span class="student-avatar" aria-hidden="true">{{ student.name.charAt(0).toUpperCase() }}</span>
                <span class="roster-student-info"><strong>{{ student.name }}</strong><small>{{ student.email }}</small></span>
                <button
                  class="roster-remove-button"
                  type="button"
                  :aria-label="`Retirar a ${student.name} de la clase`"
                  @click="requestStudentRemoval(student.id)"
                >
                  <Trash2Icon class="ui-icon" aria-hidden="true" />
                  Retirar
                </button>
              </div>
            </div>
            <p v-else class="empty-inline">Esta clase todavía no tiene estudiantes matriculados.</p>
          </section>

          <section class="modal-section enrollment-form">
            <div>
              <h3>Matricular estudiantes</h3>
              <p class="muted">Importa un grupo desde Excel o agrega una cuenta individual.</p>
            </div>
            <div class="enrollment-mode-tabs" aria-label="Método de matrícula">
              <button
                type="button"
                :class="{ active: enrollmentMode === 'excel' }"
                :disabled="enrollmentBusy"
                @click="enrollmentMode = 'excel'; clearFeedback()"
              >
                Desde Excel
              </button>
              <button
                type="button"
                :class="{ active: enrollmentMode === 'individual' }"
                :disabled="enrollmentBusy"
                @click="enrollmentMode = 'individual'; clearFeedback()"
              >
                Individual
              </button>
            </div>
            <div v-if="enrollmentMode === 'excel'" class="excel-enrollment">
              <div class="excel-format-note">
                <strong>Formato del archivo</strong>
                <span>
                  Archivo <code>.xlsx</code>, primera hoja y dos columnas:
                  <code>nombre</code> y <code>correo</code>.
                </span>
                <small>
                  También se aceptan “nombre completo”, “email” y “correo institucional”.
                  Máximo 500 estudiantes.
                </small>
              </div>
              <label class="excel-file-picker" :class="{ disabled: bulkEnrollmentBusy }">
                <input
                  type="file"
                  accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  :disabled="bulkEnrollmentBusy"
                  @change="selectEnrollmentFile"
                />
                <span class="excel-file-icon" aria-hidden="true">XLSX</span>
                <span v-if="selectedEnrollmentFile">
                  <strong>{{ selectedEnrollmentFile.name }}</strong>
                  <small>{{ formatFileSize(selectedEnrollmentFile.size) }} · Listo para importar</small>
                </span>
                <span v-else>
                  <strong>Seleccionar archivo de Excel</strong>
                  <small>Haz clic para buscar el archivo en tu dispositivo · máximo 5 MB</small>
                </span>
              </label>

              <button
                class="button primary full"
                type="button"
                :disabled="!selectedEnrollmentFile || bulkEnrollmentBusy"
                @click="importEnrollments(selectedClass.id)"
              >
                <LoaderCircleIcon v-if="bulkEnrollmentBusy" class="ui-icon icon-spin" aria-hidden="true" />
                {{ bulkEnrollmentBusy ? 'Procesando matrícula…' : 'Importar y matricular' }}
              </button>
              <p v-if="bulkEnrollmentBusy" class="enrollment-loader" role="status" aria-live="polite">
                <LoaderCircleIcon class="ui-icon icon-spin" aria-hidden="true" />
                Validando el Excel y matriculando estudiantes. No cierres esta ventana.
              </p>

              <div v-if="bulkEnrollmentResult" class="bulk-enrollment-result">
                <strong>Importación completada</strong>
                <div class="bulk-result-stats">
                  <span><b>{{ bulkEnrollmentResult.enrolledCount }}</b> matriculados</span>
                  <span><b>{{ bulkEnrollmentResult.createdAccountCount }}</b> cuentas nuevas</span>
                  <span><b>{{ bulkEnrollmentResult.alreadyEnrolledCount }}</b> ya estaban</span>
                  <span :class="{ warning: bulkEnrollmentResult.notificationFailedEmails.length }">
                    <b>{{ bulkEnrollmentResult.notificationFailedEmails.length }}</b> correos no enviados
                  </span>
                </div>
                <details v-if="bulkEnrollmentResult.notificationFailedEmails.length">
                  <summary>Ver notificaciones que no pudieron enviarse</summary>
                  <ul>
                    <li v-for="email in bulkEnrollmentResult.notificationFailedEmails" :key="email">{{ email }}</li>
                  </ul>
                </details>
              </div>
            </div>

            <form
              v-else
              class="individual-enrollment"
              :aria-busy="individualEnrollmentBusy"
              @submit.prevent="enrollStudent(selectedClass.id)"
            >
              <p class="muted">
                Si el correo no tiene una cuenta, se creará como estudiante y recibirá una contraseña temporal por correo.
                Al iniciar sesión deberá cambiarla antes de acceder al sistema.
              </p>
              <div class="association-row">
                <label>Nombre completo
                  <input
                    v-model="enrollmentNames[selectedClass.id]"
                    type="text"
                    maxlength="120"
                    :disabled="individualEnrollmentBusy"
                    required
                  />
                </label>
                <label>Correo institucional
                  <input
                    v-model="enrollmentEmails[selectedClass.id]"
                    type="email"
                    placeholder="correo@institucion.edu"
                    :disabled="individualEnrollmentBusy"
                    required
                  />
                </label>
                <button class="button primary" :disabled="individualEnrollmentBusy">
                  <LoaderCircleIcon v-if="individualEnrollmentBusy" class="ui-icon icon-spin" aria-hidden="true" />
                  {{ individualEnrollmentBusy ? 'Matriculando…' : 'Crear o matricular' }}
                </button>
              </div>
              <p v-if="individualEnrollmentBusy" class="enrollment-loader" role="status" aria-live="polite">
                <LoaderCircleIcon class="ui-icon icon-spin" aria-hidden="true" />
                Creando o matriculando la cuenta y enviando la notificación.
              </p>
            </form>
          </section>
        </div>
      </section>
    </div>

    <div
      v-if="activeModal === 'remove-student' && selectedClass && selectedStudent"
      class="modal-backdrop"
      @click.self="cancelStudentRemoval"
    >
      <section
        class="modal-dialog confirmation-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="remove-student-title"
        aria-describedby="remove-student-description"
      >
        <header class="modal-header">
          <div>
            <span class="eyebrow">Retirar matrícula</span>
            <h2 id="remove-student-title">Retirar estudiante</h2>
          </div>
          <button
            class="modal-close"
            type="button"
            aria-label="Cancelar retiro"
            :disabled="removingStudent"
            @click="cancelStudentRemoval"
          >×</button>
        </header>
        <div class="modal-body">
          <p id="remove-student-description">
            ¿Deseas retirar a <strong>{{ selectedStudent.name }}</strong> de
            <strong>{{ selectedClass.name }}, sección {{ selectedClass.section }}</strong>?
          </p>
          <p class="alert warning">
            Perderá el acceso a las actividades de esta clase. Su cuenta, otras matrículas y la
            evidencia académica registrada no se eliminarán.
          </p>
          <p v-if="error" class="alert error" role="alert">{{ error }}</p>
          <div class="modal-actions">
            <button
              class="button secondary"
              type="button"
              :disabled="removingStudent"
              @click="cancelStudentRemoval"
            >Cancelar</button>
            <button
              class="button danger remove-student-confirm"
              type="button"
              :disabled="removingStudent"
              @click="removeStudent"
            >
              <LoaderCircleIcon v-if="removingStudent" class="ui-icon icon-spin" aria-hidden="true" />
              {{ removingStudent ? 'Retirando…' : 'Sí, retirar estudiante' }}
            </button>
          </div>
        </div>
      </section>
    </div>

    <div v-if="activeModal === 'create-activity'" class="modal-backdrop" @click.self="returnToClassDashboard">
      <section class="modal-dialog wide" role="dialog" aria-modal="true" aria-labelledby="create-activity-title">
        <header class="modal-header">
          <div>
            <span class="eyebrow">Nueva actividad</span>
            <h2 id="create-activity-title">Información básica</h2>
          </div>
          <button class="modal-close" type="button" aria-label="Volver a la clase" @click="returnToClassDashboard">×</button>
        </header>
        <form class="modal-body form-grid" :aria-busy="creatingActivity" @submit.prevent="createActivity">
          <p class="muted span-2">
            Define la actividad para
            <strong>{{ activityClass?.name }}</strong>, sección {{ activityClass?.section }}.
          </p>
          <p v-if="error" class="alert error span-2">{{ error }}</p>
          <label>Título<input v-model="activityForm.title" required maxlength="160" autofocus /></label>
          <label>Fecha de entrega<input v-model="activityForm.dueDate" type="date" required /></label>
          <label>Tipo<input v-model="activityForm.activityType" placeholder="Ensayo, proyecto…" required maxlength="80" /></label>
          <label>Clase
            <select v-model.number="activityForm.classId" required :disabled="creatingActivity" @change="selectedCompetencies = []">
              <option v-for="academicClass in classes" :key="academicClass.id" :value="academicClass.id">{{ academicClass.name }} · Sección {{ academicClass.section }}</option>
            </select>
          </label>
          <fieldset class="span-2 activity-competency-picker" :disabled="creatingActivity">
            <legend>Competencias a evaluar</legend>
            <label v-for="competency in activityCompetencies" :key="competency" class="competency-option"><input v-model="selectedCompetencies" type="checkbox" :value="competency" /><span>{{ competency }}</span></label>
            <p v-if="!activityCompetencies.length" class="alert warning">La clase todavía no tiene competencias. Agrégalas desde «Gestionar clase» antes de crear la actividad.</p>
            <small v-else class="muted">Selecciona al menos una competencia de esta clase.</small>
          </fieldset>
          <label>Rúbrica de evaluación
            <select v-model.number="activityForm.rubricId" required>
              <option :value="0" disabled>Selecciona una rúbrica disponible</option>
              <option v-for="rubric in availableRubrics" :key="rubric.id" :value="rubric.id">
                {{ rubric.name }}
              </option>
            </select>
          </label>
          <div v-if="!availableRubrics.length" class="alert warning span-2 create-activity-rubric-warning">
            <span>Necesitas una rúbrica libre antes de crear la actividad.</span>
            <button class="button secondary" type="button" @click="openRubrics">Crear una rúbrica</button>
          </div>
          <label class="span-2">Instrucciones personalizadas para el agente
            <textarea
              v-model="activityForm.agentInstructions"
              rows="5"
              maxlength="5000"
              placeholder="Ej. Prioriza la justificación de decisiones y verifica el uso de fuentes confiables."
            />
            <small class="muted">
              Opcional · {{ activityForm.agentInstructions.length }}/5000 caracteres. Se aplicarán al análisis de IA.
            </small>
          </label>
          <div class="modal-actions span-2">
            <button class="button secondary" type="button" :disabled="creatingActivity" @click="returnToClassDashboard">Cancelar</button>
            <button class="button primary" :disabled="creatingActivity || !activityForm.rubricId || !selectedCompetencies.length">
              <LoaderCircleIcon v-if="creatingActivity" class="ui-icon icon-spin" aria-hidden="true" />
              {{ creatingActivity ? 'Creando actividad…' : 'Crear actividad' }}
            </button>
          </div>
        </form>
      </section>
    </div>

    <div v-if="activeModal === 'activity-detail' && selectedActivity" class="modal-backdrop" @click.self="returnToClassDashboard">
      <section class="modal-dialog wide" role="dialog" aria-modal="true" aria-labelledby="activity-detail-title">
        <header class="modal-header">
          <div>
            <span class="eyebrow">
              {{ selectedActivity.academicClass?.code }} · {{ selectedActivity.activityType }}
            </span>
            <h2 id="activity-detail-title">{{ selectedActivity.title }}</h2>
            <p class="muted">Fecha de entrega: {{ selectedActivity.dueDate }}</p>
          </div>
          <button class="modal-close" type="button" aria-label="Volver a la clase" @click="returnToClassDashboard">×</button>
        </header>
        <div class="modal-body">
          <p v-if="error" class="alert error">{{ error }}</p>
          <p v-if="message" class="alert success">{{ message }}</p>
          <p v-if="selectedActivity.manualEvaluationRequired" class="alert error">
            Esta actividad requiere evaluación manual.
          </p>
          <p class="alert" :class="selectedActivity.published ? 'success' : 'warning'">
            {{ selectedActivity.published
              ? 'La actividad está publicada y visible para los estudiantes.'
              : 'La actividad está en borrador. Asocia una rúbrica antes de publicarla.' }}
          </p>

          <form class="modal-section" aria-labelledby="edit-activity-name-title" :aria-busy="savingTitle" @submit.prevent="saveTitle">
            <h3 id="edit-activity-name-title">Nombre de la actividad</h3>
            <label>Nombre
              <input v-model="editedTitle" type="text" maxlength="160" required :disabled="savingTitle" />
            </label>
            <button class="button secondary" :disabled="savingTitle || !editedTitle.trim() || editedTitle.trim() === selectedActivity.title">
              {{ savingTitle ? 'Guardando…' : 'Guardar nombre' }}
            </button>
          </form>

          <form class="modal-section" aria-labelledby="edit-activity-title" :aria-busy="savingDueDate" @submit.prevent="saveDueDate">
            <div>
              <h3 id="edit-activity-title">Modificar actividad</h3>
              <p id="edit-due-date-help" class="muted">Puedes cambiar la fecha de entrega incluso si la actividad ya está publicada.</p>
            </div>
            <label>Fecha de entrega
              <input v-model="editedDueDate" type="date" aria-describedby="edit-due-date-help" :disabled="savingDueDate" required />
            </label>
            <button class="button secondary" :disabled="savingDueDate || !editedDueDate || editedDueDate === selectedActivity.dueDate">
              <LoaderCircleIcon v-if="savingDueDate" class="ui-icon icon-spin" aria-hidden="true" />
              {{ savingDueDate ? 'Guardando…' : 'Guardar fecha de entrega' }}
            </button>
          </form>

          <section class="modal-section" aria-labelledby="teacher-context-title" :aria-busy="contextBusy || loadingContext">
            <div>
              <h3 id="teacher-context-title">Contexto privado para la IA</h3>
              <p class="muted">Adjunta la definición de la tarea en PDF o Word (.docx), hasta 10 MB. Solo el docente puede ver y descargar este documento; los estudiantes no tienen acceso. Se usará en las próximas evaluaciones de IA.</p>
            </div>
            <p v-if="loadingContext" class="muted">Cargando documento…</p>
            <button v-else-if="!contextLoaded" type="button" class="button secondary" @click="loadTeacherContext(selectedActivity.id)">Reintentar</button>
            <template v-else>
              <p v-if="contextDocument"><strong>{{ contextDocument.fileName }}</strong> · {{ formatFileSize(contextDocument.size) }}</p>
              <p v-else class="muted">Sin documento de contexto.</p>
              <div v-if="contextDocument" class="association-row">
                <button type="button" class="button secondary" :disabled="contextBusy" @click="downloadTeacherContext">Descargar contexto</button>
                <button type="button" class="button secondary" :disabled="contextBusy" @click="removeTeacherContext">Retirar contexto</button>
              </div>
              <label>Documento de contexto
                <input :key="contextInputVersion" class="teacher-context-file" type="file" accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document" :disabled="contextBusy" @change="selectContextFile" />
              </label>
              <button type="button" class="button secondary" :disabled="contextBusy || !selectedContextFile" @click="saveTeacherContext">
                {{ contextBusy ? 'Guardando…' : contextDocument ? 'Reemplazar contexto' : 'Guardar contexto' }}
              </button>
            </template>
          </section>

          <section class="modal-section">
            <div>
              <h3>Resultados de aprendizaje</h3>
              <p class="muted">Escribe un resultado por línea para establecer qué se evaluará.</p>
            </div>
            <label>Resultados — uno por línea
              <textarea
                v-model="outcomes[selectedActivity.id]"
                rows="6"
                :maxlength="MAX_LEARNING_OUTCOMES_TEXT_LENGTH"
                required
              />
              <small class="muted">
                Hasta {{ MAX_LEARNING_OUTCOMES }} resultados y {{ MAX_LEARNING_OUTCOME_LENGTH }} caracteres por resultado.
              </small>
            </label>
            <button class="button secondary" type="button" @click="saveOutcomes(selectedActivity.id)">
              Guardar resultados
            </button>
          </section>

          <section v-if="selectedActivity.agentInstructions" class="modal-section">
            <div>
              <h3>Instrucciones para el agente</h3>
              <p class="muted">Indicaciones definidas al crear la actividad para orientar el análisis de IA.</p>
            </div>
            <p class="agent-instructions-copy">{{ selectedActivity.agentInstructions }}</p>
          </section>

          <section class="modal-section">
            <div>
              <h3>Rúbrica de evaluación</h3>
              <p class="muted">Selecciona la rúbrica cuyos criterios se utilizarán para evaluar las entregas.</p>
            </div>
            <div class="association-row">
              <label>Rúbrica asociada
                <select v-model="selectedRubrics[selectedActivity.id]">
                  <option :value="undefined">Selecciona una rúbrica</option>
                  <option
                    v-for="rubric in rubrics"
                    :key="rubric.id"
                    :value="rubric.id"
                    :disabled="(rubric.activityId != null && rubric.activityId !== selectedActivity.id) || (rubric.criteria.some((criterion) => criterion.maxPoints != null) && rubric.activityId !== selectedActivity.id)"
                  >
                    {{ rubric.name }}{{ rubric.activityId != null && rubric.activityId !== selectedActivity.id ? ' — asociada a otra actividad' : '' }}
                  </option>
                </select>
              </label>
              <button
                class="button secondary"
                type="button"
                :disabled="!selectedRubrics[selectedActivity.id]"
                @click="associateRubric(selectedActivity.id)"
              >
                Asociar
              </button>
            </div>
          </section>

          <div class="modal-actions">
            <button
              class="button danger modal-danger-action"
              type="button"
              @click="requestActivityDeletion(selectedActivity.id)"
            >
              Eliminar actividad
            </button>
            <button
              v-if="!selectedActivity.published"
              class="button primary"
              type="button"
              :disabled="!selectedActivity.rubric"
              @click="publishActivity(selectedActivity.id)"
            >
              Publicar actividad
            </button>
            <button class="button secondary" type="button" @click="returnToClassDashboard">Volver a la clase</button>
            <RouterLink class="button primary" :to="`/teacher/activities/${selectedActivity.id}/submissions`">
              Ver entregas
            </RouterLink>
          </div>
        </div>
      </section>
    </div>

    <div
      v-if="activeModal === 'delete-activity' && selectedActivity"
      class="modal-backdrop"
      @click.self="cancelActivityDeletion"
    >
      <section
        class="modal-dialog confirmation-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="delete-activity-title"
        aria-describedby="delete-activity-description"
      >
        <header class="modal-header">
          <div>
            <span class="eyebrow">Acción irreversible</span>
            <h2 id="delete-activity-title">Eliminar actividad</h2>
          </div>
          <button
            class="modal-close"
            type="button"
            aria-label="Cancelar eliminación"
            :disabled="deletingActivity"
            @click="cancelActivityDeletion"
          >×</button>
        </header>
        <div class="modal-body">
          <p id="delete-activity-description">
            ¿Deseas eliminar <strong>“{{ selectedActivity.title }}”</strong> de
            <strong>{{ selectedActivity.academicClass?.name }}</strong>?
          </p>
          <p class="alert warning">
            Solo se puede eliminar si ningún estudiante ha registrado avances o entregas.
            La rúbrica asociada no se eliminará y podrá reutilizarse.
          </p>
          <p v-if="error" class="alert error" role="alert">{{ error }}</p>
          <div class="modal-actions">
            <button
              class="button secondary"
              type="button"
              :disabled="deletingActivity"
              @click="cancelActivityDeletion"
            >Cancelar</button>
            <button
              class="button danger"
              type="button"
              :disabled="deletingActivity"
              @click="deleteActivity"
            >
              {{ deletingActivity ? 'Eliminando…' : 'Sí, eliminar actividad' }}
            </button>
          </div>
        </div>
      </section>
    </div>
  </main>
</template>
