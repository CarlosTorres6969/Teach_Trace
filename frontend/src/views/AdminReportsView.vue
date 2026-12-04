<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ArrowLeftIcon, BarChart3Icon, ClipboardCheckIcon, Clock3Icon, DownloadIcon, FileSpreadsheetIcon, HandshakeIcon, RefreshCwIcon, ShieldCheckIcon, TrendingUpIcon } from '@lucide/vue';
import { api } from '../api';
import PageLoader from '../components/PageLoader.vue';
import { indicatorRows, metricValue, type PilotReport } from '../pilot-report';
import { exportPilotReport } from '../pilot-report-export';

const report = ref<PilotReport | null>(null);
const loading = ref(true);
const error = ref('');
const exportError = ref('');
const exporting = ref<'pdf' | 'xlsx' | null>(null);
const period = ref('');
const classId = ref('');
const activeTab = ref('indicators');
const evidenceSearch = ref('');
const evidencePage = ref(1);
const pageSize = 25;
let requestId = 0;
const tabs = [
  { id: 'indicators', label: 'Indicadores de resultados' },
  { id: 'evolution', label: 'Evolución por actividad' },
  { id: 'agreement', label: 'Concordancia IA–docente' },
  { id: 'evidence', label: 'Detalle de evidencias' },
];
const icons = [ClipboardCheckIcon, ShieldCheckIcon, Clock3Icon, HandshakeIcon, TrendingUpIcon];
const indicators = computed(() => report.value ? indicatorRows(report.value) : []);
const filteredEvidence = computed(() => {
  const search = evidenceSearch.value.toLocaleLowerCase().trim();
  return (report.value?.evidence ?? []).filter((item) => !search || `${item.student} ${item.activity} ${item.className}`.toLocaleLowerCase().includes(search));
});
const pages = computed(() => Math.max(1, Math.ceil(filteredEvidence.value.length / pageSize)));
const visibleEvidence = computed(() => filteredEvidence.value.slice((evidencePage.value - 1) * pageSize, evidencePage.value * pageSize));

async function load(resetClass = false) {
  if (resetClass) classId.value = '';
  const currentRequest = ++requestId;
  const query = new URLSearchParams();
  if (period.value) query.set('period', period.value);
  if (classId.value) query.set('classId', classId.value);
  loading.value = true;
  error.value = '';
  exportError.value = '';
  try {
    const result = await api<PilotReport>(`/admin/reports/pilot${query.size ? `?${query}` : ''}`);
    if (currentRequest !== requestId) return;
    report.value = result;
    evidencePage.value = 1;
  } catch (cause) {
    if (currentRequest === requestId) error.value = cause instanceof Error ? cause.message : 'No fue posible cargar el reporte';
  } finally {
    if (currentRequest === requestId) loading.value = false;
  }
}

async function download(format: 'pdf' | 'xlsx') {
  if (!report.value || loading.value || error.value || exporting.value) return;
  exporting.value = format;
  exportError.value = '';
  try { await exportPilotReport(report.value, format); }
  catch { exportError.value = 'No fue posible exportar el reporte. Inténtalo de nuevo.'; }
  finally { exporting.value = null; }
}

function delta(id: string) {
  if (!report.value || id === 'improvement') return null;
  const value = report.value.deltas[id as keyof PilotReport['deltas']];
  return value === null ? null : `${value > 0 ? '+' : ''}${metricValue(value)} ${id === 'feedback' ? 'días' : 'pp'}`;
}

function deltaIsPositive(id: string) {
  const value = report.value?.deltas[id as keyof PilotReport['deltas']];
  return typeof value === 'number' && (id === 'feedback' ? value < 0 : value > 0);
}

function date(value: string | null) {
  return value ? new Date(value).toLocaleString('es-HN') : 'Sin registrar';
}

onMounted(() => void load());
</script>

