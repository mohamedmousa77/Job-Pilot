// Read-only dump of an xlsx workbook: sheets, dimensions, all cell values.
import ExcelJS from 'exceljs';
const file = process.argv[2];
const wb = new ExcelJS.Workbook();
await wb.xlsx.readFile(file);
for (const ws of wb.worksheets) {
  console.log(`\n### SHEET "${ws.name}" rows=${ws.rowCount} cols=${ws.columnCount} state=${ws.state}`);
  ws.eachRow({ includeEmpty: false }, (row, r) => {
    const vals = [];
    row.eachCell({ includeEmpty: false }, (c, col) => {
      let v = c.value;
      if (v && typeof v === 'object') {
        if (v instanceof Date) v = v.toISOString().slice(0, 10);
        else if (v.richText) v = v.richText.map(t => t.text).join('');
        else if (v.text !== undefined) v = v.text + (v.hyperlink ? ` <${v.hyperlink}>` : '');
        else if (v.result !== undefined) v = v.result instanceof Date ? v.result.toISOString().slice(0,10) : v.result;
        else v = JSON.stringify(v);
      }
      vals.push(`${c.address}=${String(v).replace(/\s+/g, ' ').trim()}`);
    });
    if (vals.length) console.log(vals.join(' | '));
  });
}
