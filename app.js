'use strict';

/* ================== НАСТРОЙКИ ==================
   Данные лежат в папке data/ в формате CSV (UTF-8, разделитель «,» или «;»).
   Чтобы обновить базу, замените эти файлы (можно редактировать в Excel). */
const CONFIG = {
  FILE_DRUGS: 'data/preparaty.csv',
  FILE_DOSES: 'data/doza.csv',
  MAX_OPTIONS: 40,
};

const state = {
  drugs: [],
  doses: [],
  symptoms: { 'кошка': [], 'собака': [] }, // [{label, norm}] по каждому животному
  options: [],
  active: -1,
  selected: null,
};

const $ = (id) => document.getElementById(id);
const els = {
  form: $('form'),
  weight: $('weight'),
  symptom: $('symptom'),
  list: $('symptom-list'),
  submit: $('submit'),
  error: $('form-error'),
  status: $('status'),
  results: $('results'),
};

/* ---------- вспомогательные функции ---------- */

function norm(s) {
  return String(s ?? '').toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
}

function toNum(v) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v === 'number') return v;
  const n = parseFloat(String(v).replace(',', '.'));
  return Number.isNaN(n) ? null : n;
}

function fmt(n) {
  return Number(n.toFixed(2)).toLocaleString('ru-RU', { maximumFractionDigits: 2 });
}

/* Склонение единиц: «1 таблетка», «2 таблетки», «5 таблеток», «0,5 таблетки» */
const UNIT_FORMS = [
  { stem: 'таблет', forms: ['таблетка', 'таблетки', 'таблеток'] },
  { stem: 'пипет', forms: ['пипетка', 'пипетки', 'пипеток'] },
];

function pluralIndex(n) {
  if (!Number.isInteger(n)) return 1; // дробное число: «0,5 таблетки»
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return 0;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return 1;
  return 2;
}

function unitLabel(value, unit) {
  const m = unit.match(/^(\S+)([\s\S]*)$/);
  if (!m) return unit;
  const first = norm(m[1]);
  const entry = UNIT_FORMS.find((u) => first.startsWith(u.stem));
  if (!entry) return unit;
  return entry.forms[pluralIndex(Number(value.toFixed(2)))] + m[2];
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function currentAnimal() {
  return document.querySelector('input[name="animal"]:checked').value;
}

function animalMatches(cell, animal) {
  return norm(cell).includes(animal);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/* ---------- загрузка данных из CSV ---------- */

function detectDelimiter(text) {
  const firstLine = text.split(/\r?\n/)[0];
  let inQ = false, commas = 0, semis = 0;
  for (const c of firstLine) {
    if (c === '"') inQ = !inQ;
    else if (!inQ && c === ',') commas++;
    else if (!inQ && c === ';') semis++;
  }
  return semis > commas ? ';' : ',';
}

function parseCsv(text) {
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1); // BOM
  const delim = detectDelimiter(text);
  const rows = [];
  let row = [], field = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false;
      } else field += c;
    } else if (c === '"') inQ = true;
    else if (c === delim) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => c !== ''));
}

async function loadCsv(url) {
  let res;
  try {
    res = await fetch(url, { cache: 'no-cache' });
  } catch (e) {
    throw new Error('Не удалось загрузить файл ' + url + '. Если страница открыта двойным щелчком (адрес начинается с file://), запустите её через локальный сервер: в папке сайта выполните «python -m http.server» и откройте http://localhost:8000.');
  }
  if (!res.ok) throw new Error(`Не найден файл ${url} (ошибка ${res.status}).`);
  return parseCsv(await res.text());
}

function mapHeaders(headerRow, spec, sheetName) {
  const headers = (headerRow || []).map(norm);
  const idx = {};
  for (const [key, prefix] of Object.entries(spec)) {
    idx[key] = headers.findIndex((h) => h.startsWith(prefix));
    if (idx[key] < 0) {
      throw new Error(`В файле ${sheetName} не найдена колонка «${prefix}».`);
    }
  }
  return idx;
}

function parseDrugs(values) {
  const i = mapHeaders(values[0], {
    name: 'название', animal: 'животное', category: 'категория',
    symptoms: 'симптомы', usage: 'применение', price: 'цена',
  }, CONFIG.FILE_DRUGS);

  return values.slice(1)
    .filter((r) => r[i.name])
    .map((r) => ({
      name: String(r[i.name]).trim(),
      animal: String(r[i.animal] ?? ''),
      category: String(r[i.category] ?? '').trim(),
      symptoms: String(r[i.symptoms] ?? '').split(';')
        .map((s) => s.trim()).filter(Boolean)
        .map((s) => ({ label: s, norm: norm(s) })),
      usage: String(r[i.usage] ?? '').trim(),
      price: toNum(r[i.price]),
    }));
}

