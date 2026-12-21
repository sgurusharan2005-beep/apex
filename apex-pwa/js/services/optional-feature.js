/**
 * Features that need a database migration. Until it is applied, the live app
 * hides them instead of showing errors.
 */
import { getSupabase } from '../db.js';
import { isDemoMode } from '../auth.js';

const MISSING = new Set(['PGRST202', 'PGRST205', '42P01', '42883', 'UNKNOWN_TABLE']);
export const isMissingSchema = (error) => Boolean(error) && MISSING.has(error.code);

export const isCloud = () => Boolean(getSupabase()) && !isDemoMode();

/** Run a database query, throwing its message on failure. */
export async function run(query) {
  const { data, error } = await query;
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
  return data;
}

/** `probe(client)` is a cheap read that fails when the migration is missing. */
export function featureCheck(probe) {
  let known = null;
  return async function isAvailable() {
    if (!isCloud()) return true;
    if (known !== null) return known;
    const { error } = await probe(getSupabase());
    if (!error) known = true;
    else if (isMissingSchema(error)) known = false;
    return known === true;
  };
}

export const readList = (key) => {
  try {
    return JSON.parse(localStorage.getItem(key)) || [];
  } catch (e) {
    return [];
  }
};
export const writeValue = (key, value) => localStorage.setItem(key, JSON.stringify(value));
