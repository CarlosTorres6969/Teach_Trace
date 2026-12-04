<script setup lang="ts">
import {
  ArrowLeftIcon,
  CircleCheckIcon,
  ClipboardCheckIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FileDownIcon,
  LoaderCircleIcon,
  MegaphoneIcon,
  SaveIcon,
  SparklesIcon,
} from '@lucide/vue';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { api, apiBlob } from '../api';
import PageLoader from '../components/PageLoader.vue';

type SubmissionSummary = {
  id: number;
  student: { name: string; email: string };
  status: string;
  evaluationStatus: string;
  manualReviewRequired: boolean;
  submittedAt: string;
};

type ValuationItem = {
  id: number;
  criterion: string;
  dimension: string;
  aiValue: number | null;
  aiExplanation: string;
  teacherValue: number | null;
  teacherComment: string;
  confirmed: boolean;
  maxPoints?: number | null;
};

type ConversationMessage = {
  id: number;
  role: 'student' | 'ai';
  content: string;
  sequence: number;
  createdAt: string;
};

type LearningOutcomeAssessment = {
  learningOutcome: string;
  score: number | null;
  explanation: string;
  evidence: string[];
};

type PromptPurpose =
  | 'exploration'
  | 'generation'
  | 'drafting'
  | 'correction'
  | 'verification'
  | 'refinement'
  | 'other';

type PromptDimension = 'relevance' | 'clarity' | 'refinement' | 'verification' | 'criticalThinking';

type PromptAssessment = {
  scorePercentage: number | null;
  summary: string;
  dimensions: Record<PromptDimension, number | null>;
  dimensionExplanations?: Partial<Record<PromptDimension, string>>;
  prompts: Array<{
    sequence: number;
    content: string;
    purpose: PromptPurpose;
    score: number | null;
    explanation: string;
  }>;
};

type SubmissionDetail = SubmissionSummary & {
  activity: { id: number; title: string };
  productText: string;
  productUrl: string;
  fileName: string | null;
  feedback: string;
  aiStrengths: string;
  aiImprovements: string;
  aiComparison: string;
  aiUnderstandingScore: number | null;
  aiUnderstandingExplanation: string;
  aiLearningOutcomeAssessments: LearningOutcomeAssessment[];
  aiPromptAssessment: PromptAssessment | null;
  aiSuggestedGradePercentage: number | null;
  teacherGradePercentage: number | null;
  publishedGradePercentage?: number | null;
  aiAnalyzedAt: string | null;
  valuations: ValuationItem[];
  aiConversation: null | { messages: ConversationMessage[] };
  logbook: null | Record<string, string>;
  aiDeclaration: null | {
    toolName: string;
    usageLevel: number;
    detectedUsageLevel: number | null;
    usageDiscrepancy: boolean;
    purpose: string;
    promptSummary: string;
  };
};

type EvaluationTab = 'summary' | 'criteria' | 'indicators' | 'prompts';

const LEVEL_LABELS: Record<number, string> = {
  1: 'Nivel 1 — Insuficiente',
  2: 'Nivel 2 — En desarrollo',
  3: 'Nivel 3 — Satisfactorio',
  4: 'Nivel 4 — Excelente',
};

const PROMPT_PURPOSE_LABELS: Record<PromptPurpose, string> = {
  exploration: 'Exploración inicial',
  generation: 'Generación de ideas',
  drafting: 'Redacción',
  correction: 'Corrección',
  verification: 'Verificación',
  refinement: 'Refinamiento',
  other: 'Otro propósito',
};

const PROMPT_DIMENSION_LABELS: Array<{ key: PromptDimension; label: string }> = [
  { key: 'relevance', label: 'Pertinencia' },
  { key: 'clarity', label: 'Claridad' },
  { key: 'refinement', label: 'Refinamiento' },
  { key: 'verification', label: 'Verificación' },
  { key: 'criticalThinking', label: 'Pensamiento crítico' },
];

const AI_USAGE_LABELS: Record<number, string> = {
  1: 'Autor propio',
  2: 'Uso mínimo',
  3: 'Hecho por IA',
};

const route = useRoute();
const activityId = Number(route.params.id);
const submissions = ref<SubmissionSummary[]>([]);
const selected = ref<SubmissionDetail | null>(null);
const evaluationTab = ref<EvaluationTab>('summary');
const error = ref('');
const message = ref('');
const valuationMessage = ref('');
const loading = ref(true);
const detailLoading = ref(false);

