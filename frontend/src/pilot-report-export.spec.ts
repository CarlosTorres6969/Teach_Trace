// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { Workbook } from 'exceljs';
import { buildReportExcel, buildReportPdf } from './pilot-report-export';
import { reportFixture } from './pilot-report.fixture';

describe('Exportación real de reportes', () => {
  it('genera un XLSX legible con indicadores, notas decimales y nombres tratados como texto', async () => {
    const report = reportFixture();
    report.evidence[0].student = '=HYPERLINK("https://example.test")';
    const content = await buildReportExcel(report);
    const book = new Workbook();
    await book.xlsx.load(content);
    expect(book.worksheets.map((sheet) => sheet.name)).toEqual(['Resumen', 'Indicadores', 'Evolución', 'Concordancia', 'Evidencias', 'Metodología']);
    const evidence = book.getWorksheet('Evidencias')!;
    expect(evidence.getCell('B2').value).toBe(report.evidence[0].student);
    expect(evidence.getCell('B2').formula).toBeUndefined();
    expect(evidence.getCell('P2').value).toBe(90.48);
    expect(book.getWorksheet('Indicadores')!.rowCount).toBe(6);
    expect(book.getWorksheet('Concordancia')!.rowCount).toBe(5);
  });

  it('genera un PDF multipágina con datos exportados y metodología', async () => {
    const buffer = await buildReportPdf(reportFixture());
    const pdf = new TextDecoder('latin1').decode(buffer);
    expect(pdf.slice(0, 5)).toBe('%PDF-');
    expect(pdf).toContain('Reportes del piloto');
    expect(pdf).toContain('Sprint II');
    expect(pdf).toContain('90.48');
    expect((pdf.match(/\/Type \/Page\b/g) ?? []).length).toBeGreaterThanOrEqual(6);
  });
});
