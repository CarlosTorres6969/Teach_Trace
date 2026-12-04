// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { reportFixture } from '../pilot-report.fixture';
import { exportPilotReport } from '../pilot-report-export';
import AdminReportsView from './AdminReportsView.vue';

vi.mock('../api', () => ({ api: vi.fn() }));
vi.mock('../pilot-report-export', () => ({ exportPilotReport: vi.fn().mockResolvedValue(undefined) }));
const mountView = () => mount(AdminReportsView, { global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } } });

describe('Reportes del administrador', () => {
  beforeEach(() => { vi.mocked(api).mockReset(); vi.mocked(api).mockResolvedValue(reportFixture()); vi.mocked(exportPilotReport).mockClear(); });

  it('muestra indicadores reales, muestras, las cuatro secciones y notas corregidas', async () => {
    const wrapper = mountView(); await flushPromises();
    expect(api).toHaveBeenCalledWith('/admin/reports/pilot');
    expect(wrapper.findAll('.pilot-metric-card')).toHaveLength(5);
    expect(wrapper.text()).toContain('100%');
    expect(wrapper.text()).toContain('1 de 1 entregas');
    expect(wrapper.text()).not.toContain('92.0%');
    const tabs = wrapper.findAll('.pilot-report-tabs button');
    await tabs[1].trigger('click');
    expect(wrapper.text()).toContain('90,48%');
    await tabs[2].trigger('click');
    expect(wrapper.findAll('.pilot-matrix tbody tr')).toHaveLength(4);
    expect(wrapper.text()).toContain('Kappa no se puede calcular');
    await tabs[3].trigger('click');
    expect(wrapper.text()).toContain('Estudiante de prueba');
    await wrapper.get('input[type="search"]').setValue('No existe');
    expect(wrapper.text()).toContain('No se encontraron entregas');
  });

  it('aplica período y clase a la consulta y exporta el filtro cargado', async () => {
    const wrapper = mountView(); await flushPromises();
    const selects = wrapper.findAll('select');
    await selects[0].setValue('2026-III'); await flushPromises();
    expect(api).toHaveBeenLastCalledWith('/admin/reports/pilot?period=2026-III');
    const filtered = reportFixture(); filtered.filters = { period: '2026-III', classId: 8 };
    vi.mocked(api).mockResolvedValueOnce(filtered);
    await selects[1].setValue('8'); await flushPromises();
    expect(api).toHaveBeenLastCalledWith('/admin/reports/pilot?period=2026-III&classId=8');
    await wrapper.findAll('.pilot-report-actions button')[1].trigger('click'); await flushPromises();
    expect(exportPilotReport).toHaveBeenCalledWith(filtered, 'xlsx');
    await wrapper.findAll('.pilot-report-actions button')[0].trigger('click'); await flushPromises();
    expect(exportPilotReport).toHaveBeenCalledWith(filtered, 'pdf');
    await selects[0].setValue(''); await flushPromises();
    expect((selects[1].element as HTMLSelectElement).value).toBe('');
    expect(api).toHaveBeenLastCalledWith('/admin/reports/pilot');
  });

  it('presenta ausencia de datos sin inventar porcentajes y permite recuperarse de errores', async () => {
    vi.mocked(api).mockRejectedValueOnce(new Error('No fue posible calcular el reporte'));
    const wrapper = mountView(); await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toContain('No fue posible calcular');
    expect(wrapper.findAll('.pilot-report-actions button').every((button) => button.attributes('disabled') !== undefined)).toBe(true);
    const empty = reportFixture();
    empty.totals = { activities: 0, submissions: 0, published: 0, pilotSubmissions: 0, baselineSubmissions: 0 };
    Object.values(empty.metrics).forEach((metric) => { metric.value = null; metric.denominator = 0; });
    empty.evolution = []; empty.evidence = [];
    vi.mocked(api).mockResolvedValueOnce(empty);
    await wrapper.findAll('button').find((button) => button.text() === 'Reintentar')!.trigger('click'); await flushPromises();
    expect(wrapper.text()).toContain('Aún no hay entregas');
    expect(wrapper.findAll('.pilot-metric-empty')).toHaveLength(5);
    expect(wrapper.get('.indicators-table').text()).toContain('Sin datos');
  });

  it('pagina evidencias y la exportación incluye todas las entregas del filtro', async () => {
    const report = reportFixture();
    report.evidence = Array.from({ length: 27 }, (_, index) => ({ ...report.evidence[0], submissionId: index + 1, student: `Estudiante ${index + 1}` }));
    vi.mocked(api).mockResolvedValueOnce(report);
    const wrapper = mountView(); await flushPromises();
    await wrapper.findAll('.pilot-report-tabs button')[3].trigger('click');
    expect(wrapper.findAll('tbody tr')).toHaveLength(25);
    await wrapper.findAll('.pilot-pagination button')[1].trigger('click');
    expect(wrapper.findAll('tbody tr')).toHaveLength(2);
    await wrapper.findAll('.pilot-report-actions button')[1].trigger('click'); await flushPromises();
    expect(vi.mocked(exportPilotReport).mock.calls[0][0].evidence).toHaveLength(27);
  });
});