// Estado de edición de valoraciones
const editingValues = ref<Record<number, { teacherValue: number; teacherComment: string }>>({});
const savingValuation = ref<Record<number, boolean>>({});
const editingPublishedGrade = ref(false);
const valuationSavePending = computed(() => Object.values(savingValuation.value).some(Boolean));
const selectedSubmissionIndex = computed(() =>
  submissions.value.findIndex((submission) => submission.id === selected.value?.id),
);
const nextSubmission = computed(() =>
  submissions.value[selectedSubmissionIndex.value + 1] ?? null,
);
const missingAnalysisItems = computed(() => {
  if (!selected.value?.aiAnalyzedAt) return [];
  const items: Array<{ label: string; explanation: string }> = [];
  selected.value.valuations
    .filter((valuation) => valuation.aiValue === null)
    .forEach((valuation) => items.push({
      label: `${valuation.dimension} · ${valuation.criterion}`,
      explanation: valuation.aiExplanation || 'Faltó evidencia verificable para asignar un nivel.',
    }));
  selected.value.aiLearningOutcomeAssessments
    .filter((assessment) => assessment.score === null)
    .forEach((assessment) => items.push({
      label: assessment.learningOutcome,
      explanation: assessment.explanation || 'Faltó evidencia de la conversación o del producto para determinar este resultado.',
    }));
  if (selected.value.aiPromptAssessment) {
    PROMPT_DIMENSION_LABELS
      .filter((dimension) => selected.value!.aiPromptAssessment!.dimensions[dimension.key] === null)
      .forEach((dimension) => items.push({
        label: `Prompts · ${dimension.label}`,
        explanation: selected.value!.aiPromptAssessment!.dimensionExplanations?.[dimension.key] ||
          'No se encontró evidencia suficiente en los prompts para valorar esta dimensión.',
      }));
  }
  return items;
});
const publishedGradeDraft = ref<number | string>('');
const savingPublishedGrade = ref(false);
const validPublishedGrade = computed(() => {
  const value = publishedGradeDraft.value;
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100 &&
    Math.abs(value * 100 - Math.round(value * 100)) < 0.000001;
});
const closingEvaluation = ref(false);
const savingFeedback = ref(false);
const feedbackDraft = ref('');
const startingEvaluation = ref(false);
const startingAiEvaluation = ref(false);
let valuationMessageTimer: ReturnType<typeof setTimeout> | null = null;

function resetValuationDrafts() {
  editingValues.value = {};
  for (const valuation of selected.value?.valuations ?? []) {
    editingValues.value[valuation.id] = {
      teacherValue: valuation.teacherValue ?? 3,
      teacherComment: valuation.teacherComment ?? '',
    };
  }
}

function togglePublishedGradeEditing() {
  if (selected.value?.status !== 'evaluated' || valuationSavePending.value) return;
  resetValuationDrafts();
  editingPublishedGrade.value = !editingPublishedGrade.value;
}

function showValuationMessage(messageText: string) {
  valuationMessage.value = messageText;
  if (valuationMessageTimer) clearTimeout(valuationMessageTimer);
  valuationMessageTimer = setTimeout(() => {
    valuationMessage.value = '';
    valuationMessageTimer = null;
  }, 3500);
}

async function load() {
  try {
    submissions.value = await api(`/teacher/activities/${activityId}/submissions`);
    if (selected.value && submissions.value.some((item) => item.id === selected.value?.id)) return;
    selected.value = null;
    if (submissions.value.length) await openSubmission(submissions.value[0].id, true);
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'No se pudieron cargar las entregas';
  } finally {
    loading.value = false;
  }
}

async function openSubmission(id: number, preserveMessage = false) {
  if (detailLoading.value) return;
  detailLoading.value = true;
  error.value = '';
  if (!preserveMessage) message.value = '';
  try {
    const detail = await api<SubmissionDetail>(`/teacher/submissions/${id}`);
    const orderedConversationMessages = Array.isArray(detail.aiConversation?.messages)
      ? [...detail.aiConversation.messages].sort((left, right) => left.sequence - right.sequence)
      : [];
    const normalizedPromptAssessment = detail.aiPromptAssessment
      ? {
          ...detail.aiPromptAssessment,
          dimensions: {
            relevance: detail.aiPromptAssessment.dimensions?.relevance ?? null,
            clarity: detail.aiPromptAssessment.dimensions?.clarity ?? null,
            refinement: detail.aiPromptAssessment.dimensions?.refinement ?? null,
            verification: detail.aiPromptAssessment.dimensions?.verification ?? null,
            criticalThinking: detail.aiPromptAssessment.dimensions?.criticalThinking ?? null,
          },
          dimensionExplanations: {
            relevance: detail.aiPromptAssessment.dimensionExplanations?.relevance || 'Este análisis anterior no guardó una justificación por dimensión. Vuelve a analizar la entrega para generarla.',
            clarity: detail.aiPromptAssessment.dimensionExplanations?.clarity || 'Este análisis anterior no guardó una justificación por dimensión. Vuelve a analizar la entrega para generarla.',
            refinement: detail.aiPromptAssessment.dimensionExplanations?.refinement || 'Este análisis anterior no guardó una justificación por dimensión. Vuelve a analizar la entrega para generarla.',
            verification: detail.aiPromptAssessment.dimensionExplanations?.verification || 'Este análisis anterior no guardó una justificación por dimensión. Vuelve a analizar la entrega para generarla.',
            criticalThinking: detail.aiPromptAssessment.dimensionExplanations?.criticalThinking || 'Este análisis anterior no guardó una justificación por dimensión. Vuelve a analizar la entrega para generarla.',
          },
          prompts: Array.isArray(detail.aiPromptAssessment.prompts)
            ? [...detail.aiPromptAssessment.prompts]
                .sort((left, right) => left.sequence - right.sequence)
                .map((prompt) => ({
                  ...prompt,
                  content: prompt.content || orderedConversationMessages.find(
                    (message) => message.role === 'student' && message.sequence === prompt.sequence,
                  )?.content || '',
                }))
            : [],
        }
      : null;
    selected.value = {
      ...detail,
      valuations: Array.isArray(detail.valuations) ? detail.valuations : [],
      aiUnderstandingScore: detail.aiUnderstandingScore ?? null,
      aiUnderstandingExplanation: detail.aiUnderstandingExplanation ?? '',
      aiLearningOutcomeAssessments: Array.isArray(detail.aiLearningOutcomeAssessments)
        ? detail.aiLearningOutcomeAssessments
        : [],
      aiPromptAssessment: normalizedPromptAssessment,
      aiSuggestedGradePercentage: detail.aiSuggestedGradePercentage ?? null,
      teacherGradePercentage: detail.teacherGradePercentage ?? null,
      aiConversation: detail.aiConversation
        ? {
            ...detail.aiConversation,
            messages: orderedConversationMessages,
          }
        : null,
    };
    evaluationTab.value = 'summary';
    feedbackDraft.value = detail.feedback ?? '';
    publishedGradeDraft.value = detail.teacherGradePercentage ?? '';
    editingPublishedGrade.value = false;
    resetValuationDrafts();
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'No se pudo abrir la entrega';
  } finally {
    detailLoading.value = false;
  }
}

