// [DMAP-NEW] copied unchanged from legacy Dmap_Backend/services/workReportPivot.js (item 36 phase E)
// Daily Report "Pivot report" Excel (Super Admin): the owner's "Daily work-report_<date>.xlsx", same sheets,
// layout, styles and REAL Excel PivotTables.
//   Pivot        : 2 Excel PivotTables on one pivot cache built from "Overall data" (refreshed when opened):
//                  rows Vertical > Employee Name (sorted by the sum, descending), columns Work Type (A3) /
//                  Status (H3), report filter End Date (dates outside the chosen period hidden), values
//                  Sum of No of Work (Pages); tabular layout, merged labels, PivotStyleLight16. The current
//                  result is also written into the cells, so the file shows it before any refresh.
//   Format       : the same two summaries as a bordered table with every active member of each Digilabs
//                  vertical (0 = no entry, "Absent today" = full-day leave); Operational vertical last.
//   Overall data : every entry of the grid's filters (the pivot source).
// exceljs cannot write pivot tables, so the pivot parts are added to the .xlsx package afterwards (jszip).
const ExcelJS = require('exceljs');
const JSZip = require('jszip');

const WORK_TYPES = ['Task', 'Changes', 'Operational'];
const STATUS_ORDER = ['Completed', 'Ongoing', 'Upcoming'];
const OPERATIONAL = 'Operational';
const DATA_CAPTION = 'Sum of No of Work (Pages)';

// Overall data columns = pivot cache fields (same names as the owner's file)
const OVERALL_COLUMNS = [
    ['id', 'ID', 10], ['vertical', 'Vertical', 24], ['work_name', 'Work Name', 52],
    ['work_type', 'Work Type', 22], ['task_type', 'Task Type', 24], ['start_date', 'Start Date', 16],
    ['end_date', 'End Date', 16], ['no_of_work', 'No of Work (Pages)', 22],
    ['employee_name', 'Employee Name', 26], ['user_id', 'Employee ID', 14],
    ['status', 'Status', 16], ['remark', 'Remark', 42], ['created_at', 'Created At', 24],
    ['updated_at', 'Updated At', 24]
];
const F = Object.fromEntries(OVERALL_COLUMNS.map(([key], i) => [key, i])); // field index by key
const NUMBER_FIELDS = new Set([F.id, F.no_of_work, F.user_id]);
const ITEM_FIELDS = [F.vertical, F.work_type, F.end_date, F.employee_name, F.status];

// ---- styles copied from the owner's file
const FONT = { name: 'Calibri', size: 11, family: 2, scheme: 'minor', color: { theme: 1 } };
const THIN = { style: 'thin', color: { indexed: 64 } };
const BOX = { top: THIN, left: THIN, bottom: THIN, right: THIN };
const TITLE_FILL = { type: 'pattern', pattern: 'solid', fgColor: { theme: 3, tint: 0.7999816888943144 }, bgColor: { indexed: 64 } };
const PIVOT_WIDTHS = [24.140625, 23.7109375, 16.85546875, 8.5703125, 11.85546875, 11.7109375, 6, 24.140625, 23.7109375, 12.7109375, 8.5703125, 11.7109375];
const FORMAT_WIDTHS = [14.42578125, 21.85546875, 9.7109375, 7.7109375, 10.7109375, 10.5703125, 8.85546875, 14.42578125, 21.85546875, 9.85546875, 7.7109375, 10.5703125];

const text = v => (v === null || v === undefined ? '' : String(v));
const colLetter = n => { let s = ''; for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s; return s; };
const byName = (a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' });

// ---------------------------------------------------------------- Overall data
function addOverallSheet(workbook, rows, name = 'Overall data') {
    const sheet = workbook.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
    sheet.columns = OVERALL_COLUMNS.map(([key, header, width]) => ({
        key, header, width, style: key.endsWith('_at') ? { numFmt: 'yyyy-mm-dd hh:mm:ss' } : {}
    }));
    sheet.addRows(rows);
    sheet.eachRow((row, r) => row.eachCell({ includeEmpty: true }, cell => {
        cell.font = r === 1 ? { bold: true, size: 11, name: 'Calibri' } : FONT;
        cell.alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };
    }));
    sheet.autoFilter = { from: 'A1', to: colLetter(OVERALL_COLUMNS.length) + Math.max(1, rows.length + 1) };
    return sheet;
}

