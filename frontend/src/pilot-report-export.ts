import { reportTables, type PilotReport } from './pilot-report';

function filterLabel(report: PilotReport) {
  const academicClass = report.options.classes.find((item) => item.id === report.filters.classId);
  return `Período: ${report.filters.period ?? 'Todos'} · Clase: ${academicClass ? `${academicClass.code} ${academicClass.name}` : 'Todas'}`;
}

export async function buildReportExcel(report: PilotReport) {
  const { Workbook } = await import('exceljs');
  const book = new Workbook();
  book.creator = 'TeachTrace';
  const overview = book.addWorksheet('Resumen');
  overview.addRows([
    ['TeachTrace · Reportes del piloto'], [filterLabel(report)], ['Generado', report.generatedAt],
    ['Actividades publicadas', report.totals.activities], ['Entregas piloto', report.totals.pilotSubmissions],
    ['Entregas línea base', report.totals.baselineSubmissions], ['Evaluaciones publicadas', report.totals.published],
    ['Kappa de Cohen (sin ponderación)', report.metrics.concordance.kappa],
    ['Variación de trazabilidad (pp)', report.deltas.traceability],
    ['Variación de coincidencia de uso de IA (pp)', report.deltas.responsibleUse],
    ['Variación de retroalimentación (días)', report.deltas.feedback],
    ['Variación de concordancia (pp)', report.deltas.concordance],
    ['Nota', 'Los valores vacíos indican ausencia de observaciones comparables.'],
  ]);
  for (const table of reportTables(report)) {
    const sheet = book.addWorksheet(table.name, { views: [{ state: 'frozen', ySplit: 1 }] });
    sheet.addRow(table.headers);
    sheet.addRows(table.rows.map((row) => row.map((value) => value ?? null)));
    sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(1, sheet.rowCount), column: table.headers.length } };
  }
  for (const sheet of book.worksheets) {
    sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF17385F' } };
    sheet.columns.forEach((column, index) => { column.width = index === 0 ? 42 : 28; });
    sheet.eachRow((row) => { row.alignment = { vertical: 'top', wrapText: true }; });
  }
  return book.xlsx.writeBuffer();
}

export async function buildReportPdf(report: PilotReport) {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const printable = (value: unknown) => String(value ?? 'Sin datos').replace(/[–—→]/g, '-').replace(/·/g, '|');
  pdf.setFontSize(18);
  pdf.text('TeachTrace | Reportes del piloto', 14, 17);
  pdf.setFontSize(10);
  const filterLines = pdf.splitTextToSize(printable(filterLabel(report)), 267) as string[];
  pdf.text(filterLines, 14, 25);
  const headerEnd = 25 + filterLines.length * 5;
  pdf.text(`Generado: ${new Date(report.generatedAt).toLocaleString('es-HN')}`, 14, headerEnd + 5);
  pdf.text(`${report.totals.activities} actividades | ${report.totals.pilotSubmissions} entregas piloto | ${report.totals.baselineSubmissions} entregas de línea base`, 14, headerEnd + 12);
  const tables = reportTables(report);
  for (let index = 0; index < tables.length; index++) {
    const table = tables[index];
    if (index) pdf.addPage();
    pdf.setFontSize(13);
    pdf.text(printable(table.name), 14, index ? 16 : headerEnd + 23);
    // Split evidence columns into readable groups, repeating the identifying columns.
    const groups = table.name === 'Evidencias'
      ? [[0, 1, 2, 3, 5, 6, 7, 8, 9, 10, 11], [0, 1, 2, 12, 13, 14, 15, 16, 17, 18, 19, 20]]
      : [table.headers.map((_, i) => i)];
    for (let groupIndex = 0; groupIndex < groups.length; groupIndex++) {
      if (groupIndex) { pdf.addPage(); pdf.text('Evidencias | Evaluación y fechas', 14, 16); }
      const columns = groups[groupIndex];
      autoTable(pdf, {
        startY: index || groupIndex ? 23 : headerEnd + 28,
        head: [columns.map((i) => printable(table.headers[i]))],
        body: table.rows.map((row) => columns.map((i) => printable(row[i]))),
        styles: { fontSize: table.name === 'Evidencias' ? 7 : 9, cellPadding: 2.5, overflow: 'linebreak' },
        headStyles: { fillColor: [23, 56, 95] }, alternateRowStyles: { fillColor: [241, 245, 250] },
        margin: { top: 16, bottom: 16 },
      });
    }
    if (table.name === 'Concordancia') {
      autoTable(pdf, { startY: 83, head: [['Coincidencia exacta', 'Criterios comparables', 'Kappa de Cohen']], body: [[printable(report.metrics.concordance.value), report.metrics.concordance.denominator, printable(report.metrics.concordance.kappa)]], headStyles: { fillColor: [23, 56, 95] } });
    }
  }
  const pages = pdf.getNumberOfPages();
  for (let page = 1; page <= pages; page++) {
    pdf.setPage(page); pdf.setFontSize(8); pdf.setTextColor(80);
    pdf.text(`TeachTrace | ${page} / ${pages}`, 14, 203);
  }
  return pdf.output('arraybuffer');
}

export async function exportPilotReport(report: PilotReport, format: 'pdf' | 'xlsx') {
  const content = format === 'pdf' ? await buildReportPdf(report) : await buildReportExcel(report);
  const blob = new Blob([new Uint8Array(content as ArrayBuffer)], { type: format === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `teachtrace-reporte-piloto-${report.generatedAt.slice(0, 10)}.${format}`;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
