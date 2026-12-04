(() => {
  'use strict';

  const PAGE_SIZE = 30;
  const CSV_SEP = ';';
  const TAP_DELAY = 300;

  const $ = id => document.getElementById(id);
  const pad = n => String(n).padStart(2, '0');
  const views = new Map();

  const createSession = (name = '', data = null) => ({
    name,
    loaded: Boolean(data),
    columns: data?.columns ?? [],
    rows: data?.rows ?? [],
    pending: [],
    deleted: new Set(),
    decided: new Set(),
    done: 0
  });

  let state = createSession();
  let ready = Promise.resolve();
  let learning = Promise.resolve();
  let loadToken = 0;
  let lastDecision = 0;
  let toastTimer;

  function formatDate(date) {
    if (Number.isNaN(date.getTime())) return '';
    const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
    const time = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
    return time === '00:00:00' ? day : `${day} ${time}`;
  }

  function text(value) {
    if (value == null || Number.isNaN(value)) return '';
    if (value instanceof Date) return formatDate(value);
    if (typeof value === 'object') return Object.values(value).map(text).join(' | ');
    return String(value);
  }

  const show = value => text(value) || '(vide)';
  const keyOf = (row, column) => Array.isArray(row) ? state.columns.indexOf(column) : column;
  const proposalKey = p => JSON.stringify([p.rowIndex, p.column, p.type]);

  function notify(message) {
    const toast = $('toast');
    toast.textContent = message;
    toast.hidden = false;
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.classList.remove('show');
      toast.hidden = true;
    }, 3500);
  }

  function report(label, error) {
    console.error(error);
    notify(`${label} : ${error?.message || error}`);
  }

  function renderBrain() {
    const brain = Brain.get() || {};
    const rules = Object.values(brain.learned_replacements || {})
      .reduce((total, map) => total + Object.keys(map).length, 0);
    const history = brain.feedback_history || [];
    const accepted = history.filter(entry => entry.accepted).length;
    const weights = Object.entries(brain.weights || {})
      .map(([name, value]) => `${name} ${Number(value).toFixed(2)}`)
      .join(' · ');
    const stats = $('brainStats');
    stats.style.whiteSpace = 'pre-line';
    stats.textContent = [
      `Règles apprises : ${rules}`,
      `Propositions bloquées : ${(brain.blacklist || []).length}`,
      `Décisions : ${history.length} (dont ${accepted} validées)`,
      weights && `Poids : ${weights}`
    ].filter(Boolean).join('\n');
  }

  function setProgress(percent) {
    const progress = $('progress');
    if (progress instanceof HTMLProgressElement) {
      progress.max = 100;
      progress.value = percent;
    } else {
      (progress.firstElementChild || progress).style.width = `${percent}%`;
      progress.setAttribute('aria-valuenow', percent);
    }
  }

  function clearCards() {
    views.forEach(card => card.remove());
    views.clear();
  }

  function syncCards() {
    const visible = new Set(state.pending.slice(0, PAGE_SIZE));
    views.forEach((card, proposal) => {
      if (visible.has(proposal)) return;
      card.remove();
      views.delete(proposal);
    });
    visible.forEach(proposal => {
      if (views.has(proposal)) return;
      const card = buildCard(proposal);
      views.set(proposal, card);
      $('cards').append(card);
    });
  }

  function refresh() {
    const total = state.done + state.pending.length;
    const percent = !state.loaded ? 0 : total ? Math.round(state.done / total * 100) : 100;
    $('errorCount').textContent = state.pending.length;
    $('doneCount').textContent = state.done;
    $('emptyState').hidden = state.pending.length > 0;
    $('downloadBtn').disabled = !state.loaded;
    if (state.loaded) {
      $('downloadBtn').hidden = false;
      $('fileName').textContent = state.name;
    }
    setProgress(percent);
    syncCards();
  }

  function buildCard(p) {
    const card = $('cardTpl').content.firstElementChild.cloneNode(true);
    const isRow = p.column === Cleaner.ROW;
    const isDelete = p.proposedValue === Cleaner.DELETE;
    const fields = {
      column: isRow ? 'Ligne entière' : p.column,
      type: p.type,
      oldValue: show(p.oldValue),
      proposedValue: isDelete ? 'Supprimer la ligne' : show(p.proposedValue),
      row: `Ligne ${p.rowIndex + 1}`,
      reason: p.reason,
      confidence: Number.isFinite(p.confidence) ? `${Math.round(p.confidence * 100)} %` : ''
    };
    card.querySelectorAll('[data-field]').forEach(element => {
      element.textContent = text(fields[element.dataset.field]);
    });

    const form = card.querySelector('form.edit');
    const input = form.querySelector('input[name="value"]');
    input.value = text(isDelete ? p.oldValue : p.proposedValue);
    const prefill = input.value;
    form.hidden = isRow || p.proposedValue !== p.oldValue;
    const editButton = card.querySelector('[data-action="edit"]');
    if (editButton) editButton.hidden = isRow;

    card.addEventListener('click', event => {
      const action = event.target.closest('[data-action]')?.dataset.action;
      if (!action) return;
      event.preventDefault();
      if (action === 'accept') decide(p, p.proposedValue);
      if (action === 'reject') decide(p, p.oldValue);
      if (action === 'edit' && !isRow) {
        form.hidden = !form.hidden;
        if (!form.hidden) input.focus();
      }
    });
    form.addEventListener('submit', event => {
      event.preventDefault();
      const untouched = input.value === prefill;
      const original = isDelete ? p.oldValue : p.proposedValue;
      decide(p, untouched ? original : input.value.trim());
    });
    return card;
  }

  function apply(p, value) {
    if (value === Cleaner.DELETE) {
      state.deleted.add(p.rowIndex);
      return;
    }
    const row = state.rows[p.rowIndex];
    if (row && p.column !== Cleaner.ROW) row[keyOf(row, p.column)] = value;
  }

  function decide(p, value) {
    const now = Date.now();
    if (!state.pending.includes(p) || now - lastDecision < TAP_DELAY) return;
    lastDecision = now;
    const accepted = value === Cleaner.DELETE || text(value) !== text(p.oldValue);
    if (accepted) apply(p, value);
    state.done += 1;
    state.decided.add(proposalKey(p));
    state.pending = state.pending.filter(other => {
      if (other === p) return false;
      if (!accepted || other.rowIndex !== p.rowIndex) return true;
      return value !== Cleaner.DELETE && other.column !== p.column;
    });
    refresh();
    memorize(p, value === p.proposedValue, value);

    if (!state.pending.length) notify('Terminé : téléchargez le fichier nettoyé');
  }

  function memorize(p, accepted, value) {
    learning = learning
      .then(() => ready)
      .then(() => Brain.learn(p, accepted, value))
      .then(renderBrain)
      .catch(error => report('Décision appliquée mais non mémorisée', error));
  }

  function analyze() {
    const proposals = Cleaner.analyze({ columns: state.columns, rows: state.rows }, Brain.get());
    state.pending = Brain.refine(proposals, state.rows)
      .filter(p => !state.deleted.has(p.rowIndex) && !state.decided.has(proposalKey(p)));
  }

  async function openFile(file) {
    const token = ++loadToken;
    notify('Analyse en cours…');
    try {
      await ready;
      await learning;
      const data = await Cleaner.parseFile(file);
      await new Promise(resolve => setTimeout(resolve, 30));
      if (token !== loadToken) return;
      const previous = state;
      state = createSession(file.name, data);
      try {
        analyze();
      } catch (error) {
        state = previous;
        throw error;
      }
      clearCards();
      refresh();
      notify(state.pending.length ? `${state.pending.length} proposition(s)` : 'Aucune erreur détectée');
    } catch (error) {
      if (token === loadToken) report('Lecture impossible', error);
    }
  }

  function csvCell(value) {
    const cell = text(value);
    return /[";,\r\n]|^\s|\s$/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;
  }

  function toCsv() {
    const lines = [state.columns];
    state.rows.forEach((row, index) => {
      if (!state.deleted.has(index)) lines.push(state.columns.map(column => row[keyOf(row, column)]));
    });
    return lines.map(line => line.map(csvCell).join(CSV_SEP)).join('\r\n');
  }

  function download() {
    if (!state.loaded) return;
    const link = document.createElement('a');
    const url = URL.createObjectURL(new Blob(['\uFEFF', toCsv()], { type: 'text/csv;charset=utf-8' }));
    link.href = url;
    link.download = `${state.name.replace(/\.[^.]+$/, '')}_nettoye.csv`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    notify('Fichier CSV téléchargé');
  }

  async function exportBrain() {
    try {
      await ready;
      await learning;
      await Brain.exportFile();
    } catch (error) {
      report('Export impossible', error);
    }
  }

  async function importBrain(input) {
    const file = input.files[0];
    if (!file) return;
    try {
      await ready;
      await learning;
      await Brain.importFile(file);
      renderBrain();
      if (state.loaded) {
        analyze();
        clearCards();
        refresh();
      }
      notify('Cerveau importé');
    } catch (error) {
      report('Import impossible', error);
    } finally {
      input.value = '';
    }
  }

  async function initBrain() {
    try {
      await Brain.init();
      renderBrain();
    } catch (error) {
      report('Mémoire locale indisponible', error);
    }
  }

  function start() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('sw.js').catch(error => console.error(error));
    }
    navigator.storage?.persist?.().catch(() => {});

    $('fileInput').addEventListener('change', event => {
      const file = event.target.files[0];
      event.target.value = '';
      if (file) openFile(file);
    });
    $('downloadBtn').addEventListener('click', download);
    $('exportBrainBtn').addEventListener('click', exportBrain);
    $('importBrainInput').addEventListener('change', event => importBrain(event.target));
    $('brainSheet').addEventListener('toggle', () => ready.then(renderBrain).catch(console.error));

    refresh();
    ready = initBrain();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