// ---------------------------------------------------------------- Format (all team members)
/**
 * @param entries   rows whose end date is in the period
 * @param roster    [{ id, name, vertical }] active members (one home vertical each)
 * @param verticals active Digilabs vertical names
 * @param absentIds user ids on a full-day leave for the whole period
 */
function summarise(entries, roster, verticals, absentIds) {
    const people = new Map();
    const person = (vertical, id, name) => {
        const k = vertical + '\u0000' + id;
        if (!people.has(k)) people.set(k, { vertical, id, name, type: {}, status: {}, total: 0 });
        return people.get(k);
    };
    for (const e of entries) {
        const p = person(e.vertical, e.user_id, text(e.employee_name).trim());
        const pages = Number(e.no_of_work) || 0;
        p.type[e.work_type] = (p.type[e.work_type] || 0) + pages;
        p.status[e.status] = (p.status[e.status] || 0) + pages;
        p.total += pages;
    }
    const withEntries = new Set([...people.values()].map(p => p.id));
    for (const member of roster) {
        if (withEntries.has(member.id)) continue;
        const p = person(member.vertical, member.id, text(member.name).trim());
        p.absent = absentIds.has(member.id);
    }
    const statuses = STATUS_ORDER.filter(s => s !== 'Upcoming' || entries.some(e => e.status === s));
    const names = [...new Set([...verticals, ...[...people.values()].map(p => p.vertical)])]
        .sort((a, b) => (a === OPERATIONAL) - (b === OPERATIONAL) || byName(a, b));
    const format = names.map(vertical => ({
        vertical,
        people: [...people.values()].filter(p => p.vertical === vertical)
            .sort((a, b) => b.total - a.total || (a.absent === true) - (b.absent === true) || byName(a.name, b.name))
    })).filter(group => group.people.length);
    return { statuses, format };
}

function addFormatSheet(workbook, data, absentLabel) {
    const ws = workbook.addWorksheet('Format');
    const style = (cell, { bold = false, align = 'center', fill = null } = {}) => {
        cell.font = { ...FONT, bold };
        cell.border = BOX;
        cell.alignment = { horizontal: align, vertical: 'middle' };
        if (fill) cell.fill = fill;
    };
    const totals = { type: {}, status: {}, total: 0 };
    for (const g of data.format) for (const p of g.people) {
        WORK_TYPES.forEach(t => { totals.type[t] = (totals.type[t] || 0) + (p.type[t] || 0); });
        data.statuses.forEach(s => { totals.status[s] = (totals.status[s] || 0) + (p.status[s] || 0); });
        totals.total += p.total;
    }
    const block = (startCol, columns, title, columnTitle, valueOf) => {
        const c = n => colLetter(startCol + n);
        const last = columns.length + 2; // Grand Total column
        ws.mergeCells(`${c(0)}3:${c(last)}3`);
        ws.getCell(c(0) + '3').value = title;
        for (let i = 0; i <= last; i++) style(ws.getCell(c(i) + '3'), { bold: true, fill: TITLE_FILL });
        ws.mergeCells(`${c(2)}4:${c(1 + columns.length)}4`);
        ws.getCell(c(2) + '4').value = columnTitle;
        for (let i = 0; i <= last; i++) style(ws.getCell(c(i) + '4'), { align: i < 2 ? 'left' : 'center' });
        ['Vertical', 'Employee Name', ...columns, 'Grand Total'].forEach((t, i) => {
            const cell = ws.getCell(c(i) + '5');
            cell.value = t;
            style(cell, { bold: true, align: i < 2 ? 'left' : 'center' });
        });
        let row = 6;
        for (const group of data.format) {
            const first = row;
            for (const p of group.people) {
                ws.getCell(c(0) + row).value = group.vertical;
                ws.getCell(c(1) + row).value = p.name;
                if (p.absent && !p.total) {
                    ws.mergeCells(`${c(2)}${row}:${c(1 + columns.length)}${row}`);
                    ws.getCell(c(2) + row).value = absentLabel;
                } else {
                    columns.forEach((col, i) => { ws.getCell(c(2 + i) + row).value = valueOf(p, col) || 0; });
                }
                ws.getCell(c(last) + row).value = p.total;
                for (let i = 0; i <= last; i++) style(ws.getCell(c(i) + row), { align: i < 2 ? 'left' : 'center' });
                row++;
            }
            if (row - 1 > first) ws.mergeCells(`${c(0)}${first}:${c(0)}${row - 1}`);
        }
        ws.getCell(c(0) + row).value = 'Grand Total';
        columns.forEach((col, i) => { ws.getCell(c(2 + i) + row).value = valueOf(totals, col) || 0; });
        ws.getCell(c(last) + row).value = totals.total;
        for (let i = 0; i <= last; i++) style(ws.getCell(c(i) + row), { align: i < 2 ? 'left' : 'center' });
    };
    block(1, WORK_TYPES, 'Vertical Vise work breakdown work summary', 'Work Type', (p, t) => p.type[t]);
    block(1 + WORK_TYPES.length + 4, data.statuses, 'Status Vise work breakdown work summary ', 'Status', (p, s) => p.status[s]);
    FORMAT_WIDTHS.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
    return ws;
}

