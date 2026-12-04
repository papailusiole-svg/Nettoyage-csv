const Brain = (() => {
  "use strict";

  const DB_NAME = "nettoyeur";
  const STORE = "brain";
  const KEY = "cerveau";
  const HISTORY_MAX = 5000;
  const MIN_CONFIDENCE = 0.35;
  const MISSING = /^\s*(nan|null|undefined|n\/?a|-)?\s*$/i;
  const WEIGHT_KEYS = {
    duplicate: "duplicates", duplicates: "duplicates",
    fuzzy: "fuzzy", typo: "fuzzy",
    outlier: "outliers", outliers: "outliers",
    date: "dates", dates: "dates"
  };

  let db = null;
  let state = null;
  let ready = null;

  const fresh = () => ({
    version: 1,
    learned_replacements: {},
    blacklist: [],
    weights: { duplicates: 1, fuzzy: 1, outliers: 1, dates: 1 },
    feedback_history: []
  });

  const str = v => v === null || v === undefined ? "" : String(v);
  const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
  const round = v => Math.round(v * 100) / 100;
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const isObj = o => o !== null && typeof o === "object" && !Array.isArray(o);
  const weightKey = type => WEIGHT_KEYS[str(type).toLowerCase()];
  const banKey = (column, oldVal, proposal) => JSON.stringify([str(column), str(oldVal), str(proposal)]);
  const cellKey = (rowIndex, column) => JSON.stringify([rowIndex, str(column)]);

  const open = () => new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

  const run = (mode, action) => new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = action(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });

  const save = () => run("readwrite", s => s.put(state, KEY));

  const init = () => ready ||= (async () => {
    db = await open();
    state = sanitize(await run("readonly", s => s.get(KEY)));
    navigator.storage?.persist?.().catch(() => {});
  })().catch(error => {
    ready = null;
    throw error;
  });

  function getLearned(column, value) {
    const rules = state.learned_replacements;
    const col = str(column);
    const val = str(value);
    return own(rules, col) && own(rules[col], val) ? rules[col][val] : undefined;
  }

  function setRule(target, column, oldVal, value) {
    if (column === "__proto__" || oldVal === "__proto__") return;
    const rules = target.learned_replacements;
    if (!own(rules, column)) rules[column] = {};
    if (own(rules[column], value) && rules[column][value] === oldVal) delete rules[column][value];
    rules[column][oldVal] = value;
  }

  function removeRule(target, column, oldVal, value) {
    const rules = target.learned_replacements;
    if (!own(rules, column) || !own(rules[column], oldVal) || rules[column][oldVal] !== value) return;
    delete rules[column][oldVal];
    if (!Object.keys(rules[column]).length) delete rules[column];
  }

  function isBlacklisted(column, oldVal, proposal) {
    const key = banKey(column, oldVal, proposal);
    return state.blacklist.some(b => banKey(b.column, b.old_val, b.bad_proposal) === key);
  }

  function ban(target, column, oldVal, proposal) {
    unban(target, column, oldVal, proposal);
    target.blacklist.push({ column, old_val: oldVal, bad_proposal: proposal });
  }

  function unban(target, column, oldVal, proposal) {
    const key = banKey(column, oldVal, proposal);
    target.blacklist = target.blacklist.filter(b => banKey(b.column, b.old_val, b.bad_proposal) !== key);
  }

  function columnStats() {
    const stats = new Map();
    for (const f of state.feedback_history) {
      const s = stats.get(f.column) || { n: 0, ok: 0 };
      s.n++;
      if (f.accepted) s.ok++;
      stats.set(f.column, s);
    }
    return stats;
  }

  function score(proposal, stats = columnStats()) {
    const key = weightKey(proposal.type);
    const s = stats.get(str(proposal.column)) || { n: 0, ok: 0 };
    const trend = ((s.ok + 1) / (s.n + 2) - 0.5) * Math.min(s.n, 20) / 100;
    const base = (proposal.confidence ?? 0.5) * (key ? state.weights[key] : 1);
    return round(clamp(base + trend, 0, 0.99));
  }

  function thresholds() {
    const w = state.weights;
    return {
      fuzzyMinSimilarity: round(clamp(0.8 + (1 - w.fuzzy) * 0.2, 0.7, 0.95)),
      duplicateMinSimilarity: round(clamp(0.95 + (1 - w.duplicates) * 0.1, 0.9, 1)),
      iqrMultiplier: round(clamp(1.5 / w.outliers, 1, 3)),
      minConfidence: MIN_CONFIDENCE
    };
  }

  const fromRule = (rowIndex, column, oldValue, proposedValue) => ({
    id: 0, rowIndex, column, oldValue, proposedValue,
    type: "learned", reason: "Règle apprise", confidence: 0.99
  });

  function refine(proposals, rows = []) {
    const stats = columnStats();
    const banned = new Set(state.blacklist.map(b => banKey(b.column, b.old_val, b.bad_proposal)));
    const taken = new Set();
    const out = [];

    for (const p of proposals) {
      const duplicate = weightKey(p.type) === "duplicates";
      const cell = cellKey(p.rowIndex, p.column);
      const rule = duplicate ? undefined : getLearned(p.column, p.oldValue);
      if (rule !== undefined) {
        if (!taken.has(cell)) out.push(fromRule(p.rowIndex, p.column, p.oldValue, rule));
        taken.add(cell);
        continue;
      }
      if (banned.has(banKey(p.column, p.oldValue, p.proposedValue))) continue;
      const confidence = score(p, stats);
      if (confidence >= MIN_CONFIDENCE) out.push({ ...p, confidence });
    }

    const columns = Object.keys(state.learned_replacements);
    rows.forEach((row, rowIndex) => {
      for (const column of columns) {
        if (!own(row, column) || taken.has(cellKey(rowIndex, column))) continue;
        const rule = getLearned(column, row[column]);
        if (rule !== undefined) out.push(fromRule(rowIndex, column, row[column], rule));
      }
    });

    return out.map((p, i) => ({ ...p, id: i + 1 }));
  }

  async function learn(proposal, accepted, finalValue) {
    await init();
    const column = str(proposal.column);
    const oldVal = str(proposal.oldValue);
    const proposed = str(proposal.proposedValue);
    const final = accepted ? proposed : str(finalValue ?? oldVal);
    const ok = final === proposed;
    const key = weightKey(proposal.type);
    const teachable = key !== "duplicates" && !MISSING.test(oldVal) && final !== oldVal && !(ok && key === "outliers");

    if (ok) {
      unban(state, column, oldVal, proposed);
    } else {
      ban(state, column, oldVal, proposed);
      removeRule(state, column, oldVal, proposed);
      if (final !== oldVal) unban(state, column, oldVal, final);
    }
    if (teachable) setRule(state, column, oldVal, final);
    if (key) state.weights[key] = round(clamp(state.weights[key] + (ok ? 0.05 : -0.08), 0.5, 1.5));

    state.feedback_history.push({ date: new Date().toISOString(), column, old: oldVal, proposed, final, accepted: ok });
    state.feedback_history.splice(0, state.feedback_history.length - HISTORY_MAX);
    await save();
  }

  function sanitize(raw) {
    const out = fresh();
    if (!isObj(raw)) return out;

    if (isObj(raw.learned_replacements)) {
      for (const [column, map] of Object.entries(raw.learned_replacements)) {
        if (!isObj(map)) continue;
        for (const [oldVal, value] of Object.entries(map)) setRule(out, column, oldVal, str(value));
      }
    }
    if (Array.isArray(raw.blacklist)) {
      for (const b of raw.blacklist.filter(isObj)) ban(out, str(b.column), str(b.old_val), str(b.bad_proposal));
    }
    for (const k of Object.keys(out.weights)) {
      const v = raw.weights?.[k];
      if (Number.isFinite(v)) out.weights[k] = clamp(v, 0.5, 1.5);
    }
    if (Array.isArray(raw.feedback_history)) {
      out.feedback_history = raw.feedback_history.filter(isObj).slice(-HISTORY_MAX).map(f => ({
        date: str(f.date), column: str(f.column), old: str(f.old),
        proposed: str(f.proposed), final: str(f.final), accepted: f.accepted === true
      }));
    }
    return out;
  }

  function merge(base, incoming) {
    const out = structuredClone(base);
    for (const b of incoming.blacklist) {
      removeRule(out, b.column, b.old_val, b.bad_proposal);
      ban(out, b.column, b.old_val, b.bad_proposal);
    }
    for (const [column, map] of Object.entries(incoming.learned_replacements)) {
      for (const [oldVal, value] of Object.entries(map)) {
        unban(out, column, oldVal, value);
        setRule(out, column, oldVal, value);
      }
    }
    out.weights = { ...incoming.weights };
    const unique = new Map([...out.feedback_history, ...incoming.feedback_history].map(f => [JSON.stringify(f), f]));
    out.feedback_history = [...unique.values()].sort((a, b) => a.date.localeCompare(b.date)).slice(-HISTORY_MAX);
    return out;
  }

  async function exportFile() {
    await init();
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    Object.assign(document.createElement("a"), { href: url, download: "cerveau.json" }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function importFile(file, mode = "merge") {
    await init();
    const raw = JSON.parse(await file.text());
    if (!isObj(raw) || raw.version !== 1) throw new Error("cerveau.json invalide");
    const incoming = sanitize(raw);
    state = mode === "replace" ? incoming : merge(state, incoming);
    await save();
  }

  async function reset() {
    await init();
    state = fresh();
    await save();
  }

  const get = () => structuredClone(state);

  return { init, get, getLearned, isBlacklisted, thresholds, score, refine, learn, exportFile, importFile, reset };
})();
