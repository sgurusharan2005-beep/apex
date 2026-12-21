/**
 * Live description of the `public` schema, read from the Postgres catalogs.
 *
 * Why: the data API validates every table/column/function name against what
 * actually exists, and needs column types (json vs array) and foreign keys
 * (for embedded selects). Reading them from the database means a new column,
 * table or rpc_* function works without touching backend code.
 *
 * Exposure rules (stricter than Supabase):
 *   - tables are exposed only if Row Level Security is ENABLED
 *   - views only if the API roles were explicitly granted SELECT
 *   - anything in DATA_DENY_TABLES is never exposed
 *   - functions only if their name starts with an RPC_ALLOWED_PREFIXES prefix
 */

const TABLES_SQL = `
  SELECT c.relname AS name, c.relkind AS kind, c.relrowsecurity AS rls,
         has_table_privilege('anon', c.oid, 'SELECT') OR has_table_privilege('authenticated', c.oid, 'SELECT') AS api_select
  FROM pg_class c
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'v', 'm', 'p')`;

const COLUMNS_SQL = `
  SELECT c.relname AS table_name, a.attname AS column_name,
         format_type(a.atttypid, a.atttypmod) AS type,
         t.typcategory AS category, a.attnotnull AS not_null, a.atthasdef AS has_default
  FROM pg_attribute a
  JOIN pg_class c ON c.oid = a.attrelid
  JOIN pg_type t ON t.oid = a.atttypid
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'v', 'm', 'p')
    AND a.attnum > 0 AND NOT a.attisdropped
  ORDER BY c.relname, a.attnum`;

const PKEYS_SQL = `
  SELECT c.relname AS table_name, array_agg(a.attname::text ORDER BY k.ord) AS columns
  FROM pg_constraint con
  JOIN pg_class c ON c.oid = con.conrelid
  CROSS JOIN LATERAL unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
  JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
  WHERE con.contype = 'p' AND c.relnamespace = 'public'::regnamespace
  GROUP BY c.relname`;

// Single-column foreign keys between public tables (enough for embeds)
const FKEYS_SQL = `
  SELECT con.conname::text AS constraint_name, src.relname AS from_table, sa.attname AS from_column,
         dst.relname AS to_table, da.attname AS to_column
  FROM pg_constraint con
  JOIN pg_class src ON src.oid = con.conrelid
  JOIN pg_class dst ON dst.oid = con.confrelid
  JOIN pg_attribute sa ON sa.attrelid = src.oid AND sa.attnum = con.conkey[1]
  JOIN pg_attribute da ON da.attrelid = dst.oid AND da.attnum = con.confkey[1]
  WHERE con.contype = 'f' AND array_length(con.conkey, 1) = 1
    AND src.relnamespace = 'public'::regnamespace AND dst.relnamespace = 'public'::regnamespace`;

// View columns that are a plain copy of a base-table column (same name), e.g.
// public_profiles.id = profiles.id. Lets a foreign key to the base table be
// followed into the view, like PostgREST: posts → public_profiles!posts_user_id_fkey
const VIEW_COLUMNS_SQL = `
  SELECT DISTINCT v.relname AS view_name, t.relname AS table_name, ta.attname AS column_name
  FROM pg_rewrite r
  JOIN pg_class v ON v.oid = r.ev_class AND v.relkind = 'v'
  JOIN pg_depend d ON d.objid = r.oid AND d.classid = 'pg_rewrite'::regclass AND d.refclassid = 'pg_class'::regclass
  JOIN pg_class t ON t.oid = d.refobjid AND t.relkind IN ('r', 'p') AND t.oid <> v.oid
  JOIN pg_attribute ta ON ta.attrelid = t.oid AND ta.attnum = d.refobjsubid
  JOIN pg_attribute va ON va.attrelid = v.oid AND va.attname = ta.attname AND NOT va.attisdropped
  WHERE v.relnamespace = 'public'::regnamespace AND t.relnamespace = 'public'::regnamespace`;

const FUNCTIONS_SQL = `
  SELECT p.oid::regprocedure::text AS signature, p.proname AS name,
         coalesce(p.proargnames, ARRAY[]::text[]) AS arg_names,
         coalesce(p.proargmodes::text[], ARRAY[]::text[]) AS arg_modes,
         ARRAY(SELECT format_type(t, NULL) FROM unnest(p.proargtypes) AS t) AS in_types,
         p.pronargs AS nargs, p.pronargdefaults AS ndefaults,
         p.proretset AS returns_set, format_type(p.prorettype, NULL) AS return_type,
         rt.typtype AS return_typtype
  FROM pg_proc p
  JOIN pg_type rt ON rt.oid = p.prorettype
  WHERE p.pronamespace = 'public'::regnamespace AND p.prokind = 'f'
    AND format_type(p.prorettype, NULL) <> 'trigger'`;