// ---------------------------------------------------------------- Pivot (real PivotTables)
/**
 * Everything the pivot cache / tables / rendered cells need, from the Overall data rows.
 * Item order (what Excel shows): Vertical and Employee A-Z, Work Type / Status in the app's order,
 * End Date ascending. Employees inside a vertical are sorted by the sum, descending (ties in data order, like Excel).
 */
function pivotModel(allEntries, from, to) {
    const values = allEntries.map(row => OVERALL_COLUMNS.map(([key]) => row[key]));
    // shared items: first-appearance order, like Excel's cache
    const shared = {};
    for (const f of ITEM_FIELDS) {
        shared[f] = [];
        const seen = new Map();
        for (const v of values) { const s = text(v[f]); if (!seen.has(s)) { seen.set(s, shared[f].length); shared[f].push(s); } }
        shared[f].index = seen;
    }
    const ordered = (f, order) => [...shared[f]].sort(order).map(s => shared[f].index.get(s));
    const fixedOrder = list => (a, b) => {
        const ia = list.indexOf(a), ib = list.indexOf(b);
        return (ia < 0 ? list.length : ia) - (ib < 0 ? list.length : ib) || byName(a, b);
    };
    const items = {
        [F.vertical]: ordered(F.vertical, byName),
        [F.work_type]: ordered(F.work_type, fixedOrder(WORK_TYPES)),
        [F.status]: ordered(F.status, fixedOrder(STATUS_ORDER)),
        [F.end_date]: ordered(F.end_date, (a, b) => (a < b ? -1 : a > b ? 1 : 0)),
        [F.employee_name]: ordered(F.employee_name, byName)
    };
    const position = f => new Map(items[f].map((sharedIndex, pos) => [shared[f][sharedIndex], pos]));
    const pos = Object.fromEntries(ITEM_FIELDS.map(f => [f, position(f)]));

    const inPeriod = v => text(v[F.end_date]) >= from && text(v[F.end_date]) <= to;
    const period = values.filter(inPeriod);
    const groups = new Map(); // vertical -> employee -> sums
    for (const v of period) {
        const vertical = text(v[F.vertical]);
        const name = text(v[F.employee_name]);
        if (!groups.has(vertical)) groups.set(vertical, new Map());
        const people = groups.get(vertical);
        if (!people.has(name)) people.set(name, { name, cols: { [F.work_type]: {}, [F.status]: {} }, total: 0 });
        const p = people.get(name);
        const pages = Number(v[F.no_of_work]) || 0;
        for (const f of [F.work_type, F.status]) p.cols[f][text(v[f])] = (p.cols[f][text(v[f])] || 0) + pages;
        p.total += pages;
    }
    const rows = [...groups.keys()].sort((a, b) => pos[F.vertical].get(a) - pos[F.vertical].get(b)).map(vertical => ({
        vertical,
        // Excel: sum descending, ties in the order the names first appear in the data (cache order)
        people: [...groups.get(vertical).values()].sort((a, b) => b.total - a.total
            || shared[F.employee_name].index.get(a.name) - shared[F.employee_name].index.get(b.name))
    }));
    // column items that have data in the period, in item order
    const columns = f => items[f].map(i => shared[f][i]).filter(name => period.some(v => text(v[f]) === name));
    const visibleDates = items[F.end_date].map(i => shared[F.end_date][i]).filter(d => d >= from && d <= to);
    return { values, shared, items, pos, rows, period, visibleDates, columns };
}