async function openNextSubmission() {
  if (nextSubmission.value && !detailLoading.value) {
    await openSubmission(nextSubmission.value.id);
  }
}

function usageLabel(level: number | null | undefined) {
  return level == null ? 'No determinable' : AI_USAGE_LABELS[level] ?? 'No determinable';
}

async function startManualEvaluation() {
  if (startingEvaluation.value) return;
  startingEvaluation.value = true;
  error.value = '';
  try {
    await api(`/teacher/activities/${activityId}/evaluation`, { method: 'POST' });
    message.value = 'Evaluación manual iniciada.';
    await load();
    if (submissions.value.length) await openSubmission(submissions.value[0].id, true);
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'No se pudo iniciar la evaluación manual';
  } finally {
    startingEvaluation.value = false;
  }
}

async function runAiEvaluation() {
  if (startingAiEvaluation.value || startingEvaluation.value) return;
  startingAiEvaluation.value = true;
  error.value = '';
  try {
    const result = await api<{
      implemented: boolean;
      processed: number;
      analyzed: number;
      failed: number;
      pendingManualReview: number;
      reason?: string;
    }>(`/entregas/actividad/${activityId}/evaluar`, { method: 'POST' });
    message.value = result.processed === 0
      ? 'No hay entregas pendientes de análisis.'
      : result.failed === 0
        ? `Análisis IA completado para ${result.analyzed} entrega(s). El docente debe confirmar las valoraciones.`
        : result.analyzed > 0
          ? `Análisis parcial: ${result.analyzed} entrega(s) analizadas y ${result.failed} pendientes de revisión o reintento. ${result.reason ?? ''}`.trim()
          : `La IA no pudo analizar ${result.failed} entrega(s): ${result.reason ?? 'requieren revisión manual o reintento'}.`;
    await load();
    if (submissions.value.length) {
      await openSubmission(selected.value?.id ?? submissions.value[0].id, true);
    }
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'No se pudo ejecutar el análisis IA';
  } finally {
    startingAiEvaluation.value = false;
  }
}

async function saveFeedback() {
  if (!selected.value || savingFeedback.value) return;
  savingFeedback.value = true;
  error.value = '';
  try {
    await api(`/teacher/submissions/${selected.value.id}/feedback`, {
      method: 'PUT',
      body: JSON.stringify({ feedback: feedbackDraft.value }),
    });
    selected.value.feedback = feedbackDraft.value.trim();
    message.value = 'Retroalimentación general guardada.';
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'No se pudo guardar la retroalimentación';
  } finally {
    savingFeedback.value = false;
  }
}

async function downloadConversation() {
  if (!selected.value?.aiConversation?.messages.length) return;
  try {
    const blob = await apiBlob(`/teacher/submissions/${selected.value.id}/ai-conversation/export`);
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `conversacion-ia-${selected.value.id}.txt`;
    anchor.click();
    URL.revokeObjectURL(url);
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'No se pudo exportar la conversación';
  }
}

function promptDimensionWidth(score: number | null): string {
  return score === null ? '0%' : `${(score / 4) * 100}%`;
}

async function saveValuation(valuationId: number) {
  if (!selected.value || savingValuation.value[valuationId]) return;
  if (selected.value.status === 'evaluated' && !editingPublishedGrade.value) return;
  const submissionId = selected.value.id;
  savingValuation.value[valuationId] = true;
  error.value = '';
  try {
    const edit = editingValues.value[valuationId];
    const updated = await api<ValuationItem>(
      `/teacher/submissions/${submissionId}/valuations/${valuationId}`,
      {
        method: 'PUT',
        body: JSON.stringify({
          teacherValue: edit.teacherValue,
          teacherComment: edit.teacherComment,
        }),
      },
    );
    // Mantener el panel y el scroll: actualizar solo el criterio confirmado.
    if (selected.value?.id !== submissionId) return;
    const idx = selected.value.valuations.findIndex((v) => v.id === valuationId);
    if (idx >= 0) {
      Object.assign(selected.value.valuations[idx], updated);
      editingValues.value[valuationId] = {
        teacherValue: updated.teacherValue ?? edit.teacherValue,
        teacherComment: updated.teacherComment ?? '',
      };
    }
    selected.value.teacherGradePercentage = selected.value.publishedGradePercentage ?? percentageFromConfirmedValuations(
      selected.value.valuations,
    );
    if (!savingPublishedGrade.value) publishedGradeDraft.value = selected.value.teacherGradePercentage ?? '';
    showValuationMessage(selected.value.status === 'evaluated'
      ? `Nota publicada actualizada. Criterio "${updated.criterion}" guardado.`
      : `Criterio "${updated.criterion}" guardado.`);
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'No se pudo guardar la valoración';
  } finally {
    savingValuation.value[valuationId] = false;
  }
}