<template>
  <main class="page pilot-report-page">
    <RouterLink to="/admin" class="back-link inline-icon-link"><ArrowLeftIcon class="ui-icon" aria-hidden="true" /> Administración</RouterLink>
    <header class="pilot-report-hero">
      <div>
        <span class="eyebrow">Seguimiento académico · Administración</span>
        <h1>Reportes del piloto</h1>
        <p>Indicadores del uso de IA en el proceso de aprendizaje.</p>
      </div>
      <div class="pilot-report-actions">
        <button class="button secondary" :disabled="loading || !!error || !report || !!exporting" @click="download('pdf')"><DownloadIcon class="ui-icon" aria-hidden="true" /> {{ exporting === 'pdf' ? 'Exportando…' : 'Exportar PDF' }}</button>
        <button class="button secondary" :disabled="loading || !!error || !report || !!exporting" @click="download('xlsx')"><FileSpreadsheetIcon class="ui-icon" aria-hidden="true" /> {{ exporting === 'xlsx' ? 'Exportando…' : 'Exportar Excel' }}</button>
      </div>
    </header>

    <section class="pilot-report-filters" aria-label="Filtros del reporte">
      <div>
        <h2>Resultados del piloto</h2>
        <p class="muted">Datos registrados en TeachTrace. Los indicadores principales corresponden a la fase piloto.</p>
      </div>
      <label>Período
        <select v-model="period" :disabled="loading" @change="load(true)">
          <option value="">Todos los períodos</option>
          <option v-for="item in report?.options.periods ?? []" :key="item" :value="item">{{ item }}</option>
        </select>
      </label>
      <label>Clase
        <select v-model="classId" :disabled="loading" @change="load()">
          <option value="">Todas las clases</option>
          <option v-for="item in report?.options.classes ?? []" :key="item.id" :value="String(item.id)">{{ item.code }} · {{ item.name }} · {{ item.teacher }}</option>
        </select>
      </label>
      <button class="button secondary" :disabled="loading" @click="load()" aria-label="Actualizar reporte"><RefreshCwIcon class="ui-icon" aria-hidden="true" /></button>
    </section>

    <p v-if="exportError" class="alert error" role="alert">{{ exportError }}</p>
    <PageLoader v-if="loading" label="Calculando indicadores…" detail="Estamos consultando las evidencias y evaluaciones registradas." />
    <section v-else-if="error" class="panel empty-state" role="alert"><p>{{ error }}</p><button class="button secondary" @click="load()">Reintentar</button></section>
    <template v-else-if="report">
      <div class="pilot-report-meta"><span>{{ report.totals.activities }} actividades · {{ report.totals.pilotSubmissions }} entregas piloto · {{ report.totals.baselineSubmissions }} de línea base · {{ report.totals.published }} evaluaciones publicadas</span><time :datetime="report.generatedAt">Actualizado {{ date(report.generatedAt) }}</time></div>
      <div v-if="!report.totals.submissions" class="alert warning" role="status">Aún no hay entregas en este filtro. Los indicadores se completarán conforme se registren evidencias y evaluaciones.</div>

      <section class="pilot-metric-grid" aria-label="Indicadores principales">
        <article v-for="(item, index) in indicators" :key="item.id" class="pilot-metric-card">
          <div class="pilot-metric-top"><component :is="icons[index]" class="pilot-metric-icon" aria-hidden="true" /><span v-if="delta(item.id)" class="pilot-metric-delta" :class="{ improved: deltaIsPositive(item.id) }">{{ delta(item.id) }}</span></div>
          <strong :class="{ 'pilot-metric-empty': item.value === null }">{{ item.result }}</strong>
          <h3>{{ item.title }}</h3>
          <small v-if="item.id === 'concordance'">Kappa: {{ metricValue(report.metrics.concordance.kappa) }}</small>
          <small v-else-if="item.id === 'improvement'">{{ report.metrics.improvement.denominator }} pares comparables</small>
          <small v-else-if="item.id === 'feedback'">{{ report.metrics.feedback.denominator }} evaluaciones con fechas</small>
          <small v-else>{{ item.id === 'traceability' ? report.metrics.traceability.denominator : report.metrics.responsibleUse.denominator }} observaciones</small>
        </article>
      </section>
      <p class="pilot-baseline-note muted">Las variaciones se muestran solo con línea base comparable. Una coincidencia entre nivel declarado y detectado no acredita por sí sola un uso ético de IA.</p>

      <nav class="pilot-report-tabs" aria-label="Secciones del reporte">
        <button v-for="tab in tabs" :key="tab.id" type="button" :class="{ active: activeTab === tab.id }" :aria-current="activeTab === tab.id ? 'page' : undefined" @click="activeTab = tab.id">{{ tab.label }}</button>
      </nav>

      <section v-if="activeTab === 'indicators'" class="pilot-report-panel" aria-label="Indicadores de resultados">
        <div class="pilot-table-scroll"><table class="pilot-report-table indicators-table"><thead><tr><th>Resultados esperados</th><th>Indicador para medir</th><th>Resultado del piloto</th><th>Fuente de verificación</th></tr></thead>
          <tbody><tr v-for="(item, index) in indicators" :key="item.id">
            <th scope="row"><span class="pilot-result-title"><component :is="icons[index]" class="pilot-table-icon" aria-hidden="true" />{{ item.expected }}</span></th>
            <td>{{ item.formula }}</td>
            <td><strong class="pilot-table-value">{{ item.result }}</strong><div v-if="item.value !== null && ['traceability', 'responsibleUse', 'concordance'].includes(item.id)" class="pilot-meter" :aria-label="item.title" role="meter" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="item.value"><span :style="{ width: `${Math.max(0, Math.min(100, item.value))}%` }" /></div><small>{{ item.detail }}</small></td>
            <td>{{ item.source }}</td>
          </tr></tbody></table></div>
      </section>

      <section v-else-if="activeTab === 'evolution'" class="pilot-report-panel" aria-label="Evolución por actividad">
        <div class="pilot-panel-heading"><BarChart3Icon class="ui-icon" aria-hidden="true" /><div><h2>Notas y evidencias por actividad</h2><p class="muted">Promedio de notas publicadas de 0–100, ordenadas por fecha límite. Las notas corregidas por el docente prevalecen.</p></div></div>
        <div v-if="report.evolution.some((item) => item.averageGrade !== null)" class="pilot-evolution-chart" aria-label="Promedio publicado por actividad">
          <div v-for="item in report.evolution" :key="item.id" class="pilot-evolution-bar"><span>{{ item.title }}</span><div class="pilot-meter"><span v-if="item.averageGrade !== null" :style="{ width: `${item.averageGrade}%` }" /></div><strong>{{ metricValue(item.averageGrade, '%') }}</strong></div>
        </div>
        <div class="pilot-table-scroll"><table class="pilot-report-table"><thead><tr><th>Actividad / clase</th><th>Fase</th><th>Fecha límite</th><th>Entregas / publicadas</th><th>Nota media</th><th>Trazabilidad</th><th>Concordancia</th><th>Retroalimentación</th></tr></thead><tbody>
          <tr v-for="item in report.evolution" :key="item.id"><th scope="row">{{ item.title }}<small>{{ item.className }}</small></th><td>{{ item.phase === 'baseline' ? 'Línea base' : 'Piloto' }}</td><td>{{ item.dueDate }}</td><td>{{ item.submissions }} / {{ item.published }}</td><td>{{ metricValue(item.averageGrade, '%') }}</td><td>{{ metricValue(item.traceability, '%') }}</td><td>{{ metricValue(item.concordance, '%') }}</td><td>{{ metricValue(item.responseDays, ' días') }}</td></tr>
          <tr v-if="!report.evolution.length"><td colspan="8">Sin actividades publicadas en el filtro.</td></tr>
        </tbody></table></div>
      </section>

      <section v-else-if="activeTab === 'agreement'" class="pilot-report-panel" aria-label="Concordancia IA y docente">
        <div class="pilot-panel-heading"><HandshakeIcon class="ui-icon" aria-hidden="true" /><div><h2>Concordancia IA–docente</h2><p class="muted">Compara niveles por criterio del piloto, no la nota final editada de 0–100.</p></div></div>
        <div class="pilot-agreement-summary"><p><strong>{{ metricValue(report.metrics.concordance.value, '%') }}</strong> coincidencia exacta · {{ report.metrics.concordance.numerator }} de {{ report.metrics.concordance.denominator }} criterios</p><p><strong>{{ metricValue(report.metrics.concordance.kappa) }}</strong> Kappa de Cohen</p></div>
        <p v-if="report.metrics.concordance.kappa === null" class="muted">Kappa no se puede calcular sin criterios comparables o cuando todas las observaciones tienen el mismo nivel en ambas valoraciones.</p>
        <div class="pilot-table-scroll"><table class="pilot-report-table pilot-matrix"><caption>Filas: nivel de IA · Columnas: nivel del docente · Cada celda cuenta criterios</caption><thead><tr><th>IA / Docente</th><th v-for="n in 4" :key="n">Nivel {{ n }}</th></tr></thead><tbody><tr v-for="(row, index) in report.metrics.concordance.matrix" :key="index"><th scope="row">Nivel {{ index + 1 }}</th><td v-for="(count, col) in row" :key="col" :class="{ 'pilot-matrix-match': index === col }">{{ count }}</td></tr></tbody></table></div>
      </section>

      <section v-else class="pilot-report-panel" aria-label="Detalle de evidencias">
        <div class="pilot-panel-heading"><ClipboardCheckIcon class="ui-icon" aria-hidden="true" /><div><h2>Detalle de evidencias</h2><p class="muted">Estado de cada entrega del período y clase seleccionados. No incluye el contenido de archivos ni el contexto privado del docente.</p></div></div>
        <label class="pilot-evidence-search">Buscar estudiante, actividad o clase<input v-model="evidenceSearch" type="search" @input="evidencePage = 1" /></label>
        <div class="pilot-table-scroll"><table class="pilot-report-table"><thead><tr><th>Estudiante / actividad</th><th>Fase / estado</th><th>PDF</th><th>Bitácora</th><th>Conversación IA</th><th>Declaración</th><th>Nivel declarado / detectado</th><th>Nota publicada</th></tr></thead><tbody>
          <tr v-for="row in visibleEvidence" :key="row.submissionId"><th scope="row">{{ row.student }}<small>{{ row.activity }} · {{ row.classCode }} · Entrega #{{ row.submissionId }}</small></th><td>{{ row.phase === 'baseline' ? 'Línea base' : 'Piloto' }}<small>{{ row.status === 'evaluated' ? 'Publicada' : row.status === 'under_review' ? 'En revisión' : 'Entregada' }}</small></td><td>{{ row.hasFile ? 'Sí' : 'No' }}</td><td>{{ row.completeLogbook ? 'Completa' : 'Incompleta' }}</td><td>{{ row.completeConversation ? 'Completa' : 'Incompleta' }}</td><td>{{ row.hasDeclaration ? 'Completa' : 'Incompleta' }}</td><td>{{ row.declaredLevel ?? '—' }} / {{ row.detectedLevel ?? 'Sin analizar' }}</td><td>{{ metricValue(row.gradePercentage, '%') }}</td></tr>
          <tr v-if="!visibleEvidence.length"><td colspan="8">No se encontraron entregas.</td></tr>
        </tbody></table></div>
        <div class="pilot-pagination"><span>{{ filteredEvidence.length }} entregas · Página {{ evidencePage }} de {{ pages }}</span><button class="button secondary" :disabled="evidencePage <= 1" @click="evidencePage--">Anterior</button><button class="button secondary" :disabled="evidencePage >= pages" @click="evidencePage++">Siguiente</button></div>
      </section>

      <details class="pilot-methodology"><summary>Definiciones, fuentes y límites del reporte</summary><ol><li v-for="text in report.methodology" :key="text">{{ text }}</li></ol><p>PDF y Excel incluyen todas las entregas del filtro aplicado, independientemente de la búsqueda o página visible.</p></details>
    </template>
  </main>