function addPivotSheet(workbook, model) {
    const ws = workbook.addWorksheet('Pivot');
    PIVOT_WIDTHS.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
    if (!model.period.length) {
        ws.getCell('A1').value = 'No entries with an End Date in the chosen period.';
        return { ws, tables: [] };
    }
    const tables = [];
    const render = (startCol, colField, title) => {
        const cols = model.columns(colField);
        const c = n => colLetter(startCol + n);
        // each pivot table shows its own End Date report filter above it
        ws.getCell(c(0) + '1').value = 'End Date';
        ws.getCell(c(1) + '1').value = model.visibleDates.length === 1 ? model.visibleDates[0] : '(Multiple Items)';
        ws.getCell(c(0) + '3').value = DATA_CAPTION;
        ws.getCell(c(2) + '3').value = title;
        ['Vertical', 'Employee Name', ...cols, 'Grand Total'].forEach((t, i) => { ws.getCell(c(i) + '4').value = t; });
        let row = 5;
        const grand = {};
        let grandTotal = 0;
        for (const group of model.rows) {
            const first = row;
            for (const p of group.people) {
                if (row === first) ws.getCell(c(0) + row).value = group.vertical;
                ws.getCell(c(1) + row).value = p.name;
                cols.forEach((col, i) => {
                    const v = p.cols[colField][col];
                    if (v) ws.getCell(c(2 + i) + row).value = v;
                    grand[col] = (grand[col] || 0) + (v || 0);
                });
                ws.getCell(c(2 + cols.length) + row).value = p.total;
                grandTotal += p.total;
                row++;
            }
            if (row - 1 > first) ws.mergeCells(`${c(0)}${first}:${c(0)}${row - 1}`);
        }
        ws.getCell(c(0) + row).value = 'Grand Total';
        ws.mergeCells(`${c(0)}${row}:${c(1)}${row}`);
        cols.forEach((col, i) => { ws.getCell(c(2 + i) + row).value = grand[col] || null; });
        ws.getCell(c(2 + cols.length) + row).value = grandTotal;
        for (let r = 3; r <= row; r++) {
            for (let i = 0; i < cols.length + 3; i++) {
                const cell = ws.getCell(c(i) + r);
                cell.font = FONT;
                if (r === 3 || (r >= 4 && i < 2) || (r === 4 && i >= 2)) cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: r !== 3 };
            }
        }
        tables.push({ startCol, colField, cols, ref: `${c(0)}3:${c(cols.length + 2)}${row}` });
    };
    render(1, F.work_type, 'Work Type');
    render(1 + 2 + model.columns(F.work_type).length + 2, F.status, 'Status');
    return { ws, tables };
}

// ---- pivot XML
const esc = value => text(value)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    .replace(/\n/g, '&#10;').replace(/\r/g, '&#13;').replace(/\t/g, '&#9;');
const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const CACHE_ID = 194;

