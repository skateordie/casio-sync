/**
 * Main app — tab routing, state management, UI coordination.
 */

import { SerialPort } from './serial-ws.js';
import { SyncSession } from './session.js';
import * as store from './store.js';
import * as P from './protocol.js';
import {
  getTodoPriority, getTodoDone, getExpenseType, getExpensePayment,
  getExpenseAmount, getExpenseReceipt, getScheduleType,
  EXPENSE_TYPES, EXPENSE_PAYMENTS, PREFIX_SIZES, encodeBcdAmount,
} from './record.js';

const serial = new SerialPort();
let records = {}; // grouped by category

const DEFAULT_CAT_NAMES = {
  0x00: 'Telephone 1', 0x01: 'Telephone 2', 0x02: 'Telephone 3',
  0x03: 'Memo 1', 0x04: 'Memo 2', 0x05: 'Memo 3',
  0x06: 'Todo 1', 0x07: 'Todo 2', 0x08: 'Todo 3',
  0x09: 'Expense 1', 0x0A: 'Expense 2', 0x0B: 'Expense 3',
  0x0D: 'Schedule', 0x0E: 'Schedule (timed)',
  0x0F: 'Reminder',
};

const DEFAULT_SCHEDULE_TYPES = ['Type 1', 'Type 2', 'Type 3', 'Type 4', 'Type 5', 'Type 6', 'Type 7', 'Type 8'];

// Editable file titles and schedule type names persisted in localStorage
function loadCatNames() {
  try {
    const saved = JSON.parse(localStorage.getItem('casio-cat-names') || '{}');
    const names = { ...DEFAULT_CAT_NAMES };
    for (const [k, v] of Object.entries(saved)) names[parseInt(k)] = v;
    return names;
  } catch { return { ...DEFAULT_CAT_NAMES }; }
}

function saveCatNames() {
  const custom = {};
  for (const [k, v] of Object.entries(CAT_NAMES)) {
    if (v !== DEFAULT_CAT_NAMES[k]) custom[k] = v;
  }
  localStorage.setItem('casio-cat-names', JSON.stringify(custom));
}

function loadScheduleTypes() {
  try {
    return JSON.parse(localStorage.getItem('casio-schedule-types')) || [...DEFAULT_SCHEDULE_TYPES];
  } catch { return [...DEFAULT_SCHEDULE_TYPES]; }
}

function saveScheduleTypes() {
  localStorage.setItem('casio-schedule-types', JSON.stringify(scheduleTypes));
}

let CAT_NAMES = loadCatNames();
let scheduleTypes = loadScheduleTypes();

const TAB_GROUPS = {
  telephone: { cats: [0x00, 0x01, 0x02], label: 'Telephone' },
  memo: { cats: [0x03, 0x04, 0x05], label: 'Memo' },
  todo: { cats: [0x06, 0x07, 0x08], label: 'Todo' },
  expense: { cats: [0x09, 0x0A, 0x0B], label: 'Expense' },
  schedule: { cats: [0x0D, 0x0E], label: 'Schedule' },
  reminder: { cats: [0x0F], label: 'Reminder' },
  sync: { cats: [], label: 'Sync' },
};

let activeTab = 'telephone';
let activeSubCat = 0x00;
let editingRecord = null;

// -- Init --

export async function init() {
  records = await store.loadRecords();
  setupTabs();
  renderTab();
  updateStatus();
}

function setupTabs() {
  const tabBar = document.getElementById('tab-bar');
  tabBar.innerHTML = '';
  for (const [key, group] of Object.entries(TAB_GROUPS)) {
    const btn = document.createElement('button');
    btn.className = 'tab' + (key === activeTab ? ' active' : '');
    btn.textContent = group.label;
    const count = group.cats.reduce((s, c) => s + (records[c]?.length || 0), 0);
    if (count > 0) {
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = count;
      btn.appendChild(badge);
    }
    btn.onclick = () => { activeTab = key; activeSubCat = group.cats[0] || 0; setupTabs(); renderTab(); };
    tabBar.appendChild(btn);
  }
}

function renderTab() {
  const content = document.getElementById('content');
  content.innerHTML = '';
  editingRecord = null;

  if (activeTab === 'sync') {
    renderSyncPanel(content);
    return;
  }

  const group = TAB_GROUPS[activeTab];
  if (!group) return;

  // Sub-category selector if multiple
  if (group.cats.length > 1) {
    const subBar = document.createElement('div');
    subBar.className = 'sub-tabs';
    for (const cat of group.cats) {
      const btn = document.createElement('button');
      btn.className = 'sub-tab' + (cat === activeSubCat ? ' active' : '');
      const count = records[cat]?.length || 0;
      btn.textContent = `${CAT_NAMES[cat]} (${count})`;
      btn.onclick = () => { activeSubCat = cat; renderTab(); };
      btn.ondblclick = (e) => {
        e.preventDefault();
        const newName = prompt('Rename file title:', CAT_NAMES[cat]);
        if (newName !== null && newName.trim()) {
          CAT_NAMES[cat] = newName.trim();
          saveCatNames();
          renderTab();
        }
      };
      btn.title = 'Double-click to rename';
      subBar.appendChild(btn);
    }
    content.appendChild(subBar);
  } else {
    activeSubCat = group.cats[0];
  }

  // Toolbar
  const toolbar = document.createElement('div');
  toolbar.className = 'toolbar';

  const searchInput = document.createElement('input');
  searchInput.type = 'text';
  searchInput.placeholder = 'Search...';
  searchInput.className = 'search';
  searchInput.oninput = () => renderList(list, searchInput.value);
  toolbar.appendChild(searchInput);

  const addBtn = document.createElement('button');
  addBtn.className = 'btn btn-primary';
  addBtn.textContent = '+ Add';
  addBtn.onclick = () => openEditor(null);
  toolbar.appendChild(addBtn);

  // vCard import/export for telephone tabs
  if (activeTab === 'telephone') {
    const vcfExportBtn = document.createElement('button');
    vcfExportBtn.className = 'btn btn-sm';
    vcfExportBtn.textContent = 'Export vCard';
    vcfExportBtn.onclick = () => doVcardExport();
    toolbar.appendChild(vcfExportBtn);

    const vcfImportBtn = document.createElement('button');
    vcfImportBtn.className = 'btn btn-sm';
    vcfImportBtn.textContent = 'Import vCard';
    vcfImportBtn.onclick = () => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.vcf,.vcard';
      input.onchange = (e) => { if (e.target.files[0]) doVcardImport(e.target.files[0]); };
      input.click();
    };
    toolbar.appendChild(vcfImportBtn);
  }

  // Rename file title for single-cat tabs (Schedule date-only, Reminder)
  if (group.cats.length === 1) {
    const renameBtn = document.createElement('button');
    renameBtn.className = 'btn btn-sm';
    renameBtn.textContent = 'Rename';
    renameBtn.title = 'Rename file title';
    renameBtn.onclick = () => {
      const newName = prompt('Rename file title:', CAT_NAMES[activeSubCat]);
      if (newName !== null && newName.trim()) {
        CAT_NAMES[activeSubCat] = newName.trim();
        saveCatNames();
        setupTabs();
        renderTab();
      }
    };
    toolbar.appendChild(renameBtn);
  }

  // Edit schedule type labels
  if (activeTab === 'schedule') {
    const typesBtn = document.createElement('button');
    typesBtn.className = 'btn btn-sm';
    typesBtn.textContent = 'Edit Types';
    typesBtn.title = 'Edit schedule type names';
    typesBtn.onclick = () => editScheduleTypes();
    toolbar.appendChild(typesBtn);
  }

  content.appendChild(toolbar);

  // Record list
  const list = document.createElement('div');
  list.className = 'record-list';
  content.appendChild(list);
  renderList(list, '');
}