function percentageFromConfirmedValuations(valuations: ValuationItem[]): number | null {
  const levels = valuations.map((valuation) =>
    valuation.confirmed ? valuation.teacherValue : null,
  );
  if (
    !levels.length ||
    levels.some((level) =>
      level === null || !Number.isInteger(level) || level < 1 || level > 4,
    )
  ) {
    return null;
  }

  const weighted = valuations.some((valuation) => valuation.maxPoints != null);
  const weights = valuations.map((valuation) => weighted ? valuation.maxPoints ?? 0 : 100 / valuations.length);
  if (weighted && (weights.some((weight) => weight <= 0) || Math.abs(weights.reduce((sum, weight) => sum + weight, 0) - 100) > 0.000001)) return null;
  return Math.round((levels as number[]).reduce((sum, level, index) => sum + ((level - 1) / 3) * weights[index], 0) * 100) / 100;
}

async function savePublishedGrade() {
  const submission = selected.value;
  if (!submission || submission.status !== 'evaluated' || !validPublishedGrade.value || savingPublishedGrade.value || valuationSavePending.value) return;
  const gradePercentage = publishedGradeDraft.value as number;
  savingPublishedGrade.value = true;
  error.value = '';
  try {
    const updated = await api<{ submissionId: number; gradePercentage: number }>(
      `/teacher/submissions/${submission.id}/published-grade`,
      { method: 'PUT', body: JSON.stringify({ gradePercentage }) },
    );
    if (selected.value?.id !== submission.id) return;
    selected.value.teacherGradePercentage = updated.gradePercentage;
    selected.value.publishedGradePercentage = updated.gradePercentage;
    publishedGradeDraft.value = updated.gradePercentage;
    showValuationMessage('Nota publicada actualizada.');
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'No se pudo guardar la nota';
  } finally {
    savingPublishedGrade.value = false;
  }
}

async function closeEvaluation() {
  if (!selected.value || closingEvaluation.value) return;
  closingEvaluation.value = true;
  error.value = '';
  try {
    await api(`/teacher/submissions/${selected.value.id}/close`, { method: 'PUT' });
    message.value = 'Evaluación publicada. El estudiante recibirá una notificación.';
    selected.value.status = 'evaluated';
    await load();
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'No se pudo cerrar la evaluación';
  } finally {
    closingEvaluation.value = false;
  }
}

async function downloadFile() {
  if (!selected.value?.fileName) return;
  try {
    const download = await api<{ url: string | null }>(
      `/teacher/submissions/${selected.value.id}/file-download`,
    );
    if (download.url) {
      const anchor = document.createElement('a');
      anchor.href = download.url;
      anchor.rel = 'noreferrer';
      anchor.referrerPolicy = 'no-referrer';
      anchor.click();
      return;
    }
    const blob = await apiBlob(`/teacher/submissions/${selected.value.id}/file`);
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = selected.value.fileName;
    anchor.click();
    URL.revokeObjectURL(url);
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'No se pudo descargar el archivo';
  }
}

const allConfirmed = () =>
  (selected.value?.valuations?.length ?? 0) > 0 &&
  (selected.value?.valuations?.every((v) => v.confirmed) ?? false);

onMounted(load);
onBeforeUnmount(() => {
  if (valuationMessageTimer) clearTimeout(valuationMessageTimer);
});
</script>