function cacheDefinitionXml(model) {
    const n = model.values.length;
    const fields = OVERALL_COLUMNS.map(([key, name], f) => {
        let shared;
        if (ITEM_FIELDS.includes(f)) {
            shared = `<sharedItems count="${model.shared[f].length}">${model.shared[f].map(s => `<s v="${esc(s)}"/>`).join('')}</sharedItems>`;
        } else if (NUMBER_FIELDS.has(f)) {
            const nums = model.values.map(v => Number(v[f])).filter(Number.isFinite);
            const blank = nums.length < n;
            const ints = nums.every(Number.isInteger);
            shared = `<sharedItems containsSemiMixedTypes="0" containsString="0" containsNumber="1"${ints ? ' containsInteger="1"' : ''}${blank ? ' containsBlank="1"' : ''} minValue="${Math.min(...nums)}" maxValue="${Math.max(...nums)}"/>`;
        } else {
            const texts = model.values.map(v => text(v[f]));
            const blank = texts.some(t => t === '');
            const long = texts.some(t => t.length > 255);
            shared = !texts.some(t => t !== '') ? '<sharedItems containsNonDate="0" containsString="0" containsBlank="1"/>'
                : `<sharedItems${blank ? ' containsBlank="1"' : ''}${long ? ' longText="1"' : ''}/>`;
        }
        return `<cacheField name="${esc(name)}" numFmtId="0">${shared}</cacheField>`;
    }).join('');
    return HEAD + `<pivotCacheDefinition ${NS} r:id="rId1" refreshOnLoad="1" createdVersion="8" refreshedVersion="8" minRefreshableVersion="3" recordCount="${n}">`
        + `<cacheSource type="worksheet"><worksheetSource ref="A1:${colLetter(OVERALL_COLUMNS.length)}${n + 1}" sheet="Overall data"/></cacheSource>`
        + `<cacheFields count="${OVERALL_COLUMNS.length}">${fields}</cacheFields></pivotCacheDefinition>`;
}

function cacheRecordsXml(model) {
    const records = model.values.map(v => '<r>' + v.map((value, f) => {
        if (ITEM_FIELDS.includes(f)) return `<x v="${model.shared[f].index.get(text(value))}"/>`;
        if (NUMBER_FIELDS.has(f)) return Number.isFinite(Number(value)) && text(value) !== '' ? `<n v="${Number(value)}"/>` : '<m/>';
        return text(value) === '' ? '<m/>' : `<s v="${esc(value)}"/>`;
    }).join('') + '</r>').join('');
    return HEAD + `<pivotCacheRecords ${NS} count="${model.values.length}">${records}</pivotCacheRecords>`;
}