</template>

<style scoped>
.pilot-report-page { max-width: 1560px; }
.pilot-report-hero { margin-top: 1rem; padding: 1.8rem 2rem; border-radius: 16px 16px 0 0; background: linear-gradient(115deg, #153d68, #0c2340); color: white; display: flex; align-items: center; justify-content: space-between; gap: 1.5rem; }
.pilot-report-hero h1 { font-family: 'DM Sans', sans-serif; font-size: clamp(1.8rem, 3vw, 2.5rem); }
.pilot-report-hero .eyebrow { color: #b5d5f5; }
.pilot-report-hero p { margin-bottom: 0; color: #d1e1f1; }
.pilot-report-actions { display: flex; gap: .6rem; flex-wrap: wrap; }
.pilot-report-actions .button { white-space: nowrap; background: #fff; color: #17385f; border-color: #fff; }
.pilot-report-filters { display: flex; gap: 1rem; align-items: end; flex-wrap: wrap; background: var(--paper); padding: 1.4rem 1.5rem; border: 1px solid var(--line); border-top: 0; border-radius: 0 0 16px 16px; }
.pilot-report-filters > div { flex: 1 1 320px; }
.pilot-report-filters h2 { font-family: 'DM Sans', sans-serif; font-size: 1.3rem; }
.pilot-report-filters p { margin-bottom: 0; max-width: 45rem; }
.pilot-report-filters label { flex: 0 1 240px; min-width: 170px; }
.pilot-report-filters select { max-width: 100%; }
.pilot-report-meta { display: flex; justify-content: space-between; flex-wrap: wrap; gap: .6rem; font-size: .8rem; color: var(--muted); margin: 1rem 0; }
.pilot-metric-grid { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: .8rem; }
.pilot-metric-card { border: 1px solid var(--line); border-radius: 12px; padding: 1.15rem; background: var(--paper); min-width: 0; box-shadow: 0 2px 8px #0c234006; }
.pilot-metric-top { display: flex; align-items: center; justify-content: space-between; gap: .3rem; min-height: 33px; margin-bottom: .8rem; }
.pilot-metric-icon { width: 31px; height: 31px; color: var(--green); }
.pilot-metric-delta { background: var(--canvas); color: var(--muted); border-radius: 18px; padding: .3rem .45rem; font-size: .72rem; font-weight: 700; white-space: nowrap; }
.pilot-metric-delta.improved { background: #e3f4e7; color: #236638; }
.pilot-metric-card > strong { display: block; font-size: clamp(1.3rem, 2.5vw, 2.1rem); line-height: 1.15; margin-bottom: .6rem; }
.pilot-metric-card > strong.pilot-metric-empty { color: var(--muted); font-size: 1.4rem; }
.pilot-metric-card h3 { font-size: .95rem; line-height: 1.4; margin-bottom: .55rem; }
.pilot-metric-card small, .pilot-report-table small { display: block; color: var(--muted); font-size: .76rem; margin-top: .3rem; font-weight: 400; }
.pilot-baseline-note { font-size: .79rem; margin: .8rem 0 1.3rem; }
.pilot-report-tabs { display: flex; overflow-x: auto; border-bottom: 1px solid var(--line); gap: 1.1rem; background: var(--paper); border-radius: 12px 12px 0 0; padding: 0 .8rem; }
.pilot-report-tabs button { border: 0; border-bottom: 3px solid transparent; background: transparent; padding: 1rem .6rem; white-space: nowrap; color: var(--muted); cursor: pointer; }
.pilot-report-tabs button.active { border-bottom-color: var(--green); font-weight: 700; color: var(--ink); }
.pilot-report-panel { border: 1px solid var(--line); background: var(--paper); border-radius: 0 0 12px 12px; overflow: hidden; }
.pilot-table-scroll { overflow-x: auto; }
.pilot-report-table { width: 100%; border-collapse: collapse; font-size: .86rem; }
.pilot-report-table th, .pilot-report-table td { padding: 1rem; text-align: left; border-bottom: 1px solid var(--line); vertical-align: top; line-height: 1.5; }
.pilot-report-table thead th { background: var(--green-light); color: var(--ink); font-size: .79rem; font-weight: 700; }
.pilot-report-table tbody tr:last-child > * { border-bottom: none; }
.indicators-table { table-layout: fixed; min-width: 860px; }
.indicators-table th:nth-child(1) { width: 25%; }.indicators-table th:nth-child(2) { width: 27%; }.indicators-table th:nth-child(3) { width: 26%; }
.pilot-result-title { display: flex; align-items: start; gap: .7rem; font-weight: 700; }
.pilot-table-icon { width: 32px; height: 32px; padding: 4px; flex-shrink: 0; background: var(--green-light); border-radius: 50%; color: var(--green); }
.pilot-table-value { font-size: 1.35rem; }
.pilot-meter { background: var(--line); height: 8px; border-radius: 6px; overflow: hidden; margin: .55rem 0; }
.pilot-meter > span { background: linear-gradient(90deg, #2d8c58, #66b55a); display: block; height: 100%; border-radius: inherit; }
.pilot-panel-heading { display: flex; gap: .8rem; padding: 1.3rem 1.3rem .5rem; }
.pilot-panel-heading > .ui-icon { width: 28px; height: 28px; flex-shrink: 0; color: var(--green); }
.pilot-panel-heading h2 { font-family: 'DM Sans', sans-serif; font-size: 1.2rem; }.pilot-panel-heading p { font-size: .85rem; }
.pilot-evolution-chart { padding: .5rem 1.3rem 1.5rem; display: grid; gap: .7rem; }
.pilot-evolution-bar { display: grid; grid-template-columns: minmax(140px, 1fr) 2fr 95px; align-items: center; gap: 1rem; font-size: .8rem; }.pilot-evolution-bar .pilot-meter > span { background: var(--green); }.pilot-evolution-bar strong { text-align: right; }
.pilot-agreement-summary { padding: 0 1.3rem; display: flex; flex-wrap: wrap; gap: 1rem 3rem; }.pilot-agreement-summary strong { font-size: 1.6rem; margin-right: .4rem; }.pilot-agreement-summary + p { padding: 0 1.3rem; font-size: .85rem; }
.pilot-matrix { max-width: 820px; margin: 0 auto 1rem; }.pilot-matrix caption { padding: 1rem; font-size: .8rem; color: var(--muted); }.pilot-matrix td, .pilot-matrix th { text-align: center; }.pilot-matrix-match { background: var(--green-light); font-weight: 700; }
.pilot-evidence-search { padding: .4rem 1.3rem 1rem; max-width: 500px; }
.pilot-pagination { display: flex; gap: .6rem; justify-content: end; align-items: center; padding: 1rem; flex-wrap: wrap; }.pilot-pagination span { margin-right: auto; font-size: .8rem; color: var(--muted); }
.pilot-methodology { margin: 1.3rem 0; padding: 1rem 1.3rem; border: 1px solid var(--line); background: var(--paper); border-radius: 12px; font-size: .83rem; color: var(--muted); }.pilot-methodology summary { cursor: pointer; font-weight: 700; color: var(--ink); }.pilot-methodology li { margin: .8rem 0; line-height: 1.6; }.pilot-methodology p { margin-bottom: 0; }
@media (max-width: 1100px) { .pilot-metric-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }.pilot-report-hero { align-items: start; flex-direction: column; } }
@media (max-width: 640px) { .pilot-report-hero { padding: 1.3rem; }.pilot-report-filters { padding: 1rem; }.pilot-report-filters label { flex: 1 1 100%; }.pilot-metric-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .6rem; }.pilot-metric-card { padding: .85rem; }.pilot-metric-card:last-child { grid-column: 1 / -1; }.pilot-report-tabs { gap: .3rem; }.pilot-evolution-bar { grid-template-columns: 1fr 80px; gap: .4rem; }.pilot-evolution-bar > span { grid-column: 1 / -1; } }
@media print { .pilot-report-actions, .pilot-report-filters, .pilot-report-tabs, .pilot-pagination, .back-link { display: none; }.pilot-report-page { max-width: none; }.pilot-report-hero { color: #000; background: #fff; }.pilot-metric-grid { grid-template-columns: repeat(5, 1fr); } }
</style>
