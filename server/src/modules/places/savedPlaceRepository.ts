import { pool } from '../../db/pool.js';
import { AppError } from '../../lib/errors.js';

/**
 * Saved places (E03): Home, Work and named favourites, created only by an explicit
 * user action. Only the Google place ID (storable, DEC-40) and the user's own label
 * are stored. Every query is scoped to the caller's user ID (ownership check).
 */
export type SavedPlaceKind = 'home' | 'work' | 'favorite';
export interface SavedPlace {
  id: string;
  kind: SavedPlaceKind;
  label: string;
  placeId: string;
  updatedAt: string;
}

export const MAX_SAVED_PLACES = 20;
const ALIAS_LABEL = { home: 'Home', work: 'Work' } as const;

interface Row {
  id: string;
  kind: SavedPlaceKind;
  label: string;
  place_id: string;
  updated_at: Date;
}
const dto = (r: Row): SavedPlace => ({
  id: r.id,
  kind: r.kind,
  label: r.label,
  placeId: r.place_id,
  updatedAt: r.updated_at.toISOString(),
});

export async function listSavedPlaces(userId: string): Promise<SavedPlace[]> {
  const { rows } = await pool.query<Row>(
    `SELECT id, kind, label, place_id, updated_at FROM saved_places WHERE user_id = $1
      ORDER BY CASE kind WHEN 'home' THEN 0 WHEN 'work' THEN 1 ELSE 2 END, lower(label)`,
    [userId],
  );
  return rows.map(dto);
}

function conflict(err: unknown): never {
  if ((err as { code?: string }).code === '23505') {
    throw new AppError(
      409,
      'saved_place_exists',
      'You already have a saved place with this name (Home and Work can be saved once).',
    );
  }
  throw err;
}

export async function createSavedPlace(
  userId: string,
  input: { kind: SavedPlaceKind; label?: string | undefined; placeId: string },
): Promise<SavedPlace> {
  const label = input.kind === 'favorite' ? input.label! : ALIAS_LABEL[input.kind];
  try {
    const { rows } = await pool.query<Row>(
      `INSERT INTO saved_places (user_id, kind, label, place_id)
       SELECT $1, $2, $3, $4
        WHERE (SELECT count(*) FROM saved_places WHERE user_id = $1) < $5
       RETURNING id, kind, label, place_id, updated_at`,
      [userId, input.kind, label, input.placeId, MAX_SAVED_PLACES],
    );
    if (!rows[0]) {
      throw new AppError(
        409,
        'saved_place_limit',
        `You can save at most ${MAX_SAVED_PLACES} places.`,
      );
    }
    return dto(rows[0]);
  } catch (err) {
    return conflict(err);
  }
}

/** Changes a favourite's label and/or any saved place's location. Home/Work keep their name. */
export async function updateSavedPlace(
  userId: string,
  id: string,
  input: { label?: string | undefined; placeId?: string | undefined },
): Promise<SavedPlace | null> {
  try {
    const { rows } = await pool.query<Row>(
      `UPDATE saved_places
          SET label = CASE WHEN kind = 'favorite' THEN COALESCE($3, label) ELSE label END,
              place_id = COALESCE($4, place_id), updated_at = now()
        WHERE id = $2 AND user_id = $1
        RETURNING id, kind, label, place_id, updated_at`,
      [userId, id, input.label ?? null, input.placeId ?? null],
    );
    return rows[0] ? dto(rows[0]) : null;
  } catch (err) {
    return conflict(err);
  }
}

export async function deleteSavedPlace(userId: string, id: string): Promise<boolean> {
  const { rowCount } = await pool.query('DELETE FROM saved_places WHERE id = $2 AND user_id = $1', [
    userId,
    id,
  ]);
  return (rowCount ?? 0) > 0;
}
