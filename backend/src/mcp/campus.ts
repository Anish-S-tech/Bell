import { sql } from 'drizzle-orm';
import type { Db } from '../db/client';

export interface CampusRef { id: string; code: string; name: string }

/** A campus lookup that never guesses. The message is written for the person (or model) asking. */
export class CampusLookupError extends Error {
  constructor(public code: 'campus_not_found' | 'campus_ambiguous', message: string, public candidates: CampusRef[] = []) { super(message); }
}

/**
 * Resolves what someone typed ("KIT-CHN", a campus id, or part of a name) to one campus.
 * Exact code or id wins; a name fragment must match exactly one campus, otherwise the
 * candidates come back so the caller can ask which one was meant.
 */
export async function resolveCampus(db: Db, input: string): Promise<CampusRef> {
  const text = input.trim();
  if (!text) throw new CampusLookupError('campus_not_found', 'Name a campus: its code (e.g. KIT-CHN) or part of its name.');
  const exact = await db.execute(sql`select id, code, name from campuses where upper(code) = upper(${text}) or id::text = ${text} limit 1`);
  if (exact.rows[0]) return exact.rows[0] as unknown as CampusRef;
  const like = `%${text.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
  const matches = (await db.execute(sql`select id, code, name from campuses where name ilike ${like} or city ilike ${like} order by name limit 6`)).rows as unknown as CampusRef[];
  if (matches.length === 1) return matches[0];
  if (!matches.length) throw new CampusLookupError('campus_not_found', `No campus matches "${text}". Use list_campuses to see the codes.`);
  throw new CampusLookupError('campus_ambiguous', `"${text}" matches ${matches.length} campuses: ${matches.map((m) => `${m.name} (${m.code})`).join(', ')}. Say which one by its code.`, matches);
}
