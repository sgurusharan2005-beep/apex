/**
 * Compiles a structured, JSON query description into parameterised SQL.
 *
 * Input (what the browser client sends to POST /v1/db/query):
 *   {
 *     table: 'posts',
 *     action: 'select' | 'insert' | 'update' | 'upsert' | 'delete',
 *     select: '*' | 'id, title, turfs(name, area)' | null,   // for writes: columns to return (null = return nothing)
 *     filters: [ { column, op, value, not? } | { or: 'a.eq.1,b.eq.2' } ],
 *     order:   [ { column, ascending?, nullsFirst? } ],
 *     limit, offset,
 *     count: 'exact', head: true,                              // count only
 *     values: {..} | [{..}],                                   // insert / update / upsert
 *     onConflict: 'col_a,col_b', ignoreDuplicates: false       // upsert
 *   }
 *
 * Safety:
 *   - every table / column / relation name is checked against the live schema
 *     cache and then quoted; user input never becomes SQL text
 *   - every value is a bind parameter ($n)
 *   - UPDATE / DELETE without a filter are refused
 *   - row authorisation is NOT done here: the SQL runs as anon/authenticated
 *     under Row Level Security (see db/pool.js withContext)
 */
import { ApiError, badRequest } from '../lib/errors.js';

const OPS = new Set(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'like', 'ilike', 'is', 'in', 'cs', 'cd']);
const OP_ALIASES = { contains: 'cs', containedBy: 'cd' };
const CMP = { eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' };
const MAX_EMBED_DEPTH = 3;
const MAX_FILTERS = 50;
const MAX_ROWS_PER_WRITE = 1000;

const qi = (name) => `"${String(name).replace(/"/g, '""')}"`;
const unknownTable = (t) => new ApiError(404, `Table or view "${t}" is not available through the API`, 'UNKNOWN_TABLE');
const unknownColumn = (t, c) => new ApiError(400, `Column "${c}" does not exist on "${t}"`, '42703');

class Params {
  constructor() {
    this.values = [];
  }
  add(v) {
    this.values.push(v);
    return `$${this.values.length}`;
  }
}

function getTable(schema, name) {
  if (typeof name !== 'string' || !schema.tables.has(name)) throw unknownTable(name);
  return schema.tables.get(name);
}

function getColumn(table, name) {
  if (typeof name !== 'string' || !table.columns.has(name)) throw unknownColumn(table.name, name);
  return table.columns.get(name);
}

/** Convert a JSON value into the bind value Postgres expects for this column */
function toDbValue(col, v) {
  if (v === null || v === undefined) return null;
  if (col.isJson) return JSON.stringify(v);
  if (col.isArray) {
    if (!Array.isArray(v)) throw badRequest(`Column "${col.name}" expects an array`, '22P02');
    return v;
  }
  if (typeof v === 'object') throw badRequest(`Column "${col.name}" does not accept an object`, '22P02');
  return v;
}

// ------------------------------------------------------------------ select list

/** Parse "a, b, rel(x, y), other(*)" into a tree. Throws on malformed input. */
export function parseSelect(input) {
  const src = (input ?? '*').trim() || '*';
  let i = 0;
  function list() {
    const items = [];
    for (;;) {
      while (src[i] === ' ' || src[i] === '\n' || src[i] === '\t') i++;
      if (src[i] === '*') {
        items.push({ star: true });
        i++;
      } else {
        // [alias:]name[!hint][(children)]   — PostgREST select grammar subset
        const m = /^(?:([A-Za-z_][A-Za-z0-9_]*)\s*:\s*)?([A-Za-z_][A-Za-z0-9_]*)(?:!([A-Za-z_][A-Za-z0-9_]*))?/.exec(src.slice(i));
        if (!m) throw badRequest(`Malformed select near "${src.slice(i, i + 20)}"`, 'INVALID_SELECT');
        i += m[0].length;
        const [, as, name, hint] = m;
        while (src[i] === ' ' || src[i] === '\n' || src[i] === '\t') i++;
        if (src[i] === '(') {
          i++;
          const children = list();
          if (src[i] !== ')') throw badRequest('Unclosed "(" in select', 'INVALID_SELECT');
          i++;
          items.push({ embed: name, as: as || name, hint: hint || null, children });
        } else {
          if (hint) throw badRequest(`"!" hints are only valid on embedded tables ("${name}")`, 'INVALID_SELECT');
          items.push({ column: name, as: as || name });
        }
      }
      while (src[i] === ' ' || src[i] === '\n' || src[i] === '\t') i++;
      if (src[i] === ',') {
        i++;
        continue;
      }
      return items;
    }
  }
  const items = list();
  if (i !== src.length) throw badRequest(`Unexpected "${src.slice(i, i + 20)}" in select`, 'INVALID_SELECT');
  return items;
}

/**
 * Resolve an embed to one foreign key. `hint` disambiguates like PostgREST's
 * `profiles!requests_poster_id_fkey`: a constraint name or the FK column.
 */
function findRelation(schema, table, relName, hint) {
  // PostgREST also accepts the foreign-key COLUMN as the embed name:
  // turf_bookings → turfs:turf_id(name)   ==   turfs!turf_id(name)
  if (!schema.tables.has(relName)) {
    const byColumn = table.fks.filter((fk) => !fk.reverse && !fk.via_view && fk.from_column === relName);
    if (byColumn.length === 1) return { target: getTable(schema, byColumn[0].to_table), fk: byColumn[0] };
  }
  const target = getTable(schema, relName);
  let candidates = table.fks.filter((fk) => (fk.reverse ? fk.from_table === relName : fk.to_table === relName));
  if (hint) candidates = candidates.filter((fk) => fk.constraint_name === hint || fk.from_column === hint);
  if (!candidates.length) throw badRequest(`No relationship between "${table.name}" and "${relName}"${hint ? ` via "${hint}"` : ''}`, 'UNKNOWN_RELATION');
  if (candidates.length > 1) throw badRequest(`Ambiguous relationship between "${table.name}" and "${relName}": add a !<constraint> hint`, 'AMBIGUOUS_RELATION');
  return { target, fk: candidates[0] };
}

/** SQL expressions for a select tree against `alias` (a row of `table`) */
function compileSelectList(schema, table, alias, items, depth, counter) {
  const parts = [];
  for (const item of items) {
    if (item.star) {
      parts.push(`${alias}.*`);
    } else if (item.column) {
      getColumn(table, item.column);
      parts.push(`${alias}.${qi(item.column)}${item.as && item.as !== item.column ? ` AS ${qi(item.as)}` : ''}`);
    } else if (item.embed) {
      if (depth >= MAX_EMBED_DEPTH) throw badRequest('Embeds are nested too deeply', 'INVALID_SELECT');
      const { target, fk } = findRelation(schema, table, item.embed, item.hint);
      const sub = `_e${++counter.n}`;
      const inner = compileJsonObject(schema, target, sub, item.children, depth + 1, counter);
      if (fk.reverse) {
        // one-to-many: target.<from_column> references table.<to_column>
        parts.push(
          `(SELECT coalesce(json_agg(${inner}), '[]'::json) FROM public.${qi(target.name)} ${sub} WHERE ${sub}.${qi(fk.from_column)} = ${alias}.${qi(fk.to_column)}) AS ${qi(item.as || item.embed)}`
        );
      } else {
        // many-to-one: table.<from_column> references target.<to_column>
        parts.push(
          `(SELECT ${inner} FROM public.${qi(target.name)} ${sub} WHERE ${sub}.${qi(fk.to_column)} = ${alias}.${qi(fk.from_column)} LIMIT 1) AS ${qi(item.as || item.embed)}`
        );
      }
    }
  }
  return parts;
}

function compileJsonObject(schema, table, alias, items, depth, counter) {
  if (items.length === 1 && items[0].star) return `to_json(${alias})`;
  const args = [];
  for (const item of items) {
    if (item.star) throw badRequest('"*" cannot be combined with other columns inside an embed', 'INVALID_SELECT');
    const name = item.as || item.column || item.embed;
    const [expr] = compileSelectList(schema, table, alias, [item], depth, counter);
    args.push(`'${name}', ${expr.replace(/ AS "[^"]+"$/, '')}`);
  }
  return `json_build_object(${args.join(', ')})`;
}

// ------------------------------------------------------------------ filters

/** Split "a.eq.1,b.in.(x,y)" at top-level commas */
function splitTopLevel(s) {
  const out = [];
  let depth = 0;
  let quoted = false;
  let cur = '';
  for (const ch of s) {
    if (ch === '"') quoted = !quoted;
    if (!quoted && ch === '(') depth++;
    if (!quoted && ch === ')') depth--;
    if (!quoted && depth === 0 && ch === ',') {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur) out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}

function parseOrString(s) {
  if (typeof s !== 'string' || s.length > 2000) throw badRequest('Invalid "or" filter', 'INVALID_FILTER');
  return splitTopLevel(s).map((token) => {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\.(not\.)?([a-z]+)\.([\s\S]*)$/.exec(token);
    if (!m) throw badRequest(`Unsupported "or" condition "${token}"`, 'INVALID_FILTER');
    let value = m[4];
    if (m[3] === 'in') {
      const inner = /^\(([\s\S]*)\)$/.exec(value);
      if (!inner) throw badRequest('"in" expects a parenthesised list', 'INVALID_FILTER');
      value = splitTopLevel(inner[1]).map((v) => v.replace(/^"(.*)"$/, '$1'));
    } else {
      value = value.replace(/^"(.*)"$/, '$1');
    }
    return { column: m[1], op: m[3], value, not: Boolean(m[2]) };
  });
}

function compileCondition(table, alias, f, params) {
  const op = OP_ALIASES[f.op] || f.op;
  if (!OPS.has(op)) throw badRequest(`Unsupported filter operator "${f.op}"`, 'INVALID_FILTER');
  const col = getColumn(table, f.column);
  const ref = `${alias}.${qi(col.name)}`;
  let sql;
  switch (op) {
    case 'is': {
      const v = f.value === null ? 'null' : String(f.value).toLowerCase();
      const word = { null: 'NULL', true: 'TRUE', false: 'FALSE', unknown: 'UNKNOWN' }[v];
      if (!word) throw badRequest('"is" accepts null, true, false or unknown', 'INVALID_FILTER');
      sql = `${ref} IS ${word}`;
      break;
    }
    case 'in': {
      if (!Array.isArray(f.value)) throw badRequest('"in" expects an array', 'INVALID_FILTER');
      if (f.value.length > 1000) throw badRequest('"in" list is too long', 'INVALID_FILTER');
      sql = `${ref} = ANY(${params.add(f.value)}::${col.type}[])`;
      break;
    }
    case 'like':
    case 'ilike':
      sql = `${ref}::text ${op === 'like' ? 'LIKE' : 'ILIKE'} ${params.add(String(f.value))}`;
      break;
    case 'cs':
    case 'cd': {
      const sym = op === 'cs' ? '@>' : '<@';
      if (col.isJson) sql = `${ref}::jsonb ${sym} ${params.add(JSON.stringify(f.value))}::jsonb`;
      else if (col.isArray) sql = `${ref} ${sym} ${params.add(toDbValue(col, f.value))}::${col.type}`;
      else throw badRequest(`"${f.op}" needs a json or array column`, 'INVALID_FILTER');
      break;
    }
    default: {
      if (f.value === null || f.value === undefined) throw badRequest(`Use "is" to compare "${col.name}" with null`, 'INVALID_FILTER');
      const v = col.isJson ? JSON.stringify(f.value) : f.value;
      if (typeof v === 'object') throw badRequest(`Invalid value for "${col.name}"`, 'INVALID_FILTER');
      sql = `${ref} ${CMP[op]} ${params.add(v)}`;
    }
  }
  return f.not ? `NOT (${sql})` : sql;
}

function compileWhere(table, alias, filters, params) {
  if (filters == null) return { sql: '', count: 0 };
  if (!Array.isArray(filters) || filters.length > MAX_FILTERS) throw badRequest('Invalid filters', 'INVALID_FILTER');
  const parts = filters.map((f) => {
    if (f && typeof f.or === 'string') {
      const ors = parseOrString(f.or).map((c) => compileCondition(table, alias, c, params));
      return `(${ors.join(' OR ')})`;
    }
    if (!f || typeof f !== 'object') throw badRequest('Invalid filter', 'INVALID_FILTER');
    return compileCondition(table, alias, f, params);
  });
  return { sql: parts.length ? ` WHERE ${parts.join(' AND ')}` : '', count: parts.length };
}

function compileOrder(table, alias, order) {
  if (!order) return '';
  if (!Array.isArray(order) || order.length > 5) throw badRequest('Invalid order', 'INVALID_ORDER');
  const parts = order.map((o) => {
    getColumn(table, o?.column);
    const dir = o.ascending === false ? 'DESC' : 'ASC';
    const nulls = o.nullsFirst === true ? ' NULLS FIRST' : o.nullsFirst === false ? ' NULLS LAST' : '';
    return `${alias}.${qi(o.column)} ${dir}${nulls}`;
  });
  return parts.length ? ` ORDER BY ${parts.join(', ')}` : '';
}

function nonNegInt(v, name) {
  if (v === undefined || v === null) return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw badRequest(`"${name}" must be a non-negative integer`, 'INVALID_RANGE');
  return n;
}

// ------------------------------------------------------------------ public

/**
 * @returns {{ sql: string, params: any[], kind: 'rows'|'count'|'none', countSql?: string, countParams?: any[] }}
 */
export function compileQuery(schema, q, { maxRows }) {
  if (!q || typeof q !== 'object') throw badRequest('Query body is required', 'INVALID_QUERY');
  const table = getTable(schema, q.table);
  const action = q.action || 'select';
  const alias = '_t0';
  const counter = { n: 0 };
  const from = `public.${qi(table.name)}`;

  if (action === 'select') {
    const params = new Params();
    const where = compileWhere(table, alias, q.filters, params);
    if (q.head) {
      return { kind: 'count', sql: `SELECT count(*)::bigint AS count FROM ${from} ${alias}${where.sql}`, params: params.values };
    }
    const cols = compileSelectList(schema, table, alias, parseSelect(q.select), 0, counter);
    const limit = Math.min(nonNegInt(q.limit, 'limit') ?? maxRows, maxRows);
    const offset = nonNegInt(q.offset, 'offset');
    const inner = `SELECT ${cols.join(', ')} FROM ${from} ${alias}${where.sql}${compileOrder(table, alias, q.order)} LIMIT ${limit}${offset ? ` OFFSET ${offset}` : ''}`;
    const out = { kind: 'rows', sql: `SELECT coalesce(json_agg(_r), '[]'::json) AS data FROM (${inner}) _r`, params: params.values };
    if (q.count === 'exact') {
      out.countSql = `SELECT count(*)::bigint AS count FROM ${from} ${alias}${where.sql}`;
      out.countParams = params.values;
    }
    return out;
  }

  if (!table.isView && !table.primaryKey.length && action === 'upsert') {
    throw badRequest(`"${table.name}" has no primary key; pass onConflict`, 'INVALID_QUERY');
  }

  const params = new Params();
  const wantReturn = q.select !== null && q.select !== undefined;
  const returning = (writeSql) => {
    if (!wantReturn) return { kind: 'none', sql: writeSql, params: params.values };
    const cols = compileSelectList(schema, table, alias, parseSelect(q.select), 0, counter);
    return {
      kind: 'rows',
      sql: `WITH _w AS (${writeSql} RETURNING *) SELECT coalesce(json_agg(_r), '[]'::json) AS data FROM (SELECT ${cols.join(', ')} FROM _w ${alias}) _r`,
      params: params.values
    };
  };

  if (action === 'insert' || action === 'upsert') {
    const rows = Array.isArray(q.values) ? q.values : [q.values];
    if (!rows.length || rows.some((r) => !r || typeof r !== 'object' || Array.isArray(r))) throw badRequest('values must be an object or an array of objects', 'INVALID_VALUES');
    if (rows.length > MAX_ROWS_PER_WRITE) throw badRequest(`At most ${MAX_ROWS_PER_WRITE} rows per write`, 'INVALID_VALUES');
    const colNames = [...new Set(rows.flatMap((r) => Object.keys(r)))];
    if (!colNames.length) throw badRequest('values has no columns', 'INVALID_VALUES');
    const cols = colNames.map((c) => getColumn(table, c));
    const tuples = rows.map(
      (r) => `(${cols.map((c) => (Object.prototype.hasOwnProperty.call(r, c.name) ? params.add(toDbValue(c, r[c.name])) : 'DEFAULT')).join(', ')})`
    );
    let sql = `INSERT INTO ${from} AS ${alias} (${cols.map((c) => qi(c.name)).join(', ')}) VALUES ${tuples.join(', ')}`;
    if (action === 'upsert') {
      const conflict = q.onConflict ? String(q.onConflict).split(',').map((s) => s.trim()).filter(Boolean) : table.primaryKey;
      conflict.forEach((c) => getColumn(table, c));
      const updates = cols.filter((c) => !conflict.includes(c.name));
      sql += ` ON CONFLICT (${conflict.map(qi).join(', ')})`;
      sql += q.ignoreDuplicates || !updates.length
        ? ' DO NOTHING'
        : ` DO UPDATE SET ${updates.map((c) => `${qi(c.name)} = EXCLUDED.${qi(c.name)}`).join(', ')}`;
    }
    return returning(sql);
  }

  if (action === 'update') {
    const v = q.values;
    if (!v || typeof v !== 'object' || Array.isArray(v) || !Object.keys(v).length) throw badRequest('update needs a values object', 'INVALID_VALUES');
    const sets = Object.keys(v).map((k) => `${qi(getColumn(table, k).name)} = ${params.add(toDbValue(table.columns.get(k), v[k]))}`);
    const where = compileWhere(table, alias, q.filters, params);
    if (!where.count) throw badRequest('update requires at least one filter', 'UNSAFE_WRITE');
    return returning(`UPDATE ${from} AS ${alias} SET ${sets.join(', ')}${where.sql}`);
  }

  if (action === 'delete') {
    const where = compileWhere(table, alias, q.filters, params);
    if (!where.count) throw badRequest('delete requires at least one filter', 'UNSAFE_WRITE');
    return returning(`DELETE FROM ${from} AS ${alias}${where.sql}`);
  }

  throw badRequest(`Unknown action "${action}"`, 'INVALID_QUERY');
}