export function createSchemaCache(db, apiConfig, logger) {
  let snapshot = null;
  let loadedAt = 0;
  let loading = null;

  async function load() {
    const [tables, columns, pkeys, fkeys, fns, viewCols] = await Promise.all([
      db.query(TABLES_SQL),
      db.query(COLUMNS_SQL),
      db.query(PKEYS_SQL),
      db.query(FKEYS_SQL),
      db.query(FUNCTIONS_SQL),
      db.query(VIEW_COLUMNS_SQL)
    ]);

    const deny = new Set(apiConfig.denyTables);
    const out = { tables: new Map(), functions: new Map() };

    for (const t of tables.rows) {
      const isTable = t.kind === 'r' || t.kind === 'p';
      const exposed = !deny.has(t.name) && (isTable ? t.rls : t.api_select);
      if (!exposed) continue;
      out.tables.set(t.name, { name: t.name, isView: !isTable, columns: new Map(), primaryKey: [], fks: [] });
    }
    for (const c of columns.rows) {
      const t = out.tables.get(c.table_name);
      if (!t) continue;
      t.columns.set(c.column_name, {
        name: c.column_name,
        type: c.type,
        isJson: c.type === 'json' || c.type === 'jsonb',
        isArray: c.category === 'A',
        notNull: c.not_null,
        hasDefault: c.has_default
      });
    }
    for (const pk of pkeys.rows) {
      const t = out.tables.get(pk.table_name);
      if (t) t.primaryKey = pk.columns;
    }
    const addFk = (fk) => {
      if (!out.tables.has(fk.from_table) || !out.tables.has(fk.to_table)) return;
      out.tables.get(fk.from_table).fks.push(fk);
      // reverse relation for one-to-many embeds
      if (fk.from_table !== fk.to_table) out.tables.get(fk.to_table).fks.push({ ...fk, reverse: true });
    };
    for (const fk of fkeys.rows) {
      addFk(fk);
      // The same key, followed into exposed views that copy the referenced column
      for (const vc of viewCols.rows) {
        if (vc.table_name === fk.to_table && vc.column_name === fk.to_column && out.tables.get(vc.view_name)?.isView) {
          addFk({ ...fk, to_table: vc.view_name, via_view: true });
        }
      }
    }

    const prefixes = apiConfig.rpcPrefixes;
    for (const f of fns.rows) {
      if (!prefixes.some((p) => f.name.startsWith(p))) continue;
      // IN / INOUT / VARIADIC argument names, in call order
      const inNames = f.arg_modes.length
        ? f.arg_names.filter((_, i) => ['i', 'b', 'v'].includes(f.arg_modes[i]))
        : f.arg_names.slice(0, f.nargs);
      const overload = {
        signature: f.signature,
        name: f.name,
        args: inNames.map((n, i) => ({ name: n, type: f.in_types[i], required: i < f.nargs - f.ndefaults })),
        returnsSet: f.returns_set,
        returnType: f.return_type,
        returnsRow: f.return_typtype === 'c' || f.return_type === 'record'
      };
      if (!out.functions.has(f.name)) out.functions.set(f.name, []);
      out.functions.get(f.name).push(overload);
    }

    snapshot = out;
    loadedAt = Date.now();
    logger.info('schema cache loaded', { tables: out.tables.size, functions: out.functions.size });
    return out;
  }

  /** Current snapshot; refreshed in the background after the TTL */
  async function get() {
    const stale = Date.now() - loadedAt > apiConfig.schemaCacheTtl * 1000;
    if (!snapshot || stale) {
      if (!loading) loading = load().finally(() => (loading = null));
      if (!snapshot) await loading;
      else loading.catch((err) => logger.warn('schema cache refresh failed, keeping previous', { err }));
    }
    return snapshot;
  }

  /** Force reload (e.g. after a migration, or on an unknown name) at most every 5 s */
  async function refresh() {
    if (Date.now() - loadedAt < 5000) return snapshot;
    if (!loading) loading = load().finally(() => (loading = null));
    return loading;
  }

  return { get, refresh, load };
}