function pivotTableXml(model, table, index) {
    const { items, pos, rows, shared } = model;
    const x = v => (v ? `<x v="${v}"/>` : '<x/>');
    const itemList = (f, hidden = () => false) =>
        `<items count="${items[f].length}">${items[f].map(i => `<item${hidden(shared[f][i]) ? ' h="1"' : ''} x="${i}"/>`).join('')}</items>`;
    const plain = '<pivotField compact="0" outline="0" showAll="0" defaultSubtotal="0"/>';
    const fields = OVERALL_COLUMNS.map((_, f) => {
        if (f === F.vertical) return `<pivotField axis="axisRow" compact="0" outline="0" showAll="0" defaultSubtotal="0">${itemList(f)}</pivotField>`;
        if (f === F.employee_name) {
            return `<pivotField axis="axisRow" compact="0" outline="0" showAll="0" sortType="descending" defaultSubtotal="0">${itemList(f)}`
                + '<autoSortScope><pivotArea dataOnly="0" outline="0" fieldPosition="0"><references count="1"><reference field="4294967294" count="1" selected="0"><x v="0"/></reference></references></pivotArea></autoSortScope></pivotField>';
        }
        if (f === table.colField) return `<pivotField axis="axisCol" compact="0" outline="0" showAll="0" defaultSubtotal="0">${itemList(f)}</pivotField>`;
        if (f === F.end_date) {
            const visible = new Set(model.visibleDates);
            return `<pivotField axis="axisPage" compact="0" outline="0" multipleItemSelectionAllowed="1" showAll="0" defaultSubtotal="0">${itemList(f, d => !visible.has(d))}</pivotField>`;
        }
        if (f === F.no_of_work) return '<pivotField dataField="1" compact="0" outline="0" showAll="0" defaultSubtotal="0"/>';
        return plain;
    }).join('');
    let rowItems = '';
    let rowCount = 0;
    for (const group of rows) {
        group.people.forEach((p, i) => {
            const e = pos[F.employee_name].get(p.name);
            rowItems += i === 0 ? `<i>${x(pos[F.vertical].get(group.vertical))}${x(e)}</i>` : `<i r="1">${x(e)}</i>`;
            rowCount++;
        });
    }
    rowItems += '<i t="grand"><x/></i>';
    const colItems = table.cols.map(name => `<i>${x(pos[table.colField].get(name))}</i>`).join('') + '<i t="grand"><x/></i>';
    return HEAD + `<pivotTableDefinition ${NS} name="PivotTable${index}" cacheId="${CACHE_ID}" applyNumberFormats="0" applyBorderFormats="0" applyFontFormats="0" applyPatternFormats="0" applyAlignmentFormats="0" applyWidthHeightFormats="1" dataCaption="Values" showError="1" updatedVersion="8" minRefreshableVersion="3" useAutoFormatting="1" itemPrintTitles="1" mergeItem="1" createdVersion="8" indent="0" compact="0" compactData="0" gridDropZones="1" multipleFieldFilters="0">`
        + `<location ref="${table.ref}" firstHeaderRow="1" firstDataRow="2" firstDataCol="2" rowPageCount="1" colPageCount="1"/>`
        + `<pivotFields count="${OVERALL_COLUMNS.length}">${fields}</pivotFields>`
        + `<rowFields count="2"><field x="${F.vertical}"/><field x="${F.employee_name}"/></rowFields>`
        + `<rowItems count="${rowCount + 1}">${rowItems}</rowItems>`
        + `<colFields count="1"><field x="${table.colField}"/></colFields>`
        + `<colItems count="${table.cols.length + 1}">${colItems}</colItems>`
        + `<pageFields count="1"><pageField fld="${F.end_date}" hier="-1"/></pageFields>`
        + `<dataFields count="1"><dataField name="${DATA_CAPTION}" fld="${F.no_of_work}" baseField="0" baseItem="0"/></dataFields>`
        + '<pivotTableStyleInfo name="PivotStyleLight16" showRowHeaders="1" showColHeaders="1" showRowStripes="0" showColStripes="0" showLastColumn="1"/>'
        + '<extLst><ext uri="{962EF5D1-5CA2-4c93-8EF4-DBF5C05439D2}" xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"><x14:pivotTableDefinition hideValuesRow="1" xmlns:xm="http://schemas.microsoft.com/office/excel/2006/main"/></ext>'
        + '<ext uri="{747A6164-185A-40DC-8AA5-F01512510D54}" xmlns:xpdl="http://schemas.microsoft.com/office/spreadsheetml/2016/pivotdefaultlayout"><xpdl:pivotTableDefinition16 EnabledSubtotalsDefault="0" SubtotalsOnTopDefault="0"/></ext></extLst>'
        + '</pivotTableDefinition>';
}

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
const rels = list => HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + list.map(([id, type, target]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/>`).join('') + '</Relationships>';

// finishes the exceljs package: page setup like the owner's file (Pivot / Format have none, so Excel uses
// the local default paper size; Overall data portrait) and the pivot cache + pivot tables
async function finishPackage(buffer, model, tables) {
    const zip = await JSZip.loadAsync(buffer);
    const workbookXml = await zip.file('xl/workbook.xml').async('string');
    const workbookRels = await zip.file('xl/_rels/workbook.xml.rels').async('string');
    const sheetPath = name => {
        const rid = workbookXml.match(new RegExp(`<sheet [^>]*name="${name}"[^>]*r:id="([^"]+)"`))[1];
        return 'xl/' + workbookRels.match(new RegExp(`Id="${rid}"[^>]*Target="([^"]+)"`))[1];
    };
    for (const [name, pageSetup] of [['Pivot', ''], ['Format', ''],
        ['Overall data', '<pageSetup orientation="portrait" horizontalDpi="4294967295" verticalDpi="4294967295"/>']]) {
        const path = sheetPath(name);
        const xml = await zip.file(path).async('string');
        zip.file(path, xml.replace(/<pageSetup[^>]*\/>/, pageSetup));
    }
    if (!tables.length) return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    const sheetRid = workbookXml.match(/<sheet [^>]*name="Pivot"[^>]*r:id="([^"]+)"/)[1];
    const sheetTarget = workbookRels.match(new RegExp(`Id="${sheetRid}"[^>]*Target="([^"]+)"`))[1]; // worksheets/sheetN.xml
    const sheetFile = sheetTarget.split('/').pop();
    const sheetRelsPath = `xl/worksheets/_rels/${sheetFile}.rels`;
    if (zip.file(sheetRelsPath)) throw new Error('Pivot sheet already has relationships');

    zip.file('xl/pivotCache/pivotCacheDefinition1.xml', cacheDefinitionXml(model));
    zip.file('xl/pivotCache/pivotCacheRecords1.xml', cacheRecordsXml(model));
    zip.file('xl/pivotCache/_rels/pivotCacheDefinition1.xml.rels', rels([['rId1', 'pivotCacheRecords', 'pivotCacheRecords1.xml']]));
    tables.forEach((table, i) => {
        zip.file(`xl/pivotTables/pivotTable${i + 1}.xml`, pivotTableXml(model, table, i + 1));
        zip.file(`xl/pivotTables/_rels/pivotTable${i + 1}.xml.rels`, rels([['rId1', 'pivotCacheDefinition', '../pivotCache/pivotCacheDefinition1.xml']]));
    });
    zip.file(sheetRelsPath, rels(tables.map((_, i) => [`rId${i + 1}`, 'pivotTable', `../pivotTables/pivotTable${i + 1}.xml`])));

    zip.file('xl/_rels/workbook.xml.rels', workbookRels.replace('</Relationships>',
        `<Relationship Id="rIdPivotCache1" Type="${REL}/pivotCacheDefinition" Target="pivotCache/pivotCacheDefinition1.xml"/></Relationships>`));
    // <pivotCaches> comes right after <calcPr> in the workbook schema
    const pivotCaches = `<pivotCaches><pivotCache cacheId="${CACHE_ID}" r:id="rIdPivotCache1"/></pivotCaches>`;
    zip.file('xl/workbook.xml', /<calcPr[^>]*\/>/.test(workbookXml)
        ? workbookXml.replace(/(<calcPr[^>]*\/>)/, `$1${pivotCaches}`)
        : workbookXml.replace('</workbook>', `${pivotCaches}</workbook>`));

    const types = await zip.file('[Content_Types].xml').async('string');
    const overrides = [
        ['/xl/pivotCache/pivotCacheDefinition1.xml', 'pivotCacheDefinition'],
        ['/xl/pivotCache/pivotCacheRecords1.xml', 'pivotCacheRecords'],
        ...tables.map((_, i) => [`/xl/pivotTables/pivotTable${i + 1}.xml`, 'pivotTable'])
    ].map(([part, type]) => `<Override PartName="${part}" ContentType="${CT}.${type}+xml"/>`).join('');
    zip.file('[Content_Types].xml', types.replace('</Types>', overrides + '</Types>'));
    return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

/**
 * @returns Promise<Buffer> the .xlsx file
 * @param opts { periodEntries, allEntries, roster, verticals, absentIds, from, to }
 */
async function buildPivotWorkbook({ periodEntries, allEntries, roster, verticals, absentIds, from, to }) {
    const model = pivotModel(allEntries, from, to);
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'D-Map';
    const { tables } = addPivotSheet(workbook, model);
    addFormatSheet(workbook, summarise(periodEntries, roster, verticals, absentIds), from === to ? 'Absent today' : 'On leave');
    addOverallSheet(workbook, allEntries);
    workbook.views = [{ activeTab: 1, firstSheet: 0 }]; // opens on Format, like the owner's file
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
    return finishPackage(buffer, model, tables);
}

module.exports = { buildPivotWorkbook, addOverallSheet, summarise, pivotModel, WORK_TYPES };