<template>
  <main class="page teacher-submissions-page">
    <nav class="teacher-submissions-nav" aria-label="Navegación de entregas">
      <RouterLink to="/teacher" class="back-link">
        <ArrowLeftIcon class="ui-icon" aria-hidden="true" />
        Panel docente
      </RouterLink>
      <RouterLink
        :to="{ path: '/teacher', query: { section: 'activities' } }"
        class="button secondary"
      >
        <ArrowLeftIcon class="ui-icon" aria-hidden="true" />
        Regresar a actividades
      </RouterLink>
    </nav>
    <section class="page-heading compact">
      <div>
        <span class="eyebrow">Centro de evaluación docente · {{ selected?.activity.title ?? 'Evidencias' }}</span>
        <h1>{{ selected?.student.name ?? 'Productos entregados' }}</h1>
        <p v-if="selected">Evaluación individual · {{ submissions.length }} entrega(s) registradas · {{ selected.student.email }}</p>
      </div>
      <div class="page-heading-actions">
        <button class="button secondary" type="button" :disabled="startingAiEvaluation || startingEvaluation" @click="runAiEvaluation">
          <LoaderCircleIcon v-if="startingAiEvaluation" class="ui-icon icon-spin" aria-hidden="true" />
          <SparklesIcon v-else class="ui-icon" aria-hidden="true" />
          {{ startingAiEvaluation ? 'Analizando…' : 'Analizar con IA' }}
        </button>
        <button class="button primary" type="button" :disabled="startingEvaluation || startingAiEvaluation" @click="startManualEvaluation">
          <LoaderCircleIcon v-if="startingEvaluation" class="ui-icon icon-spin" aria-hidden="true" />
          <ClipboardCheckIcon v-else class="ui-icon" aria-hidden="true" />
          {{ startingEvaluation ? 'Iniciando…' : 'Iniciar evaluación manual' }}
        </button>
      </div>
    </section>

    <p v-if="error" class="alert error">{{ error }}</p>
    <p v-if="message" class="alert success">{{ message }}</p>
    <p
      v-if="valuationMessage"
      class="alert success valuation-save-toast"
      role="status"
      aria-live="polite"
    >{{ valuationMessage }}</p>

    <PageLoader
      v-if="loading"
      label="Cargando entregas…"
      detail="Estamos consultando los productos enviados para esta actividad."
    />

    <section v-else class="teacher-evaluation-center">
      <PageLoader
        v-if="detailLoading"
        compact
        label="Abriendo la entrega…"
        detail="Estamos reuniendo las evidencias y el análisis para el docente."
      />

      <template v-else-if="selected">
        <div class="evaluation-student-toolbar">
          <details class="evaluation-submission-picker">
            <summary>Cambiar entrega · {{ submissions.length }}</summary>
            <div class="evaluation-submission-options">
              <button
                v-for="item in submissions"
                :key="item.id"
                type="button"
                :class="{ selected: selected.id === item.id }"
                :disabled="detailLoading"
                @click="openSubmission(item.id)"
              >
                <strong>{{ item.student.name }}</strong>
                <span>{{ item.student.email }}</span>
                <small>{{ item.status === 'evaluated' ? 'Calificada' : 'Pendiente de evaluación' }}</small>
              </button>
            </div>
          </details>
          <button class="button secondary" type="button" :disabled="!nextSubmission || detailLoading" @click="openNextSubmission">
            Siguiente estudiante
          </button>
        </div>

        <div class="evaluation-outcome-banners" aria-label="Resumen de fortalezas y mejoras">
          <article class="evaluation-outcome-banner evaluation-outcome-banner--strengths">
            <h2>Qué hizo bien</h2>
            <p>{{ selected.aiStrengths || 'El análisis todavía no ha identificado fortalezas.' }}</p>
          </article>
          <article class="evaluation-outcome-banner evaluation-outcome-banner--improvements">
            <h2>Qué debe mejorar</h2>
            <p>{{ selected.aiImprovements || 'El análisis todavía no ha identificado mejoras específicas.' }}</p>
          </article>
        </div>

        <p v-if="selected.manualReviewRequired" class="alert warning evaluation-review-alert">
          La IA no pudo completar una valoración confiable. Revisa las evidencias y completa la evaluación manualmente.
        </p>

        <div class="evaluation-dashboard-grid">
          <aside class="panel evaluation-summary-panel" aria-label="Resumen y alertas">
            <h2>Resumen y alertas</h2>
            <article class="evaluation-prompt-summary">
              <span>Calidad de prompts</span>
              <strong>{{ selected.aiPromptAssessment?.scorePercentage == null ? '—' : `${selected.aiPromptAssessment.scorePercentage}%` }}</strong>
            </article>
            <article v-if="selected.aiDeclaration" class="evaluation-usage-summary" :class="{ 'has-discrepancy': selected.aiDeclaration.usageDiscrepancy }">
              <strong>{{ selected.aiDeclaration.usageDiscrepancy ? 'Discrepancia de IA' : 'Nivel de uso de IA' }}</strong>
              <span>Declarado · {{ usageLabel(selected.aiDeclaration.usageLevel) }}</span>
              <span>Detectado · {{ usageLabel(selected.aiDeclaration.detectedUsageLevel) }}</span>
              <small>{{ selected.aiComparison }}</small>
            </article>
            <section v-if="selected.aiAnalyzedAt" class="evaluation-missing-summary">
              <h3>Aspectos por determinar</h3>
              <p v-if="!missingAnalysisItems.length" class="muted">La IA pudo valorar los criterios y resultados con la evidencia disponible.</p>
              <ul v-else>
                <li v-for="item in missingAnalysisItems" :key="item.label">
                  <strong>{{ item.label }}</strong>
                  <span>{{ item.explanation }}</span>
                </li>
              </ul>
            </section>
            <p v-if="!selected.aiAnalyzedAt" class="muted">Ejecuta el análisis para ver la nota sugerida, las fortalezas y lo que falta.</p>
            <p class="evaluation-summary-disclaimer">El análisis de IA es una referencia; el docente decide y publica la nota final.</p>
          </aside>

          <section class="panel evaluation-decisions-panel">
            <header class="evaluation-decisions-heading">
              <div>
                <span class="eyebrow">Decisiones docentes</span>
                <h2>Evaluación de la entrega</h2>
              </div>
              <span class="status" :data-status="selected.status">{{ selected.status === 'evaluated' ? 'Publicada' : 'Pendiente' }}</span>
            </header>
            <nav class="evaluation-indicator-tabs" role="tablist" aria-label="Indicadores de evaluación">
              <button type="button" role="tab" :aria-selected="evaluationTab === 'summary'" :class="{ active: evaluationTab === 'summary' }" @click="evaluationTab = 'summary'">Resumen</button>
              <button type="button" role="tab" :aria-selected="evaluationTab === 'criteria'" :class="{ active: evaluationTab === 'criteria' }" @click="evaluationTab = 'criteria'">Criterios</button>
              <button type="button" role="tab" :aria-selected="evaluationTab === 'indicators'" :class="{ active: evaluationTab === 'indicators' }" @click="evaluationTab = 'indicators'">Resultados</button>
              <button type="button" role="tab" :aria-selected="evaluationTab === 'prompts'" :class="{ active: evaluationTab === 'prompts' }" @click="evaluationTab = 'prompts'">Prompts</button>
            </nav>

            <section v-if="evaluationTab === 'summary'" class="evaluation-tab-panel" role="tabpanel">
              <div class="evaluation-verdict-card">
                <div>
                  <span class="eyebrow">Veredicto orientativo de IA</span>
                  <h3>Sugerencia basada en la rúbrica</h3>
                  <p>{{ selected.aiAnalyzedAt ? 'Calculada a partir de los niveles sugeridos por criterio; revisa los aspectos que aparecen como no determinables.' : 'Aún no se ha analizado esta entrega.' }}</p>
                </div>
                <strong>{{ selected.aiSuggestedGradePercentage == null ? '—' : `${selected.aiSuggestedGradePercentage}%` }}</strong>
              </div>
              <div v-if="selected.aiUnderstandingExplanation" class="evaluation-understanding-summary">
                <h3>Comprensión del tema y propósito</h3>
                <div class="evaluation-understanding-score">
                  <strong>{{ selected.aiUnderstandingScore ?? 'No determinable' }}<small v-if="selected.aiUnderstandingScore !== null">/100</small></strong>
                  <div v-if="selected.aiUnderstandingScore !== null" class="understanding-meter" role="progressbar" aria-label="Comprensión estimada por IA" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="selected.aiUnderstandingScore">
                    <span :style="{ width: `${selected.aiUnderstandingScore}%` }" />
                  </div>
                </div>
                <p>{{ selected.aiUnderstandingExplanation }}</p>
              </div>
              <p v-if="!selected.aiAnalyzedAt" class="empty-inline">Todavía no hay análisis IA para esta entrega.</p>
            </section>

            <section v-else-if="evaluationTab === 'criteria'" class="evaluation-tab-panel" role="tabpanel">
              <div class="evaluation-tab-title">
                <div><h3>Criterios de la rúbrica</h3><p class="muted">Confirma o corrige cada nivel; la nota final permanece bajo tu control.</p></div>
                <button v-if="selected.status === 'evaluated'" class="button secondary" type="button" :aria-pressed="editingPublishedGrade" :disabled="valuationSavePending" @click="togglePublishedGradeEditing">
                  {{ editingPublishedGrade ? 'Terminar edición' : 'Editar nota publicada' }}
                </button>
              </div>
              <p v-if="editingPublishedGrade" class="alert warning">La evaluación seguirá publicada. Guarda cada corrección para actualizar la nota.</p>
              <div v-if="selected.valuations.length" class="valuation-grid evaluation-valuation-grid">
                <article v-for="val in selected.valuations" :key="val.id" class="valuation-editor" :class="{ 'valuation-editor--confirmed': val.confirmed }">
                  <div class="valuation-editor-header">
                    <div><span class="eyebrow">{{ val.dimension }}<template v-if="val.maxPoints != null"> · {{ val.maxPoints }} puntos</template></span><strong>{{ val.criterion }}</strong></div>
                    <span v-if="val.confirmed" class="status" data-status="evaluated">Confirmado</span>
                    <span v-else class="status">Pendiente</span>
                  </div>
                  <div class="valuation-ai-hint">Sugerencia IA: <strong>{{ val.aiValue === null ? 'No determinable' : LEVEL_LABELS[val.aiValue] }}</strong></div>
                  <p v-if="val.aiExplanation" class="valuation-ai-explanation">{{ val.aiExplanation }}</p>
                  <div class="valuation-editor-fields">
                    <label>Nivel docente
                      <select v-model.number="editingValues[val.id].teacherValue" :disabled="(selected.status === 'evaluated' && !editingPublishedGrade) || savingValuation[val.id]">
                        <option v-for="n in [1, 2, 3, 4]" :key="n" :value="n">{{ LEVEL_LABELS[n] }}</option>
                      </select>
                    </label>
                    <label>Comentario docente
                      <textarea v-model="editingValues[val.id].teacherComment" rows="2" maxlength="1000" :disabled="(selected.status === 'evaluated' && !editingPublishedGrade) || savingValuation[val.id]" placeholder="Opcional: explica tu decisión." />
                    </label>
                  </div>
                  <button v-if="selected.status !== 'evaluated' || editingPublishedGrade" class="button secondary" type="button" :disabled="savingValuation[val.id]" @click="saveValuation(val.id)">
                    <LoaderCircleIcon v-if="savingValuation[val.id]" class="ui-icon icon-spin" aria-hidden="true" />
                    <CircleCheckIcon v-else class="ui-icon" aria-hidden="true" />
                    {{ savingValuation[val.id] ? 'Guardando…' : selected.status === 'evaluated' ? 'Guardar corrección' : val.confirmed ? 'Actualizar criterio' : 'Confirmar criterio' }}
                  </button>
                </article>
              </div>
              <p v-else class="empty-inline">No hay criterios de rúbrica preparados para esta entrega.</p>
            </section>

            <section v-else-if="evaluationTab === 'indicators'" class="evaluation-tab-panel" role="tabpanel">
              <div class="evaluation-tab-title"><div><h3>Resultados de aprendizaje</h3><p class="muted">Evidencia conversacional del estudiante y producto final.</p></div></div>
              <div v-if="selected.aiLearningOutcomeAssessments.length" class="learning-outcome-list">
                <article v-for="assessment in selected.aiLearningOutcomeAssessments" :key="assessment.learningOutcome" class="learning-outcome-card">
                  <div class="learning-outcome-heading"><strong>{{ assessment.learningOutcome }}</strong><span>{{ assessment.score === null ? 'No determinable' : `${assessment.score}/100` }}</span></div>
                  <div class="learning-outcome-rationale"><strong>{{ assessment.score === null ? 'Qué faltó para determinarlo' : 'Por qué la IA asignó esta nota' }}</strong><p>{{ assessment.explanation }}</p></div>
                  <ul v-if="assessment.evidence.length"><li class="learning-outcome-evidence-label">Evidencia considerada</li><li v-for="item in assessment.evidence" :key="item">{{ item }}</li></ul>
                </article>
              </div>
              <p v-else class="empty-inline">La actividad no tiene resultados de aprendizaje asociados o aún no se analizaron.</p>
            </section>

            <section v-else class="evaluation-tab-panel" role="tabpanel">
              <div v-if="selected.aiPromptAssessment" class="prompt-assessment-review evaluation-prompt-assessment">
                <div class="prompt-assessment-heading"><div><span class="eyebrow">Resumen del proceso</span><h3>Valoración de prompts</h3></div><strong>{{ selected.aiPromptAssessment.scorePercentage === null ? 'No determinable' : `${selected.aiPromptAssessment.scorePercentage}%` }}</strong></div>
                <p>{{ selected.aiPromptAssessment.summary }}</p>
                <section class="prompt-dimension-chart" aria-label="Gráfico de notas y justificaciones por dimensión">
                  <div class="prompt-dimension-chart-heading"><div><h4>Indicadores de calidad</h4><p class="muted">Nota y evidencia que explica cada valoración.</p></div><span>Escala 1–4</span></div>
                  <ol class="prompt-dimension-list">
                    <li v-for="dimension in PROMPT_DIMENSION_LABELS" :key="dimension.key" class="prompt-dimension-item">
                      <div class="prompt-dimension-heading"><strong>{{ dimension.label }}</strong><span>{{ selected.aiPromptAssessment.dimensions[dimension.key] === null ? 'No determinable' : `${selected.aiPromptAssessment.dimensions[dimension.key]}/4` }}</span></div>
                      <div class="prompt-dimension-track" role="progressbar" :aria-label="`Nota de ${dimension.label}`" aria-valuemin="0" aria-valuemax="4" :aria-valuenow="selected.aiPromptAssessment.dimensions[dimension.key] ?? undefined" :aria-valuetext="selected.aiPromptAssessment.dimensions[dimension.key] === null ? 'No determinable' : `${selected.aiPromptAssessment.dimensions[dimension.key]} de 4`"><span :style="{ width: promptDimensionWidth(selected.aiPromptAssessment.dimensions[dimension.key]) }" /></div>
                      <p class="prompt-dimension-explanation">{{ selected.aiPromptAssessment.dimensionExplanations?.[dimension.key] || 'No se guardó una justificación para esta dimensión.' }}</p>
                    </li>
                  </ol>
                </section>
                <h4 class="ordered-prompt-list-title">Prompts individuales, en orden</h4>
                <ol class="ordered-prompt-list">
                  <li v-for="(prompt, index) in selected.aiPromptAssessment.prompts" :key="prompt.sequence">
                    <div class="ordered-prompt-heading"><span>Prompt {{ index + 1 }} · {{ PROMPT_PURPOSE_LABELS[prompt.purpose] }}</span><strong>{{ prompt.score === null ? 'No determinable' : `${prompt.score}/4` }}</strong></div>
                    <blockquote>{{ prompt.content }}</blockquote><p><strong>Por qué:</strong> {{ prompt.explanation }}</p>
                  </li>
                </ol>
              </div>
              <p v-else class="empty-inline">Todavía no hay una valoración de prompts para esta entrega.</p>
            </section>
          </section>

          <aside class="panel evaluation-evidence-panel" aria-label="Evidencias de la entrega">
            <h2>Evidencias</h2>
            <details class="evaluation-evidence-item">
              <summary><strong>Producto final</strong><span>Consultar entrega</span></summary>
              <div class="evaluation-evidence-content"><p class="evidence-text">{{ selected.productText || 'Sin contenido de texto.' }}</p>
                <a v-if="selected.productUrl" class="inline-icon-link" :href="selected.productUrl" target="_blank" rel="noopener">Abrir enlace <ExternalLinkIcon class="ui-icon" aria-hidden="true" /></a>
                <button v-if="selected.fileName" class="button secondary" type="button" @click="downloadFile"><DownloadIcon class="ui-icon" aria-hidden="true" />Descargar {{ selected.fileName }}</button>
              </div>
            </details>
            <details v-if="selected.aiDeclaration" class="evaluation-evidence-item">
              <summary><strong>Declaración de IA</strong><span>{{ usageLabel(selected.aiDeclaration.usageLevel) }}</span></summary>
              <dl class="evaluation-evidence-content"><dt>Herramienta</dt><dd>{{ selected.aiDeclaration.toolName }}</dd><dt>Nivel declarado</dt><dd>{{ usageLabel(selected.aiDeclaration.usageLevel) }}</dd><dt>Nivel detectado</dt><dd>{{ usageLabel(selected.aiDeclaration.detectedUsageLevel) }}</dd><dt>Propósito</dt><dd>{{ selected.aiDeclaration.purpose || 'No aplica o no fue declarado.' }}</dd><dt>Resumen de prompts</dt><dd>{{ selected.aiDeclaration.promptSummary }}</dd></dl>
            </details>
            <details v-if="selected.logbook" class="evaluation-evidence-item">
              <summary><strong>Bitácora</strong><span>Ideas y decisiones</span></summary>
              <dl class="evaluation-evidence-content"><dt>Ideas iniciales</dt><dd>{{ selected.logbook.initialIdeas }}</dd><dt>Validaciones y decisiones</dt><dd>{{ selected.logbook.validationsAndDecisions }}</dd><dt>Reflexión final</dt><dd>{{ selected.logbook.finalReflection }}</dd></dl>
            </details>
            <details v-if="selected.aiConversation?.messages.length" class="evaluation-evidence-item conversation-accordion">
              <summary class="conversation-accordion-summary"><span><strong>Conversación con IA</strong><small>{{ selected.aiConversation.messages.length }} mensajes registrados</small></span><span class="conversation-accordion-indicator" aria-hidden="true">+</span></summary>
              <div class="conversation-accordion-content"><div class="valuation-panel-header"><p class="muted">Mensajes ordenados cronológicamente.</p><button class="button secondary" type="button" @click="downloadConversation"><FileDownIcon class="ui-icon" aria-hidden="true" />Exportar TXT</button></div><ol class="conversation-transcript"><li v-for="item in selected.aiConversation.messages" :key="item.id" :data-role="item.role"><strong>Mensaje {{ item.sequence + 1 }} · {{ item.role === 'student' ? 'Estudiante' : 'IA' }}</strong><p>{{ item.content }}</p></li></ol></div>
            </details>
            <button v-if="selected.aiPromptAssessment" class="evaluation-evidence-link" type="button" @click="evaluationTab = 'prompts'"><strong>Prompts destacados</strong><span>{{ selected.aiPromptAssessment.prompts.length }} mensajes del estudiante · Ver valoración</span></button>
          </aside>
        </div>

        <section class="panel evaluation-final-panel">
          <div class="evaluation-final-grade">
            <div><span class="eyebrow">Nota sugerida por IA</span><strong>{{ selected.aiSuggestedGradePercentage == null ? 'No determinable' : `${selected.aiSuggestedGradePercentage}%` }}</strong></div>
            <div><span class="eyebrow">Nota final del docente</span>
              <form v-if="selected.status === 'evaluated'" class="published-grade-form" @submit.prevent="savePublishedGrade"><label>Nota publicada (0–100)<input v-model.number="publishedGradeDraft" type="number" min="0" max="100" step="0.01" required :disabled="savingPublishedGrade || valuationSavePending" /></label><button class="button secondary" :disabled="savingPublishedGrade || valuationSavePending || !validPublishedGrade || publishedGradeDraft === selected.teacherGradePercentage">Guardar nota</button></form>
              <strong v-else>{{ selected.teacherGradePercentage == null ? 'Pendiente' : `${selected.teacherGradePercentage}%` }}</strong>
            </div>
          </div>
          <label class="evaluation-feedback-field">Retroalimentación al estudiante
            <textarea v-model="feedbackDraft" rows="4" maxlength="5000" :disabled="selected.status === 'evaluated'" placeholder="La IA propone un resumen coherente con los criterios; puedes editarlo antes de publicar." />
          </label>
          <div class="evaluation-final-actions">
            <p v-if="selected.status !== 'evaluated'" class="muted">La publicación requiere confirmar todos los criterios de la rúbrica.</p>
            <span v-else class="status" data-status="evaluated">Evaluación publicada</span>
            <button v-if="selected.status !== 'evaluated'" class="button secondary" type="button" :disabled="savingFeedback" @click="saveFeedback"><LoaderCircleIcon v-if="savingFeedback" class="ui-icon icon-spin" aria-hidden="true" /><SaveIcon v-else class="ui-icon" aria-hidden="true" />{{ savingFeedback ? 'Guardando…' : 'Guardar borrador' }}</button>
            <button v-if="selected.status !== 'evaluated'" class="button primary" type="button" :disabled="closingEvaluation || !allConfirmed()" @click="closeEvaluation"><LoaderCircleIcon v-if="closingEvaluation" class="ui-icon icon-spin" aria-hidden="true" /><MegaphoneIcon v-else class="ui-icon" aria-hidden="true" />{{ closingEvaluation ? 'Publicando…' : 'Publicar evaluación' }}</button>
          </div>
        </section>
      </template>

      <div v-else class="empty-state panel">No hay entregas registradas para esta actividad.</div>

    </section>
  </main>
</template>
