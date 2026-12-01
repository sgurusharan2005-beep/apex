/**
 * Executes table queries and RPC calls as the API caller (RLS enforced by
 * Postgres). Shared by the HTTP routes and the tests.
 */
import { compileQuery } from '../../db/query-compiler.js';
import { ApiError, badRequest } from '../../lib/errors.js';

const qi = (name) => `"${String(name).replace(/"/g, '""')}"`;

export function createDataService({ db, schemaCache, config }) {
  const maxRows = config.db.maxRows;

  /** Retry once with a fresh schema if a name is unknown (e.g. just migrated) */
  async function withSchema(fn) {
    const schema = await schemaCache.get();
    try {
      return fn(schema);
    } catch (err) {
      if (['UNKNOWN_TABLE', '42703', 'UNKNOWN_RELATION', '42883'].includes(err.code)) {
        const fresh = await schemaCache.refresh();
        if (fresh && fresh !== schema) return fn(fresh);
      }
      throw err;
    }
  }

  async function query(claims, q) {
    const compiled = await withSchema((schema) => compileQuery(schema, q, { maxRows }));
    return db.asUser(claims, async (client) => {
      if (compiled.kind === 'count') {
        const { rows } = await client.query(compiled.sql, compiled.params);
        return { data: null, count: Number(rows[0].count) };
      }
      const { rows } = await client.query(compiled.sql, compiled.params);
      const data = compiled.kind === 'rows' ? rows[0].data : null;
      let count = null;
      if (compiled.countSql) {
        const c = await client.query(compiled.countSql, compiled.countParams);
        count = Number(c.rows[0].count);
      }
      return { data, count };
    });
  }

  function compileRpc(schema, name, args) {
    if (typeof name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw badRequest('Invalid function name', 'INVALID_RPC');
    const overloads = schema.functions.get(name);
    if (!overloads) throw new ApiError(404, `Function "${name}" is not available through the API`, '42883');
    if (args != null && (typeof args !== 'object' || Array.isArray(args))) throw badRequest('RPC arguments must be an object', 'INVALID_RPC');
    const keys = Object.keys(args || {});
    const fits = overloads.filter((o) => {
      const names = new Set(o.args.map((a) => a.name));
      return keys.every((k) => names.has(k)) && o.args.every((a) => !a.required || keys.includes(a.name));
    });
    if (!fits.length) throw new ApiError(404, `No version of "${name}" accepts arguments (${keys.join(', ')})`, '42883');
    const fn = fits.sort((a, b) => a.args.length - b.args.length)[0];

    const params = [];
    const named = keys.map((k) => {
      const arg = fn.args.find((a) => a.name === k);
      let v = args[k];
      if (v !== null && v !== undefined && /^jsonb?$/.test(arg.type)) v = JSON.stringify(v);
      else if (v !== null && typeof v === 'object' && !Array.isArray(v)) throw badRequest(`Argument "${k}" does not accept an object`, '22P02');
      params.push(v ?? null);
      return `${qi(k)} => $${params.length}::${arg.type}`;
    });
    const call = `public.${qi(fn.name)}(${named.join(', ')})`;

    let sql;
    if (fn.returnType === 'void') sql = `SELECT ${call}`;
    else if (fn.returnsSet) sql = `SELECT coalesce(json_agg(_r), '[]'::json) AS data FROM ${call} _r`;
    else if (fn.returnsRow) sql = `SELECT to_json(_r) AS data FROM ${call} _r`;
    else sql = `SELECT to_json(${call}) AS data`;
    return { sql, params, isVoid: fn.returnType === 'void' };
  }

  async function rpc(claims, name, args) {
    const compiled = await withSchema((schema) => compileRpc(schema, name, args));
    return db.asUser(claims, async (client) => {
      const { rows } = await client.query(compiled.sql, compiled.params);
      return compiled.isVoid ? null : rows[0]?.data ?? null;
    });
  }

  return { query, rpc };
}
