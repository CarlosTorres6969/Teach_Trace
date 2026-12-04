<script setup lang="ts">
import { computed } from 'vue';
import { PlusIcon, Trash2Icon } from '@lucide/vue';
export type ActivityRubricRow = { description: string; points: number | string };
const props = defineProps<{ modelValue: ActivityRubricRow[]; disabled?: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [rows: ActivityRubricRow[]] }>();
const total = computed(() => props.modelValue.reduce((sum, row) => sum + (Number(row.points) || 0), 0));
const totalCents = computed(() => props.modelValue.reduce((sum, row) => sum + Math.round((Number(row.points) || 0) * 100), 0));
const duplicateDescriptions = computed(() => {
  const descriptions = props.modelValue.map((row) => row.description.trim().toLowerCase()).filter(Boolean);
  return new Set(descriptions).size !== descriptions.length;
});
function update(index: number, field: 'description' | 'points', value: string) {
  emit('update:modelValue', props.modelValue.map((row, position) => position === index ? { ...row, [field]: field === 'points' && value !== '' ? Number(value) : value } : row));
}
</script>

<template>
  <section class="activity-rubric-editor" aria-label="Rúbrica de la actividad">
    <div class="class-activities-heading"><div><h3>Rúbrica de la actividad</h3><p class="muted">Describe qué evaluarás y distribuye 100 puntos entre las filas.</p></div>
      <button class="button secondary" type="button" :disabled="disabled || modelValue.length >= 20" @click="emit('update:modelValue', [...modelValue, { description: '', points: '' }])"><PlusIcon class="ui-icon" aria-hidden="true" />Agregar fila</button>
    </div>
    <div class="rubric-table-scroll"><table class="activity-rubric-table"><thead><tr><th scope="col">Descripción</th><th scope="col">Valoración (puntos)</th><th scope="col"><span class="sr-only">Acciones</span></th></tr></thead>
      <tbody><tr v-for="(row, index) in modelValue" :key="index">
        <td><textarea :value="row.description" :aria-label="`Descripción del criterio ${index + 1}`" rows="2" maxlength="500" required :disabled="disabled" placeholder="Ej. Explica la solución y justifica sus decisiones con evidencia." @input="update(index, 'description', ($event.target as HTMLTextAreaElement).value)" /></td>
        <td><input :value="row.points" :aria-label="`Valoración del criterio ${index + 1}`" type="number" min="0.01" max="100" step="0.01" required :disabled="disabled" @input="update(index, 'points', ($event.target as HTMLInputElement).value)" /></td>
        <td><button class="button secondary" type="button" :aria-label="`Eliminar criterio ${index + 1}`" :disabled="disabled || modelValue.length <= 1" @click="emit('update:modelValue', modelValue.filter((_, position) => position !== index))"><Trash2Icon class="ui-icon" aria-hidden="true" /></button></td>
      </tr></tbody>
      <tfoot><tr><th scope="row">Total</th><td colspan="2"><strong :class="totalCents === 10000 ? 'rubric-total-valid' : 'rubric-total-invalid'">{{ total.toFixed(2) }} / 100</strong></td></tr></tfoot>
    </table></div>
    <p class="muted" role="status" aria-live="polite">{{ totalCents === 10000 ? 'La rúbrica suma 100 puntos.' : totalCents < 10000 ? `Faltan ${((10000 - totalCents) / 100).toFixed(2)} puntos por distribuir.` : `La rúbrica excede el total por ${((totalCents - 10000) / 100).toFixed(2)} puntos.` }}</p>
    <p v-if="duplicateDescriptions" class="alert error" role="alert">Las descripciones deben ser diferentes; hay criterios repetidos.</p>
  </section>
</template>