function parseDoses(values) {
  const i = mapHeaders(values[0], {
    drug: 'препарат', animal: 'животное', age: 'возраст',
    from: 'вес больше', to: 'вес до', dose: 'доза',
    unit: 'единица', per: 'на сколько', comment: 'комментарий',
  }, CONFIG.FILE_DOSES);

  return values.slice(1)
    .filter((r) => r[i.drug] && r[i.animal])
    .map((r) => ({
      drug: String(r[i.drug]).trim(),
      animal: String(r[i.animal]),
      age: String(r[i.age] ?? '').trim(),
      from: toNum(r[i.from]),
      to: toNum(r[i.to]),
      dose: toNum(r[i.dose]),
      unit: String(r[i.unit] ?? '').trim(),
      per: toNum(r[i.per]),
      comment: String(r[i.comment] ?? '').trim(),
    }));
}

function buildSymptomIndex() {
  for (const animal of Object.keys(state.symptoms)) {
    const map = new Map();
    for (const d of state.drugs) {
      if (!animalMatches(d.animal, animal)) continue;
      for (const s of d.symptoms) if (!map.has(s.norm)) map.set(s.norm, s);
    }
    state.symptoms[animal] = [...map.values()]
      .sort((a, b) => a.label.localeCompare(b.label, 'ru'));
  }
}

/* ---------- выпадающий список симптомов ---------- */

function appendHighlighted(parent, text, tokens) {
  if (!tokens.length) { parent.textContent = text; return; }
  const re = new RegExp('(' + tokens.map(escapeRe).join('|') + ')', 'gi');
  text.split(re).forEach((part, k) => {
    if (k % 2 === 1) parent.appendChild(el('mark', '', part));
    else if (part) parent.appendChild(document.createTextNode(part));
  });
}

function openList() {
  els.list.hidden = false;
  els.symptom.setAttribute('aria-expanded', 'true');
}

function closeList() {
  els.list.hidden = true;
  els.symptom.setAttribute('aria-expanded', 'false');
  state.active = -1;
}

function renderOptions() {
  const q = norm(els.symptom.value);
  if (!q) { closeList(); return; }

  const tokens = q.split(' ');
  const rawTokens = els.symptom.value.toLowerCase().split(/\s+/).filter(Boolean);
  const score = (item) => {
    if (item.norm.startsWith(q)) return 0;
    return item.norm.split(/[\s,()]+/).some((w) => w.startsWith(tokens[0])) ? 1 : 2;
  };

  state.options = state.symptoms[currentAnimal()]
    .filter((item) => tokens.every((t) => item.norm.includes(t)))
    .sort((a, b) => score(a) - score(b) || a.label.localeCompare(b.label, 'ru'))
    .slice(0, CONFIG.MAX_OPTIONS);
  state.active = -1;

  els.list.replaceChildren();
  if (!state.options.length) {
    els.list.appendChild(el('li', 'empty', 'Ничего не найдено. Попробуйте другое слово.'));
  } else {
    state.options.forEach((item, k) => {
      const li = el('li');
      li.id = `opt-${k}`;
      li.setAttribute('role', 'option');
      appendHighlighted(li, item.label, rawTokens);
      // mousedown, чтобы выбор сработал до потери фокуса полем ввода
      li.addEventListener('mousedown', (e) => { e.preventDefault(); selectOption(k); });
      els.list.appendChild(li);
    });
  }
  openList();
}

function setActive(k) {
  const items = els.list.querySelectorAll('li[role="option"]');
  if (!items.length) return;
  state.active = (k + items.length) % items.length;
  items.forEach((li, n) => li.classList.toggle('active', n === state.active));
  const li = items[state.active];
  els.symptom.setAttribute('aria-activedescendant', li.id);
  li.scrollIntoView({ block: 'nearest' });
}

function selectOption(k) {
  const item = state.options[k];
  if (!item) return;
  state.selected = item;
  els.symptom.value = item.label;
  hideError();
  closeList();
}

/* ---------- расчёт дозы и вывод результатов ---------- */

function doseRowsFor(drug, animal) {
  return state.doses.filter((r) => norm(r.drug) === norm(drug.name) && animalMatches(r.animal, animal));
}

function inRange(row, w) {
  return (row.from === null || w > row.from) && (row.to === null || w <= row.to);
}

function renderDose(row, weight) {
  const box = el('div', 'dose');
  const main = el('div', 'dose-main');
  const meta = [];

  if (row.dose === null) {
    // доза не числовая (например, «комбинация пипеток»)
    main.appendChild(el('span', 'dose-unit', row.unit || 'см. комментарий'));
  } else {
    let value = row.dose;
    if (row.per) {
      value = (row.dose * weight) / row.per;
      meta.push(`Расчёт: ${fmt(row.dose)} на ${fmt(row.per)} кг × ${fmt(weight)} кг`);
    }
    main.appendChild(el('span', 'dose-num', fmt(value)));
    if (row.unit) main.appendChild(el('span', 'dose-unit', unitLabel(value, row.unit)));
  }
  box.appendChild(main);

  if (row.age && norm(row.age) !== 'любой') meta.unshift(`Возраст: ${row.age}`);
  if (meta.length) box.appendChild(el('div', 'dose-meta', meta.join(' · ')));
  if (row.comment) box.appendChild(el('div', 'dose-comment', row.comment));
  return box;
}