function renderList(container, filter) {
  container.innerHTML = '';
  const recs = records[activeSubCat] || [];
  const filterLower = filter.toLowerCase();

  const filtered = recs.filter(rec => {
    if (!filter) return true;
    const text = (rec.fields || []).join(' ').toLowerCase();
    return text.includes(filterLower);
  });

  if (!filtered.length) {
    container.innerHTML = '<div class="empty">No records</div>';
    return;
  }

  const table = document.createElement('table');
  table.className = 'records-table';

  // Header
  const thead = document.createElement('thead');
  const headerRow = document.createElement('tr');
  const columns = getColumnsForCategory(activeSubCat);
  for (const col of columns) {
    const th = document.createElement('th');
    th.textContent = col.label;
    headerRow.appendChild(th);
  }
  const thActions = document.createElement('th');
  thActions.textContent = '';
  thActions.style.width = '80px';
  headerRow.appendChild(thActions);
  thead.appendChild(headerRow);
  table.appendChild(thead);

  // Rows
  const tbody = document.createElement('tbody');
  for (const rec of filtered) {
    const tr = document.createElement('tr');
    tr.onclick = () => openEditorInline(rec, tr, columns.length + 1);
    for (const col of columns) {
      const td = document.createElement('td');
      td.textContent = col.getter(rec);
      if (col.className) td.className = col.className;
      tr.appendChild(td);
    }
    const tdActions = document.createElement('td');
    const delBtn = document.createElement('button');
    delBtn.className = 'btn btn-danger btn-sm';
    delBtn.textContent = 'Del';
    delBtn.onclick = async (e) => {
      e.stopPropagation();
      if (confirm('Delete this record?')) {
        await store.deleteRecord(rec.category, rec.recordIndex);
        records = await store.loadRecords();
        setupTabs();
        renderTab();
      }
    };
    tdActions.appendChild(delBtn);
    tr.appendChild(tdActions);
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  container.appendChild(table);
}

function getColumnsForCategory(cat) {
  if (cat <= 0x02) {
    return [
      { label: '#', getter: r => r.sequence, className: 'col-narrow' },
      { label: 'Name', getter: r => r.fields?.[0] || '' },
      { label: 'Phone1', getter: r => r.fields?.[1] || '' },
      { label: 'Phone2', getter: r => r.fields?.[2] || '' },
      { label: 'Phone3', getter: r => r.fields?.[3] || '' },
      { label: 'Company', getter: r => r.fields?.[4] || '' },
      { label: 'Address', getter: r => (r.fields?.[5] || '').replace(/\n/g, ', ') },
      { label: 'E-Mail', getter: r => r.fields?.[6] || '' },
      { label: 'Note', getter: r => r.fields?.[7] || '' },
    ];
  }
  if (cat >= 0x03 && cat <= 0x05) {
    return [
      { label: 'Date', getter: r => formatDate(r), className: 'col-date' },
      { label: 'Title', getter: r => ((r.fields?.[0] || '').split('\n')[0]) },
    ];
  }
  if (cat >= 0x06 && cat <= 0x08) {
    return [
      { label: 'P', getter: r => getTodoPriority(r), className: 'col-narrow' },
      { label: 'Done', getter: r => getTodoDone(r) ? '\u2713' : '', className: 'col-narrow' },
      { label: 'Todo', getter: r => r.fields?.[0] || '' },
      { label: 'Date', getter: r => formatDate(r), className: 'col-date' },
    ];
  }
  if ([0x09, 0x0A, 0x0B].includes(cat)) {
    return [
      { label: 'Date', getter: r => formatDate(r), className: 'col-date' },
      { label: 'Amount', getter: r => getExpenseAmount(r) },
      { label: 'Type', getter: r => getExpenseType(r) },
      { label: 'Payment', getter: r => getExpensePayment(r) },
      { label: 'Rcpt', getter: r => getExpenseReceipt(r) ? 'Y' : 'N', className: 'col-narrow' },
    ];
  }
  if (cat === 0x0D || cat === 0x0E) {
    return [
      { label: 'Date', getter: r => formatDate(r), className: 'col-date' },
      { label: 'Type', getter: r => scheduleTypes[getScheduleType(r) - 1] || `Type ${getScheduleType(r)}`, className: 'col-narrow' },
      { label: 'Description', getter: r => r.fields?.[0] || '' },
    ];
  }
  if (cat === 0x0F) {
    return [
      { label: 'Date', getter: r => formatDate(r), className: 'col-date' },
      { label: 'Description', getter: r => r.fields?.[0] || '' },
    ];
  }
  return [
    { label: 'Seq', getter: r => r.sequence },
    { label: 'Data', getter: r => (r.fields || []).join(', ') },
  ];
}

function formatDate(rec) {
  if (!rec.month) return '';
  return `${rec.year}-${String(rec.month).padStart(2, '0')}-${String(rec.day).padStart(2, '0')}`;
}

// -- Editor --

function openEditor(rec) {
  // For "+ Add" button — insert editor row at end of table or create standalone
  const list = document.querySelector('.record-list');
  if (!list) return;
  const table = list.querySelector('table');
  const columns = getColumnsForCategory(activeSubCat);
  const colspan = columns.length + 1;

  if (table) {
    // Remove any existing editor rows
    table.querySelectorAll('.editor-row').forEach(r => r.remove());
    const tbody = table.querySelector('tbody') || table;
    const editorTr = document.createElement('tr');
    editorTr.className = 'editor-row';
    const editorTd = document.createElement('td');
    editorTd.colSpan = colspan;
    buildEditorContent(editorTd, rec);
    editorTr.appendChild(editorTd);
    tbody.appendChild(editorTr);
    editorTr.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } else {
    // No table yet (empty list)
    list.innerHTML = '';
    const div = document.createElement('div');
    div.className = 'editor';
    buildEditorContent(div, rec);
    list.appendChild(div);
  }
}

function openEditorInline(rec, afterRow, colspan) {
  const tbody = afterRow.parentElement;
  // Remove any existing editor rows
  tbody.querySelectorAll('.editor-row').forEach(r => r.remove());

  const editorTr = document.createElement('tr');
  editorTr.className = 'editor-row';
  const editorTd = document.createElement('td');
  editorTd.colSpan = colspan;
  buildEditorContent(editorTd, rec);
  editorTr.appendChild(editorTd);
  afterRow.after(editorTr);
  editorTr.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function buildEditorContent(container, rec) {
  editingRecord = rec;
  const isNew = !rec;
  const cat = activeSubCat;

  const editor = document.createElement('div');
  editor.className = 'editor';

  const title = document.createElement('h3');
  title.textContent = isNew ? `New ${CAT_NAMES[cat] || 'Record'}` : `Edit ${CAT_NAMES[cat] || 'Record'} #${rec.sequence}`;
  editor.appendChild(title);

  const form = document.createElement('form');
  form.onsubmit = (e) => { e.preventDefault(); saveEditor(form, cat, rec); };

  if (cat <= 0x02) {
    const names = P.TELEPHONE_FIELD_NAMES;
    const values = rec ? rec.fields : [];
    for (let i = 0; i < names.length; i++) {
      addField(form, names[i], values[i] || '', i === 5 || i === 7 ? 'textarea' : 'text');
    }
  } else if (cat >= 0x03 && cat <= 0x05) {
    addField(form, 'Date', rec ? formatDate(rec) : today(), 'date');
    const text = rec?.fields?.[0] || '';
    const nl = text.indexOf('\n');
    addField(form, 'Title', nl >= 0 ? text.substring(0, nl) : text, 'text');
    addField(form, 'Data', nl >= 0 ? text.substring(nl + 1) : '', 'textarea');
  } else if (cat >= 0x06 && cat <= 0x08) {
    addField(form, 'Date', rec ? formatDate(rec) : today(), 'date');
    addSelect(form, 'Priority', [1, 2, 3, 4, 5, 6, 7, 8].map(n => ({ value: n, label: `${n}` })), rec ? getTodoPriority(rec) : 1);
    addField(form, 'Todo', rec?.fields?.[0] || '', 'text');
    addCheckbox(form, 'Done', rec ? getTodoDone(rec) : false);
  } else if ([0x09, 0x0A, 0x0B].includes(cat)) {
    addField(form, 'Date', rec ? formatDate(rec) : today(), 'date');
    addSelect(form, 'Type', EXPENSE_TYPES.map((t, i) => ({ value: i, label: t })), rec ? EXPENSE_TYPES.indexOf(getExpenseType(rec)) : 0);
    addSelect(form, 'Payment', EXPENSE_PAYMENTS.map((p, i) => ({ value: i, label: p })), rec ? EXPENSE_PAYMENTS.indexOf(getExpensePayment(rec)) : 0);
    addField(form, 'Amount', rec ? getExpenseAmount(rec) : '0.00', 'text');
    addCheckbox(form, 'Receipt', rec ? getExpenseReceipt(rec) : false);
    addField(form, 'Description', rec?.fields?.[0] || '', 'text');
  } else if (cat === 0x0D || cat === 0x0E) {
    addField(form, 'Date', rec ? formatDate(rec) : today(), 'date');
    addSelect(form, 'ScheduleType', scheduleTypes.map((t, i) => ({ value: i + 1, label: t })), rec ? getScheduleType(rec) : 1);
    addField(form, 'Description', rec?.fields?.[0] || '', 'text');
    if (cat === 0x0E) {
      const startH = rec?.rawPrefix?.[0] || 0;
      const startM = rec?.sequence || 0;
      const endH = rec?.rawPrefix?.[2] || 0;
      const endM = rec?.rawPrefix?.[1] || 0;
      addField(form, 'Start', `${String(startH).padStart(2,'0')}:${String(startM).padStart(2,'0')}`, 'time');
      addField(form, 'End', `${String(endH).padStart(2,'0')}:${String(endM).padStart(2,'0')}`, 'time');
    }
  } else if (cat === 0x0F) {
    addField(form, 'Month', rec ? rec.month : 1, 'number');
    addField(form, 'Day', rec ? rec.day : 1, 'number');
    addField(form, 'Description', rec?.fields?.[0] || '', 'text');
  } else {
    addField(form, 'Data', (rec?.fields || []).join('\n'), 'textarea');
  }

  const buttons = document.createElement('div');
  buttons.className = 'editor-buttons';

  const saveBtn = document.createElement('button');
  saveBtn.type = 'submit';
  saveBtn.className = 'btn btn-primary';
  saveBtn.textContent = isNew ? 'Add' : 'Save';
  buttons.appendChild(saveBtn);

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'btn';
  cancelBtn.textContent = 'Cancel';
  cancelBtn.onclick = () => {
    editingRecord = null;
    const editorRow = container.closest('.editor-row');
    if (editorRow) editorRow.remove();
    else container.innerHTML = '';
  };
  buttons.appendChild(cancelBtn);

  form.appendChild(buttons);
  editor.appendChild(form);
  container.appendChild(editor);
}

async function saveEditor(form, cat, existingRec) {
  const data = new FormData(form);
  const get = (name) => data.get(name) || '';

  const recs = records[cat] || [];
  const nextSeq = existingRec ? existingRec.sequence : (recs.length ? Math.max(...recs.map(r => r.sequence)) + 1 : 0);

  const rec = {
    category: cat,
    sequence: nextSeq,
    day: 0, month: 0, year: 0,
    rawPrefix: existingRec?.rawPrefix ? (existingRec.rawPrefix instanceof Uint8Array ? existingRec.rawPrefix : new Uint8Array(existingRec.rawPrefix)) : new Uint8Array(PREFIX_SIZES[cat] || 0),
    fields: [],
  };

  if (cat <= 0x02) {
    rec.fields = P.TELEPHONE_FIELD_NAMES.map(name => get(name));
  } else if (cat >= 0x03 && cat <= 0x05) {
    parseDateInto(rec, get('Date'));
    const title = get('Title');
    const body = get('Data');
    rec.fields = [body ? title + '\n' + body : title];
  } else if (cat >= 0x06 && cat <= 0x08) {
    parseDateInto(rec, get('Date'));
    const priority = parseInt(get('Priority')) - 1;
    const done = data.has('Done') ? 0x08 : 0x00;
    rec.rawPrefix = new Uint8Array([priority, done, 0, 0, 0]);
    rec.fields = [get('Todo')];
  } else if ([0x09, 0x0A, 0x0B].includes(cat)) {
    parseDateInto(rec, get('Date'));
    const typeIdx = parseInt(get('Type'));
    const payIdx = parseInt(get('Payment'));
    const receipt = data.has('Receipt') ? 0x00 : 0x01;
    const bcd = encodeBcdAmount(get('Amount') || '0.00');
    const prefix = new Uint8Array(12);
    prefix[0] = payIdx;
    prefix[1] = typeIdx;
    prefix[2] = receipt;
    prefix.set(bcd, 3);
    rec.rawPrefix = prefix;
    rec.fields = [get('Description')];
  } else if (cat === 0x0D || cat === 0x0E) {
    parseDateInto(rec, get('Date'));
    const schType = parseInt(get('ScheduleType')) - 1;
    if (cat === 0x0E) {
      const [sh, sm] = (get('Start') || '00:00').split(':').map(Number);
      const [eh, em] = (get('End') || '00:00').split(':').map(Number);
      rec.sequence = sm;
      const prefix = new Uint8Array(11);
      prefix[0] = sh; prefix[1] = em; prefix[2] = eh;
      prefix[3] = 0; prefix[4] = 0xFF; prefix[5] = 0x24; prefix[6] = schType;
      rec.rawPrefix = prefix;
    } else {
      const prefix = new Uint8Array(5);
      prefix[0] = schType;
      rec.rawPrefix = prefix;
    }
    rec.fields = [get('Description')];
  } else if (cat === 0x0F) {
    rec.month = parseInt(get('Month')) || 1;
    rec.day = parseInt(get('Day')) || 1;
    rec.year = 2052; // 0xFC convention
    rec.fields = [get('Description')];
    if (!existingRec) rec.rawPrefix = new Uint8Array(11);
  } else {
    rec.fields = get('Data').split('\n');
  }

  // If editing, delete old first (sequence may differ)
  if (existingRec) {
    await store.deleteRecord(existingRec.category, existingRec.recordIndex);
  }
  await store.saveRecord(rec);
  records = await store.loadRecords();
  setupTabs();
  renderTab();
}

function parseDateInto(rec, dateStr) {
  if (!dateStr) return;
  const [y, m, d] = dateStr.split('-').map(Number);
  rec.year = y; rec.month = m; rec.day = d;
}

function today() {
  return new Date().toISOString().split('T')[0];
}

// -- Form helpers --

function addField(form, label, value, type) {
  const group = document.createElement('div');
  group.className = 'form-group';
  const lbl = document.createElement('label');
  lbl.textContent = label;
  group.appendChild(lbl);
  if (type === 'textarea') {
    const ta = document.createElement('textarea');
    ta.name = label;
    ta.value = value;
    ta.rows = 3;
    group.appendChild(ta);
  } else {
    const inp = document.createElement('input');
    inp.type = type;
    inp.name = label;
    inp.value = value;
    group.appendChild(inp);
  }
  form.appendChild(group);
}

function addSelect(form, label, options, selected) {
  const group = document.createElement('div');
  group.className = 'form-group';
  const lbl = document.createElement('label');
  lbl.textContent = label;
  group.appendChild(lbl);
  const sel = document.createElement('select');
  sel.name = label;
  for (const opt of options) {
    const o = document.createElement('option');
    o.value = opt.value;
    o.textContent = opt.label;
    if (opt.value == selected) o.selected = true;
    sel.appendChild(o);
  }
  group.appendChild(sel);
  form.appendChild(group);
}

function addCheckbox(form, label, checked) {
  const group = document.createElement('div');
  group.className = 'form-group form-check';
  const inp = document.createElement('input');
  inp.type = 'checkbox';
  inp.name = label;
  inp.checked = checked;
  inp.id = `chk-${label}`;
  group.appendChild(inp);
  const lbl = document.createElement('label');
  lbl.htmlFor = `chk-${label}`;
  lbl.textContent = label;
  group.appendChild(lbl);
  form.appendChild(group);
}

function editScheduleTypes() {
  const editor = document.getElementById('editor');
  if (!editor) return;
  editor.classList.remove('hidden');
  editor.innerHTML = '';

  const title = document.createElement('h3');
  title.textContent = 'Edit Schedule Type Names';
  editor.appendChild(title);

  const form = document.createElement('form');
  form.onsubmit = (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    for (let i = 0; i < 8; i++) {
      scheduleTypes[i] = fd.get(`type-${i}`) || `Type ${i + 1}`;
    }
    saveScheduleTypes();
    editor.classList.add('hidden');
    renderTab();
  };

  for (let i = 0; i < 8; i++) {
    addField(form, `Type ${i + 1}`, scheduleTypes[i], 'text');
    // Fix the name attr to use indexed key
    const input = form.lastElementChild.querySelector('input');
    if (input) input.name = `type-${i}`;
  }

  const buttons = document.createElement('div');
  buttons.className = 'editor-buttons';
  const saveBtn = document.createElement('button');
  saveBtn.type = 'submit';
  saveBtn.className = 'btn btn-primary';
  saveBtn.textContent = 'Save';
  buttons.appendChild(saveBtn);
  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'btn';
  cancelBtn.textContent = 'Cancel';
  cancelBtn.onclick = () => editor.classList.add('hidden');
  buttons.appendChild(cancelBtn);
  form.appendChild(buttons);
  editor.appendChild(form);
}

// -- Sync Panel --

function renderSyncPanel(container) {
  container.innerHTML = `
    <div class="sync-panel">
      <div class="sync-section">
        <h3>Device Connection</h3>
        <div class="sync-row">
          <button id="btn-connect" class="btn btn-primary">Connect</button>
          <button id="btn-disconnect" class="btn" disabled>Disconnect</button>
          <span id="conn-status" class="status-badge disconnected">Disconnected</span>
        </div>
      </div>
      <div class="sync-section">
        <h3>Sync</h3>
        <div class="sync-row">
          <button id="btn-pull" class="btn" disabled>Pull (Device → Browser)</button>
          <button id="btn-push" class="btn" disabled>Push (Browser → Device)</button>
        </div>
      </div>
      <div class="sync-section">
        <h3>Import / Export</h3>
        <div class="sync-row">
          <button id="btn-import" class="btn">Import JSON</button>
          <button id="btn-export" class="btn">Export JSON</button>
          <button id="btn-demo" class="btn">Load Demo Data</button>
          <button id="btn-clear" class="btn btn-danger">Clear Data</button>
          <input type="file" id="file-import" accept=".json" style="display:none">
        </div>
      </div>
      <div class="sync-section">
        <h3>Log</h3>
        <div id="sync-log" class="sync-log"></div>
      </div>
    </div>
  `;

  document.getElementById('btn-connect').onclick = doConnect;
  document.getElementById('btn-disconnect').onclick = doDisconnect;
  document.getElementById('btn-pull').onclick = doPull;
  document.getElementById('btn-push').onclick = doPush;
  document.getElementById('btn-export').onclick = doExport;
  document.getElementById('btn-import').onclick = () => document.getElementById('file-import').click();
  document.getElementById('file-import').onchange = doImport;
  document.getElementById('btn-demo').onclick = doLoadDemoData;
  document.getElementById('btn-clear').onclick = doClearData;
}

function syncLog(msg) {
  const log = document.getElementById('sync-log');
  if (!log) return;
  const line = document.createElement('div');
  line.textContent = `[${new Date().toLocaleTimeString()}] ${msg}`;
  log.appendChild(line);
  log.scrollTop = log.scrollHeight;
}

function updateStatus() {
  const badge = document.getElementById('conn-status');
  const btnConnect = document.getElementById('btn-connect');
  const btnDisconnect = document.getElementById('btn-disconnect');
  const btnPull = document.getElementById('btn-pull');
  const btnPush = document.getElementById('btn-push');
  if (!badge) return;

  const connected = serial.connected;
  badge.textContent = connected ? 'Connected' : 'Disconnected';
  badge.className = `status-badge ${connected ? 'connected' : 'disconnected'}`;
  if (btnConnect) btnConnect.disabled = connected;
  if (btnDisconnect) btnDisconnect.disabled = !connected;
  if (btnPull) btnPull.disabled = !connected;
  if (btnPush) btnPush.disabled = !connected;
}

async function doConnect() {
  try {
    syncLog('Requesting serial port...');
    await serial.requestPort();
    await serial.open();
    syncLog('Serial port opened (9600 8N2)');
    updateStatus();
  } catch (e) {
    syncLog(`Connect error: ${e.message}`);
  }
}

async function doDisconnect() {
  try {
    await serial.close();
    syncLog('Disconnected');
    updateStatus();
  } catch (e) {
    syncLog(`Disconnect error: ${e.message}`);
  }
}

async function doPull() {
  const session = new SyncSession(serial, syncLog);
  let count = 0;
  try {
    syncLog('Starting pull... put device in PCSync mode now');
    await session.negotiate();
    const grouped = await session.receiveRecords((rec) => {
      count++;
      syncLog(`Record ${count}: cat=0x${rec.category.toString(16).padStart(2, '0')} seq=${rec.sequence}`);
    });
    await session.disconnect();
    await store.saveRecords(grouped);
    await store.logSync('pull', count);
    records = await store.loadRecords();
    setupTabs();
    syncLog(`Pull complete: ${count} records saved`);
  } catch (e) {
    syncLog(`Pull error: ${e.message}`);
    try { await session.disconnect(); } catch (_) {}
  }
}

async function doPush() {
  const session = new SyncSession(serial, syncLog);
  try {
    syncLog('Starting push... put device in PCSync mode now');
    await session.negotiate();
    let count = 0;
    await session.pushRecords(records, () => { count++; });
    await session.disconnect();
    await store.logSync('push', count);
    syncLog(`Push complete: ${count} records sent`);
  } catch (e) {
    syncLog(`Push error: ${e.message}`);
    try { await session.disconnect(); } catch (_) {}
  }
}

async function doExport() {
  try {
    const json = await store.exportJSON();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `casio-sync-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    a.click();
    URL.revokeObjectURL(url);
    syncLog('Exported JSON');
  } catch (e) {
    syncLog(`Export error: ${e.message}`);
  }
}

async function doImport(e) {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const text = await file.text();
    const grouped = await store.importJSON(text);
    records = await store.loadRecords();
    const total = Object.values(records).reduce((s, r) => s + r.length, 0);
    setupTabs();
    syncLog(`Imported ${total} records from ${file.name}`);
  } catch (err) {
    syncLog(`Import error: ${err.message}`);
  }
  e.target.value = '';
}

// -- vCard --

function escapeVcard(s) {
  return (s || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
}

function unescapeVcard(s) {
  return (s || '').replace(/\\n/gi, '\n').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\');
}

function recToVcard(rec, version) {
  const name = rec.fields?.[0] || '';
  const phone1 = rec.fields?.[1] || '';
  const phone2 = rec.fields?.[2] || '';
  const phone3 = rec.fields?.[3] || '';
  const company = rec.fields?.[4] || '';
  const address = rec.fields?.[5] || '';
  const email = rec.fields?.[6] || '';
  const note = rec.fields?.[7] || '';

  const lines = [];
  lines.push('BEGIN:VCARD');
  lines.push(`VERSION:${version}`);

  if (version === '2.1') {
    lines.push(`N:${escapeVcard(name)};;;;`);
    lines.push(`FN:${escapeVcard(name)}`);
    if (phone1) lines.push(`TEL;PREF:${phone1}`);
    if (phone2) lines.push(`TEL:${phone2}`);
    if (phone3) lines.push(`TEL:${phone3}`);
    if (company) lines.push(`ORG:${escapeVcard(company)}`);
    if (address) {
      const parts = address.split('\n');
      lines.push(`ADR:;;${parts.map(escapeVcard).join(';')};;;;`);
    }
    if (email) lines.push(`EMAIL:${email}`);
    if (note) lines.push(`NOTE:${escapeVcard(note)}`);
  } else if (version === '3.0') {
    lines.push(`N:${escapeVcard(name)};;;;`);
    lines.push(`FN:${escapeVcard(name)}`);
    if (phone1) lines.push(`TEL;TYPE=PREF:${phone1}`);
    if (phone2) lines.push(`TEL:${phone2}`);
    if (phone3) lines.push(`TEL:${phone3}`);
    if (company) lines.push(`ORG:${escapeVcard(company)}`);
    if (address) {
      const parts = address.split('\n');
      lines.push(`ADR:;;${parts.map(escapeVcard).join(';')};;;;`);
    }
    if (email) lines.push(`EMAIL:${email}`);
    if (note) lines.push(`NOTE:${escapeVcard(note)}`);
  } else {
    // 4.0
    lines.push(`N:${escapeVcard(name)};;;;`);
    lines.push(`FN:${escapeVcard(name)}`);
    if (phone1) lines.push(`TEL;TYPE=pref;VALUE=text:${phone1}`);
    if (phone2) lines.push(`TEL;VALUE=text:${phone2}`);
    if (phone3) lines.push(`TEL;VALUE=text:${phone3}`);
    if (company) lines.push(`ORG:${escapeVcard(company)}`);
    if (address) {
      const parts = address.split('\n');
      lines.push(`ADR:;;${parts.map(escapeVcard).join(';')};;;;`);
    }
    if (email) lines.push(`EMAIL:${email}`);
    if (note) lines.push(`NOTE:${escapeVcard(note)}`);
  }

  lines.push('END:VCARD');
  return lines.join('\r\n');
}

function doVcardExport() {
  const allRecs = [];
  const group = TAB_GROUPS.telephone;
  for (const cat of group.cats) {
    for (const rec of (records[cat] || [])) allRecs.push(rec);
  }
  if (!allRecs.length) { alert('No telephone records to export'); return; }

  // Ask which version
  const version = prompt('vCard version to export (2.1, 3.0, or 4.0):', '3.0');
  if (!version || !['2.1', '3.0', '4.0'].includes(version)) return;

  const vcards = allRecs.map(r => recToVcard(r, version)).join('\r\n');
  const blob = new Blob([vcards], { type: 'text/vcard' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `casio-contacts-v${version}.vcf`;
  a.click();
  URL.revokeObjectURL(url);
}

function parseVcards(text) {
  const cards = [];
  const blocks = text.split(/(?=BEGIN:VCARD)/i);
  for (const block of blocks) {
    if (!/BEGIN:VCARD/i.test(block)) continue;
    const props = {};
    const tels = [];
    // Unfold continuation lines (RFC 2425)
    const unfolded = block.replace(/\r?\n[ \t]/g, '');
    const lines = unfolded.split(/\r?\n/);
    for (const line of lines) {
      const m = line.match(/^([^:]+):(.*)/);
      if (!m) continue;
      const key = m[1].toUpperCase().split(';')[0];
      const val = m[2];
      if (key === 'TEL') {
        tels.push(val);
      } else if (key === 'FN') {
        props.fn = unescapeVcard(val);
      } else if (key === 'N') {
        // N:Last;First;Middle;Prefix;Suffix or N:Full;;;;
        if (!props.fn) {
          const parts = val.split(';').map(unescapeVcard);
          props.fn = [parts[3], parts[1], parts[2], parts[0], parts[4]].filter(Boolean).join(' ').trim() || parts[0];
        }
      } else if (key === 'ORG') {
        props.org = unescapeVcard(val.split(';')[0]);
      } else if (key === 'ADR') {
        const parts = val.split(';').map(unescapeVcard).filter(Boolean);
        props.adr = parts.join('\n');
      } else if (key === 'EMAIL') {
        props.email = val;
      } else if (key === 'NOTE') {
        props.note = unescapeVcard(val);
      }
    }
    cards.push({
      name: props.fn || '',
      phone1: tels[0] || '',
      phone2: tels[1] || '',
      phone3: tels[2] || '',
      company: props.org || '',
      address: props.adr || '',
      email: props.email || '',
      note: props.note || '',
    });
  }
  return cards;
}

async function doVcardImport(file) {
  try {
    const text = await file.text();
    const cards = parseVcards(text);
    if (!cards.length) { alert('No contacts found in file'); return; }

    const cat = activeSubCat;
    const existing = records[cat] || [];
    let nextSeq = existing.length ? Math.max(...existing.map(r => r.sequence)) + 1 : 0;

    for (const card of cards) {
      const rec = {
        category: cat,
        sequence: nextSeq++,
        day: 0, month: 0, year: 0,
        rawPrefix: new Uint8Array(0),
        fields: [card.name, card.phone1, card.phone2, card.phone3,
                 card.company, card.address, card.email, card.note],
      };
      await store.saveRecord(rec);
    }

    records = await store.loadRecords();
    setupTabs();
    renderTab();
    alert(`Imported ${cards.length} contacts into ${CAT_NAMES[cat]}`);
  } catch (err) {
    alert(`Import error: ${err.message}`);
  }
}

function buildDemoData() {
  const grouped = {};

  // -- Telephone 1 (0x00): 3 contacts --
  grouped[0x00] = [
    { category: 0x00, day: 0, month: 0, year: 0, sequence: 0,
      rawPrefix: new Uint8Array(0),
      fields: ['ALICE JOHNSON', '555-0101', '555-0102', '555-0103',
               'ACME CORP', '123 MAIN ST\nSUITE 400\nNEW YORK NY 10001',
               'ALICE@ACME.COM', 'VP OF ENGINEERING'] },
    { category: 0x00, day: 0, month: 0, year: 0, sequence: 1,
      rawPrefix: new Uint8Array(0),
      fields: ['BOB MARTINEZ', '555-0201', '', '',
               'GLOBEX INC', '456 OAK AVE\nLOS ANGELES CA 90001',
               'BOB@GLOBEX.NET', 'SALES DIRECTOR'] },
    { category: 0x00, day: 0, month: 0, year: 0, sequence: 2,
      rawPrefix: new Uint8Array(0),
      fields: ['CAROL CHEN', '555-0301', '555-0302', '',
               'INITECH', '789 PINE RD\nSAN FRANCISCO CA 94102',
               'CAROL@INITECH.IO', 'CTO'] },
  ];

  // -- Telephone 2 (0x01): 3 personal contacts --
  grouped[0x01] = [
    { category: 0x01, day: 0, month: 0, year: 0, sequence: 0,
      rawPrefix: new Uint8Array(0),
      fields: ['DR EMILY SHAW', '555-0401', '', '',
               'CITY DENTAL', '100 HEALTH BLVD\nSUITE 5', '', 'DENTIST'] },
    { category: 0x01, day: 0, month: 0, year: 0, sequence: 1,
      rawPrefix: new Uint8Array(0),
      fields: ['FRANK PIZZA', '555-0501', '', '',
               '', '22 FOOD COURT\nDOWNTOWN', '', 'BEST PIZZA IN TOWN'] },
    { category: 0x01, day: 0, month: 0, year: 0, sequence: 2,
      rawPrefix: new Uint8Array(0),
      fields: ['HOME REPAIR GUY', '555-0601', '555-0602', '',
               'HANDY SERVICES', '15 TRADE ST', 'HANDY@FIX.COM', 'ASK FOR DAN'] },
  ];

  // -- Telephone 3 (0x02): 3 emergency/utility contacts --
  grouped[0x02] = [
    { category: 0x02, day: 0, month: 0, year: 0, sequence: 0,
      rawPrefix: new Uint8Array(0),
      fields: ['PLUMBER 24HR', '555-0701', '', '',
               'RAPID PLUMBING', '88 WATER ST', 'INFO@RAPIDPLUMB.COM', 'EMERGENCY LINE'] },
    { category: 0x02, day: 0, month: 0, year: 0, sequence: 1,
      rawPrefix: new Uint8Array(0),
      fields: ['AUTO INSURANCE', '800-555-0801', '555-0802', '',
               'SAFEGUARD INS', 'PO BOX 9000\nHARTFORD CT 06101',
               'CLAIMS@SAFEGUARD.COM', 'POLICY NO 4419283'] },
    { category: 0x02, day: 0, month: 0, year: 0, sequence: 2,
      rawPrefix: new Uint8Array(0),
      fields: ['LANDLORD OFFICE', '555-0901', '', '',
               'GREENFIELD MGMT', '50 PARK AVE\nAPT OFFICE',
               '', 'CALL BEFORE 5PM'] },
  ];

  // -- Memo 1 (0x03): 3 memos --
  grouped[0x03] = [
    { category: 0x03, day: 15, month: 3, year: 2026, sequence: 0,
      rawPrefix: new Uint8Array([0, 0, 0]),
      fields: ['MEETING NOTES\nDiscussed Q2 targets\nAction items pending\nFollow up next week'] },
    { category: 0x03, day: 20, month: 3, year: 2026, sequence: 1,
      rawPrefix: new Uint8Array([0, 0, 0]),
      fields: ['GROCERY LIST\nMilk, eggs, bread\nCoffee beans\nOlive oil'] },
    { category: 0x03, day: 1, month: 4, year: 2026, sequence: 2,
      rawPrefix: new Uint8Array([0, 0, 0]),
      fields: ['PROJECT IDEAS\n1. Build weather station\n2. Learn piano\n3. Write blog post'] },
  ];

  // -- Memo 2 (0x04): 3 memos --
  grouped[0x04] = [
    { category: 0x04, day: 5, month: 3, year: 2026, sequence: 0,
      rawPrefix: new Uint8Array([0, 0, 0]),
      fields: ['BOOK RECOMMENDATIONS\nDune by Frank Herbert\nNeuromancer by Gibson\nSnow Crash by Stephenson'] },
    { category: 0x04, day: 10, month: 3, year: 2026, sequence: 1,
      rawPrefix: new Uint8Array([0, 0, 0]),
      fields: ['WIFI PASSWORDS\nHome: sunflower42\nOffice: c0rpnet!\nCafe: guest2026'] },
    { category: 0x04, day: 18, month: 3, year: 2026, sequence: 2,
      rawPrefix: new Uint8Array([0, 0, 0]),
      fields: ['PACKING LIST TOKYO\nPassport, adaptor\nUmbrella, walking shoes\nPhrasebook'] },
  ];

  // -- Memo 3 (0x05): 3 memos --
  grouped[0x05] = [
    { category: 0x05, day: 1, month: 1, year: 2026, sequence: 0,
      rawPrefix: new Uint8Array([0, 0, 0]),
      fields: ['NEW YEAR RESOLUTIONS\nExercise 3x week\nRead 24 books\nLearn Japanese'] },
    { category: 0x05, day: 14, month: 2, year: 2026, sequence: 1,
      rawPrefix: new Uint8Array([0, 0, 0]),
      fields: ['RECIPE CARBONARA\n200g guanciale\n4 eggs, 100g pecorino\nBlack pepper, no cream'] },
    { category: 0x05, day: 28, month: 2, year: 2026, sequence: 2,
      rawPrefix: new Uint8Array([0, 0, 0]),
      fields: ['SERVER RACK INVENTORY\nSlot 1: Web proxy\nSlot 2: Database\nSlot 3: Backup NAS'] },
  ];

  // -- Todo 1 (0x06): 3 todos with varying priority --
  grouped[0x06] = [
    { category: 0x06, day: 10, month: 4, year: 2026, sequence: 0,
      rawPrefix: new Uint8Array([0, 0x00, 0, 0, 0]), // priority 1, not done
      fields: ['FILE TAX RETURNS BEFORE DEADLINE'] },
    { category: 0x06, day: 12, month: 4, year: 2026, sequence: 1,
      rawPrefix: new Uint8Array([2, 0x00, 0, 0, 0]), // priority 3, not done
      fields: ['SCHEDULE CAR MAINTENANCE'] },
    { category: 0x06, day: 5, month: 4, year: 2026, sequence: 2,
      rawPrefix: new Uint8Array([7, 0x08, 0, 0, 0]), // priority 8, done
      fields: ['ORDER NEW BUSINESS CARDS'] },
  ];

  // -- Todo 2 (0x07): 3 todos --
  grouped[0x07] = [
    { category: 0x07, day: 15, month: 4, year: 2026, sequence: 0,
      rawPrefix: new Uint8Array([1, 0x00, 0, 0, 0]), // priority 2, not done
      fields: ['RENEW PASSPORT'] },
    { category: 0x07, day: 20, month: 4, year: 2026, sequence: 1,
      rawPrefix: new Uint8Array([0, 0x00, 0, 0, 0]), // priority 1, not done
      fields: ['PAY ELECTRICITY BILL'] },
    { category: 0x07, day: 1, month: 3, year: 2026, sequence: 2,
      rawPrefix: new Uint8Array([4, 0x08, 0, 0, 0]), // priority 5, done
      fields: ['BACKUP LAPTOP TO NAS'] },
  ];

  // -- Todo 3 (0x08): 3 todos --
  grouped[0x08] = [
    { category: 0x08, day: 8, month: 5, year: 2026, sequence: 0,
      rawPrefix: new Uint8Array([0, 0x00, 0, 0, 0]),
      fields: ['BUY BIRTHDAY GIFT FOR MOM'] },
    { category: 0x08, day: 22, month: 5, year: 2026, sequence: 1,
      rawPrefix: new Uint8Array([3, 0x00, 0, 0, 0]),
      fields: ['CLEAN OUT GARAGE'] },
    { category: 0x08, day: 30, month: 4, year: 2026, sequence: 2,
      rawPrefix: new Uint8Array([6, 0x08, 0, 0, 0]), // done
      fields: ['SUBMIT EXPENSE REPORT Q1'] },
  ];

  // -- Expense 1 (0x09): 3 expenses --
  function expensePrefix(payIdx, typeIdx, receipt, amount) {
    const prefix = new Uint8Array(12);
    prefix[0] = payIdx;
    prefix[1] = typeIdx;
    prefix[2] = receipt ? 0x00 : 0x01;
    const bcd = encodeBcdAmount(amount);
    prefix.set(bcd, 3);
    return prefix;
  }

  grouped[0x09] = [
    { category: 0x09, day: 1, month: 4, year: 2026, sequence: 0,
      rawPrefix: expensePrefix(0, 0, true, '45.50'),  // Cash, Meals, receipt
      fields: ['BUSINESS LUNCH WITH CLIENT'] },
    { category: 0x09, day: 2, month: 4, year: 2026, sequence: 1,
      rawPrefix: expensePrefix(2, 1, true, '189.00'),  // Credit Card, Hotel, receipt
      fields: ['HOTEL DOWNTOWN ONE NIGHT'] },
    { category: 0x09, day: 3, month: 4, year: 2026, sequence: 2,
      rawPrefix: expensePrefix(2, 3, false, '12.75'),  // Credit Card, Phone, no receipt
      fields: ['INTERNATIONAL CALL'] },
  ];

  // -- Expense 2 (0x0A): 3 expenses --
  grouped[0x0A] = [
    { category: 0x0A, day: 5, month: 4, year: 2026, sequence: 0,
      rawPrefix: expensePrefix(0, 4, true, '32.00'),  // Cash, Fares, receipt
      fields: ['TAXI TO AIRPORT'] },
    { category: 0x0A, day: 6, month: 4, year: 2026, sequence: 1,
      rawPrefix: expensePrefix(2, 5, true, '125.00'),  // Credit Card, Entertainment, receipt
      fields: ['CLIENT DINNER THEATER'] },
    { category: 0x0A, day: 7, month: 4, year: 2026, sequence: 2,
      rawPrefix: expensePrefix(1, 6, false, '15.00'),  // Check, Tips, no receipt
      fields: ['BELLHOP AND VALET'] },
  ];

  // -- Expense 3 (0x0B): 3 expenses --
  grouped[0x0B] = [
    { category: 0x0B, day: 10, month: 4, year: 2026, sequence: 0,
      rawPrefix: expensePrefix(2, 2, true, '89.50'),  // Credit Card, Car, receipt
      fields: ['RENTAL CAR 1 DAY'] },
    { category: 0x0B, day: 11, month: 4, year: 2026, sequence: 1,
      rawPrefix: expensePrefix(0, 7, true, '22.30'),  // Cash, Miscellaneous, receipt
      fields: ['OFFICE SUPPLIES'] },
    { category: 0x0B, day: 12, month: 4, year: 2026, sequence: 2,
      rawPrefix: expensePrefix(3, 0, false, '67.80'),  // Other, Meals, no receipt
      fields: ['TEAM LUNCH FRIDAY'] },
  ];

  // -- Schedule date-only (0x0D): 3 events --
  grouped[0x0D] = [
    { category: 0x0D, day: 15, month: 4, year: 2026, sequence: 0,
      rawPrefix: new Uint8Array([0, 0, 0, 0, 0]), // type 0 = date-only
      fields: ['QUARTERLY BOARD MEETING'] },
    { category: 0x0D, day: 20, month: 4, year: 2026, sequence: 1,
      rawPrefix: new Uint8Array([0, 0, 0, 0, 0]),
      fields: ['DENTIST APPOINTMENT'] },
    { category: 0x0D, day: 25, month: 5, year: 2026, sequence: 2,
      rawPrefix: new Uint8Array([0, 0, 0, 0, 0]),
      fields: ['VACATION STARTS'] },
  ];

  // -- Schedule timed (0x0E): 3 timed events --
  // prefix: [startHour, endMin, endHour, alarmMin, alarmHour, 0x24, type, ...]
  grouped[0x0E] = [
    { category: 0x0E, day: 10, month: 4, year: 2026, sequence: 30, // seq = start minute
      rawPrefix: new Uint8Array([9, 0, 11, 0, 0xFF, 0x24, 0, 0, 0, 0, 0]),
      // 9:30 - 11:00, no alarm
      fields: ['TEAM STANDUP MEETING'] },
    { category: 0x0E, day: 11, month: 4, year: 2026, sequence: 0,
      rawPrefix: new Uint8Array([14, 30, 15, 50, 13, 0x24, 0, 0, 0, 0, 0]),
      // 14:00 - 15:30, alarm 13:50
      fields: ['PRESENTATION TO INVESTORS'] },
    { category: 0x0E, day: 12, month: 4, year: 2026, sequence: 0,
      rawPrefix: new Uint8Array([8, 0, 9, 0, 0xFF, 0x24, 0, 0, 0, 0, 0]),
      // 8:00 - 9:00, no alarm
      fields: ['MORNING YOGA CLASS'] },
  ];

  // -- Reminder (0x0F): 3 annual reminders --
  grouped[0x0F] = [
    { category: 0x0F, day: 14, month: 2, year: 2052, sequence: 0,
      rawPrefix: new Uint8Array(11),
      fields: ['VALENTINES DAY'] },
    { category: 0x0F, day: 25, month: 12, year: 2052, sequence: 1,
      rawPrefix: new Uint8Array(11),
      fields: ['CHRISTMAS DAY'] },
    { category: 0x0F, day: 1, month: 1, year: 2052, sequence: 2,
      rawPrefix: new Uint8Array(11),
      fields: ['NEW YEARS DAY'] },
  ];

  return grouped;
}

async function doClearData() {
  if (!confirm('Delete all records? This cannot be undone.')) return;
  try {
    await store.saveRecords({});
    records = {};
    setupTabs();
    syncLog('All data cleared');
  } catch (err) {
    syncLog(`Clear error: ${err.message}`);
  }
}

async function doLoadDemoData() {
  if (!confirm('This will replace all current records with demo data. Continue?')) return;
  try {
    const grouped = buildDemoData();
    await store.saveRecords(grouped);
    records = await store.loadRecords();
    const total = Object.values(records).reduce((s, r) => s + r.length, 0);
    setupTabs();
    syncLog(`Loaded ${total} demo records across ${Object.keys(records).length} categories`);
  } catch (err) {
    syncLog(`Demo data error: ${err.message}`);
  }
}
