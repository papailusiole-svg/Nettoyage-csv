const Cleaner = (() => {
  const XLSX_URL = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js';
  const ROW = '__row__';
  const DELETE = '__DELETE__';
  const WEIGHT = { duplicate: 'duplicates', fuzzy: 'fuzzy', outlier: 'outliers', date: 'dates' };
  const MONTHS = ['janvier', 'fevrier', 'mars', 'avril', 'mai', 'juin', 'juillet', 'aout', 'septembre', 'octobre', 'novembre', 'decembre'];
  const NUM = /^[+-]?(\d+([.,]\d+)?|\d{1,3}( \d{3})+([.,]\d+)?|\d{1,3}(\.\d{3})+,\d+|\d{1,3}(\.\d{3}){2,}|\d{1,3}(,\d{3})+\.\d+|\d{1,3}(,\d{3}){2,})$/;
  const CURRENCY = /^(F\s?CFA|CFA|XOF|EUR|USD|[€$£%])|(F\s?CFA|CFA|XOF|EUR|USD|[€$£%])$/gi;

  const pad = n => String(n).padStart(2, '0');
  const round = n => Math.round(n * 100) / 100;
  const clean = v => v.trim().replace(/\s+/g, ' ');
  const norm = v => clean(v).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const isMissing = v => /^(|nan|null|none|n\/a|na|#n\/a|-|\?)$/i.test(v.trim());

  const toTable = matrix => {
    const [head = [], ...body] = matrix.filter(r => r.some(v => String(v ?? '').trim() !== ''));
    const width = body.reduce((m, r) => Math.max(m, r.length), head.length);
    const columns = [];
    for (let i = 0; i < width; i++) {
      const base = String(head[i] ?? '').trim() || `colonne_${i + 1}`;
      let name = base, n = 2;
      while (columns.includes(name) || name === ROW) name = `${base}_${n++}`;
      columns.push(name);
    }
    return { columns, rows: body.map(r => Object.fromEntries(columns.map((c, i) => [c, String(r[i] ?? '')]))) };
  };

  const parseCSV = input => {
    const text = input.replace(/^\uFEFF/, '');
    const head = (text.match(/^.*\S.*$/m)?.[0] ?? '').replace(/"[^"]*"/g, '');
    const delimiter = [';', ',', '\t', '|'].sort((a, b) => head.split(b).length - head.split(a).length)[0];
    if (globalThis.Papa) return toTable(Papa.parse(text, { delimiter }).data);
    const matrix = [];
    let row = [], cell = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (c !== '"') cell += c;
        else if (text[i + 1] === '"') { cell += '"'; i++; }
        else quoted = false;
      } else if (c === '"' && !cell) quoted = true;
      else if (c === delimiter) { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        matrix.push([...row, cell]);
        row = []; cell = '';
      } else cell += c;
    }
    if (cell || row.length) matrix.push([...row, cell]);
    return toTable(matrix);
  };

  const decode = buffer => {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
    catch { return new TextDecoder('windows-1252').decode(buffer); }
  };

  const loadXLSX = () => globalThis.XLSX ? Promise.resolve() : new Promise((resolve, reject) => {
    const script = Object.assign(document.createElement('script'), {
      src: XLSX_URL,
      onload: resolve,
      onerror: () => { script.remove(); reject(new Error('SheetJS indisponible')); }
    });
    document.head.append(script);
  });

  const parseExcel = async buffer => {
    await loadXLSX();
    const book = XLSX.read(buffer, { type: 'array', cellNF: true });
    const sheet = book.Sheets[book.SheetNames[0]];
    const date1904 = !!book.Workbook?.WBProps?.date1904;
    for (const [key, cell] of Object.entries(sheet)) {
      if (key[0] === '!' || cell.t !== 'n' || !cell.z || !XLSX.SSF.is_date(cell.z)) continue;
      if (cell.v >= 1) {
        const d = XLSX.SSF.parse_date_code(cell.v, { date1904 });
        cell.v = `${d.y}-${pad(d.m)}-${pad(d.d)}${d.H || d.M ? ` ${pad(d.H)}:${pad(d.M)}` : ''}`;
      } else cell.v = cell.w;
      cell.t = 's';
    }
    return toTable(XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' }));
  };

  const parseFile = async file => {
    const buffer = await file.arrayBuffer();
    return /\.(xlsx|xlsm|xlsb|xls|ods)$/i.test(file.name) ? parseExcel(buffer) : parseCSV(decode(buffer));
  };

  const toNumber = v => {
    const s = v.trim().replace(CURRENCY, '').trim().replace(/\s/g, ' ');
    if (!NUM.test(s) || /^[+-]?0\d|^\+\d{8,}$/.test(s)) return null;
    let n = s.replace(/ /g, '');
    const dec = n.lastIndexOf(',') > n.lastIndexOf('.') ? ',' : '.';
    n = n.split(dec === ',' ? '.' : ',').join('');
    if (n.split(dec).length > 2) n = n.split(dec).join('');
    return n.replace(',', '.').replace(/^\+/, '');
  };

  const monthNumber = word => {
    const found = MONTHS.flatMap((m, i) => m.startsWith(word) ? [i + 1] : []);
    return word.length > 2 && found.length === 1 ? found[0] : 0;
  };

  const parseDate = v => {
    const s = norm(v).replace(/^1er /, '1 ');
    let m, y, mo, d, time, conf = 0.95;
    if ((m = s.match(/^(\d{4})([-/.])(\d{1,2})\2(\d{1,2})(?:[ t](\d{1,2}:\d{2}\S*))?$/))) {
      [, y, , mo, d, time] = m;
    } else if ((m = s.match(/^(\d{1,2})([-/.])(\d{1,2})\2(\d{4}|\d{2})(?:[ t](\d{1,2}:\d{2}\S*))?$/))) {
      [, d, , mo, y, time] = m;
      if (+mo > 12 && +d <= 12) { [d, mo] = [mo, d]; conf = 0.7; }
      else if (+d <= 12 && +d !== +mo) conf = 0.75;
      if (y.length === 2) {
        y = +y + (+y > new Date().getFullYear() % 100 + 10 ? 1900 : 2000);
        conf = Math.min(conf, 0.7);
      }
    } else if ((m = s.match(/^(\d{1,2}) ([a-z]+)\.? (\d{4})$/)) && monthNumber(m[2])) {
      [, d, , y] = m;
      mo = monthNumber(m[2]);
    } else return null;
    const test = new Date(Date.UTC(+y, mo - 1, +d));
    if (test.getUTCMonth() !== mo - 1 || test.getUTCDate() !== +d) return { value: null };
    if (/^\d{4}-\d{2}-\d{2}([ T]|$)/.test(v)) return { value: v, conf };
    return { value: `${y}-${pad(mo)}-${pad(d)}${time ? ` ${time.toUpperCase()}` : ''}`, conf };
  };

  const levenshtein = (a, b) => {
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      for (let j = 1; j <= b.length; j++)
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] !== b[j - 1]));
      prev = cur;
    }
    return prev[b.length];
  };

  const quantile = (sorted, q) => {
    const p = (sorted.length - 1) * q, low = Math.floor(p);
    return sorted[low] + (sorted[Math.ceil(p)] - sorted[low]) * (p - low);
  };

  const closest = (key, count, frequent) => {
    if (key.length > 60) return null;
    let best = null;
    for (const [other, group] of frequent) {
      const length = Math.max(key.length, other.length);
      const max = length < 6 ? 1 : 2;
      if (other === key || length < 4 || group.count < count * 3 || Math.abs(key.length - other.length) > max) continue;
      if (key.replace(/\D/g, '') !== other.replace(/\D/g, '')) continue;
      const distance = levenshtein(key, other);
      if (distance <= max && (!best || distance < best.distance))
        best = { value: group.best, distance, conf: Math.min(0.95, 1 - distance / length) };
    }
    return best;
  };

  const groupText = values => {
    const groups = new Map();
    for (const v of values) {
      const key = norm(v), form = clean(v);
      const group = groups.get(key) || { count: 0, forms: new Map() };
      group.count++;
      group.forms.set(form, (group.forms.get(form) || 0) + 1);
      groups.set(key, group);
    }
    const score = ([form, count]) => count + (/^\p{Lu}\p{Ll}/u.test(form) ? 0.5 : 0);
    groups.forEach(g => { g.best = [...g.forms].sort((a, b) => score(b) - score(a))[0][0]; });
    const frequent = [...groups].filter(([, g]) => g.count >= 3).sort((a, b) => b[1].count - a[1].count).slice(0, 200);
    groups.forEach((g, key) => { g.near = closest(key, g.count, frequent); });
    return groups;
  };

  const analyze = ({ columns, rows }, brain = {}) => {
    const proposals = [], used = new Set();
    const weights = brain.weights || {};
    const banned = new Set((brain.blacklist || []).flatMap(b =>
      [JSON.stringify([b.column, b.old_val, b.bad_proposal]), JSON.stringify([b.column, b.old_val])]));

    const add = (rowIndex, column, oldValue, proposedValue, type, reason, base) => {
      const cell = JSON.stringify([rowIndex, column]);
      const rule = type === 'outlier' ? [column, oldValue] : [column, oldValue, proposedValue];
      const confidence = round(Math.min(0.99, base * (weights[WEIGHT[type]] ?? 1)));
      if (used.has(cell) || confidence < 0.2 || banned.has(JSON.stringify(rule))) return false;
      used.add(cell);
      proposals.push({ rowIndex, column, oldValue, proposedValue, type, reason, confidence });
      return true;
    };

    const seen = new Map();
    rows.forEach((row, i) => {
      const raw = columns.map(c => row[c]).join(' | ');
      const key = JSON.stringify(columns.map(c => norm(row[c])));
      const first = seen.get(key);
      if (!first) seen.set(key, { i, raw });
      else add(i, ROW, raw, DELETE, 'duplicate', `Doublon de l'entrée n°${first.i + 1}`, raw === first.raw ? 0.98 : 0.88);
    });

    for (const column of columns) {
      const original = rows.map(r => String(r[column] ?? ''));
      const learned = brain.learned_replacements?.[column] || {};
      const values = original.map((v, i) =>
        v.trim() && Object.hasOwn(learned, v) && learned[v] !== v &&
        add(i, column, v, learned[v], 'learned', 'Règle apprise', 0.99) ? learned[v] : v);

      const present = values.filter(v => !isMissing(v));
      const ratio = test => present.length ? present.filter(test).length / present.length : 0;
      const kind = ratio(parseDate) >= 0.6 ? 'date' : ratio(v => toNumber(v) !== null) >= 0.8 ? 'number' : 'text';
      const numbers = kind === 'number' ? present.map(toNumber).filter(n => n !== null).map(Number).sort((a, b) => a - b) : [];
      const groups = kind === 'text' ? groupText(present) : new Map();
      const median = numbers.length ? round(quantile(numbers, 0.5)) : null;
      const top = [...groups.values()].sort((a, b) => b.count - a.count)[0];

      let fill = ['', 'Valeur manquante à compléter', 0.3];
      if (median !== null) fill = [String(median), 'Valeur manquante : médiane', 0.55];
      else if (top?.count >= 2 && top.count / present.length >= 0.5) fill = [top.best, 'Valeur manquante : valeur dominante', 0.5];

      let low = -Infinity, high = Infinity, iqr = 0;
      if (numbers.length >= 8) {
        const q1 = quantile(numbers, 0.25), q3 = quantile(numbers, 0.75);
        const k = 1.5 / Math.max(weights.outliers ?? 1, 0.25);
        iqr = q3 - q1;
        if (iqr > 0) { low = q1 - k * iqr; high = q3 + k * iqr; }
      }

      values.forEach((v, i) => {
        if (isMissing(v)) return add(i, column, original[i], fill[0], 'missing', fill[1], fill[2]);
        if (kind === 'date') {
          const date = parseDate(v);
          if (!date?.value) add(i, column, v, v, 'date', 'Date invalide, à corriger', 0.35);
          else if (date.value !== v) add(i, column, v, date.value, 'date', 'Format de date AAAA-MM-JJ', date.conf);
        } else if (kind === 'number') {
          const n = toNumber(v);
          if (n === null) {
            if (!/^[+-]?0\d|^\+\d{8,}$/.test(v.trim())) add(i, column, v, v, 'format', 'Valeur non numérique, à corriger', 0.35);
            return;
          }
          if (+n < low || +n > high) {
            const excess = Math.max(low - n, n - high) / iqr;
            add(i, column, v, String(median), 'outlier', `Hors limites IQR [${round(low)} ; ${round(high)}]`, Math.min(0.7, 0.4 + excess * 0.05));
          }
          if (n !== v) add(i, column, v, n, 'format', 'Normalisation nombre', 0.92);
        } else {
          const { near, best } = groups.get(norm(v));
          if (near) add(i, column, v, near.value, 'fuzzy', `Faute probable, proche de « ${near.value} »`, near.conf);
          if (v === best) return;
          if (clean(v) === best) add(i, column, v, best, 'format', 'Espaces superflus', 0.95);
          else add(i, column, v, best, 'fuzzy', 'Casse ou accents harmonisés', 0.85);
        }
      });
    }

    return proposals.sort((a, b) => a.rowIndex - b.rowIndex).map((p, i) => ({ id: i + 1, ...p }));
  };

  return { XLSX_URL, ROW, DELETE, parseFile, parseCSV, analyze, levenshtein };
})();

globalThis.Cleaner = Cleaner;