function renderDrug(drug, animal, weight) {
  const card = el('article', 'card drug');

  const head = el('div', 'drug-head');
  head.appendChild(el('h3', '', drug.name));
  // if (drug.price !== null) head.appendChild(el('span', 'price', `${fmt(drug.price)} ₽`));
  card.appendChild(head);

  const tags = el('div', 'tags');
  if (drug.category) tags.appendChild(el('span', 'tag', drug.category));
  card.appendChild(tags);

  const allRows = doseRowsFor(drug, animal);
  if (allRows.length) {
    card.appendChild(el('h4', 'section-title', `Доза при весе ${fmt(weight)} кг`));
    const rows = allRows.filter((r) => inRange(r, weight));
    if (rows.length) rows.forEach((r) => card.appendChild(renderDose(r, weight)));
    else card.appendChild(el('p', 'note', 'Для этого веса доза в таблице не указана.'));
  }

  if (drug.usage) {
    card.appendChild(el('h4', 'section-title', 'Применение'));
    card.appendChild(el('div', 'usage', drug.usage));
  }
  return card;
}

function showResults(animal, weight, symptom) {
  const found = state.drugs.filter((d) =>
    animalMatches(d.animal, animal) && d.symptoms.some((s) => s.norm === symptom.norm));

  els.results.replaceChildren();
  els.status.className = 'status';

  if (!found.length) {
    els.status.textContent = 'Для этого симптома ничего не найдено.';
    return;
  }
  els.status.textContent = '';
  els.results.appendChild(el('h2', 'results-title',
    `Подходящие препараты (${found.length}): ${animal}, ${fmt(weight)} кг, «${symptom.label}»`));
  found.forEach((d) => els.results.appendChild(renderDrug(d, animal, weight)));
  els.results.firstChild.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/* ---------- форма ---------- */

function showError(msg) { els.error.textContent = msg; els.error.hidden = false; }
function hideError() { els.error.hidden = true; }

function onSubmit(e) {
  e.preventDefault();
  hideError();
  const animal = currentAnimal();

  const weight = toNum(els.weight.value.trim());
  if (weight === null || weight <= 0 || weight > 200) {
    showError('Введите вес животного в килограммах, например 4,5.');
    els.weight.focus();
    return;
  }

  // симптом должен быть выбран из списка (или совпадать с ним точно)
  const typed = norm(els.symptom.value);
  let symptom = state.selected && norm(state.selected.label) === typed ? state.selected : null;
  if (!symptom) symptom = state.symptoms[animal].find((s) => s.norm === typed) || null;
  if (!symptom) {
    showError('Выберите симптом из выпадающего списка.');
    els.symptom.focus();
    return;
  }
  closeList();
  showResults(animal, weight, symptom);
}

function bindEvents() {
  els.form.addEventListener('submit', onSubmit);

  els.symptom.addEventListener('input', () => { state.selected = null; hideError(); renderOptions(); });
  els.symptom.addEventListener('focus', renderOptions);
  els.symptom.addEventListener('blur', closeList);
  els.symptom.addEventListener('keydown', (e) => {
    const open = !els.list.hidden;
    if (e.key === 'ArrowDown') { e.preventDefault(); if (!open) renderOptions(); setActive(state.active + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); if (open) setActive(state.active - 1); }
    else if (e.key === 'Enter' && open && state.active >= 0) { e.preventDefault(); selectOption(state.active); }
    else if (e.key === 'Escape') { closeList(); }
  });

  // при смене животного список симптомов другой
  document.querySelectorAll('input[name="animal"]').forEach((r) => r.addEventListener('change', () => {
    state.selected = null;
    hideError();
    if (document.activeElement === els.symptom) renderOptions();
  }));
}

async function init() {
  bindEvents();
  try {
    const [drugsRows, dosesRows] = await Promise.all([
      loadCsv(CONFIG.FILE_DRUGS), loadCsv(CONFIG.FILE_DOSES),
    ]);
    state.drugs = parseDrugs(drugsRows);
    state.doses = parseDoses(dosesRows);
    buildSymptomIndex();
    els.status.textContent = '';
    els.symptom.disabled = false;
    els.submit.disabled = false;
  } catch (e) {
    els.status.className = 'status error';
    els.status.textContent = e.message;
  }
}

document.addEventListener('DOMContentLoaded', init);
