// Assets: keeping a media file in the library with its provenance and licence, and choosing which one plays.
// Every file Noor keeps (a generated image, voice or sound, a person's recording, an imported track, a render)
// goes in through keepAsset, which decides its storage key. Every reader that asks "which one plays for this line,
// scene or shot" uses playingAsset, so the Script tab, Play scene, the render and the runner agree.
import type { AssetKind } from '../shared/domain';
import type { MediaBucket, Query } from './context';

export type License = 'generated' | 'user_recording' | 'licensed_import';

/** What an Asset belongs to. At most one of line, scene and shot; a character's reference image names the character. */
export interface AssetOwner { lineId?: string | null; sceneId?: string | null; shotId?: string | null; characterId?: string | null }

export interface KeepAsset {
  workspaceId: string;
  projectId: string | null;
  kind: AssetKind;
  role: string;
  mime: string;
  /** The bytes, or a finished file on this computer that is moved into the library. */
  body: Uint8Array | ArrayBuffer | string | { file: string };
  /** The file extension; by default it follows the mime type. */
  ext?: string;
  durationMs?: number | null;
  width?: number | null;
  height?: number | null;
  language?: string | null;
  owner?: AssetOwner;
  provenance: Record<string, unknown>;
  license: License;
  credit?: string | null;
  createdBy?: string | null;
  /**
   * 'selected': the one that plays. For a line, scene or shot it replaces the one that played (that one becomes a
   * candidate again). 'candidate': waits for a person to pick it.
   */
  status: 'selected' | 'candidate';
}

const EXT: Record<string, string> = {
  'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/webm': 'webm',
  'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/m4a': 'm4a', 'audio/aac': 'aac', 'audio/flac': 'flac',
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'video/mp4': 'mp4', 'text/plain': 'txt',
};

/** The file extension for a mime type (audio/webm;codecs=opus is webm). */
export function extFor(mime: string): string {
  const base = mime.split(';')[0].trim().toLowerCase();
  return EXT[base] ?? ((base.split('/')[1] ?? '').replace(/^x-/, '').replace(/[^a-z0-9]/g, '').slice(0, 8) || 'bin');
}

/** Where a file lives in the library: ws/<workspace>/<project>/<kind>/<asset>.<ext> (also its path on disk). */
const storageKey = (a: KeepAsset, id: string) => `ws/${a.workspaceId}/${a.projectId ?? 'library'}/${a.kind}/${id}.${a.ext ?? extFor(a.mime)}`;

/** The column that owns an Asset for "only one plays", or null where several may be selected (a character's sheets, renders, music). */
function ownerColumn(o: AssetOwner | undefined): ['line_id' | 'scene_id' | 'shot_id', string] | null {
  if (o?.lineId) return ['line_id', o.lineId];
  if (o?.sceneId) return ['scene_id', o.sceneId];
  if (o?.shotId) return ['shot_id', o.shotId];
  return null;
}

const inTransaction = <T>(sql: Query, fn: (tx: Query) => Promise<T>): Promise<T> =>
  ('begin' in sql ? sql.begin(tx => fn(tx)) : fn(sql)) as Promise<T>;

/**
 * Keeps a file in the library and records it as an Asset. The database guards still apply on insert: where a project
 * takes recordings only, a recitation Asset is a person's recording or a licensed import.
 */
export async function keepAsset(sql: Query, media: MediaBucket, a: KeepAsset): Promise<{ id: string; key: string; bytes: number }> {
  const id = crypto.randomUUID();
  const key = storageKey(a, id);
  let bytes: number;
  if (typeof a.body === 'object' && 'file' in a.body) {
    const fs = await import('node:fs/promises');
    bytes = (await fs.stat(a.body.file)).size;
    if (media.putFile) await media.putFile(key, a.body.file);
    else await media.put(key, new Uint8Array(await fs.readFile(a.body.file)), { httpMetadata: { contentType: a.mime } });
  } else {
    const data = typeof a.body === 'string' ? new TextEncoder().encode(a.body) : a.body instanceof Uint8Array ? a.body : new Uint8Array(a.body);
    bytes = data.byteLength;
    await media.put(key, data, { httpMetadata: { contentType: a.mime } });
  }
  const owner = ownerColumn(a.owner);
  await inTransaction(sql, async tx => {
    if (a.status === 'selected' && owner) {
      await tx`UPDATE assets SET status = 'candidate' WHERE ${tx(owner[0])} = ${owner[1]} AND kind = ${a.kind} AND status = 'selected'`;
    }
    await tx`
      INSERT INTO assets (id, workspace_id, project_id, kind, role, r2_key, mime_type, bytes, duration_ms, width, height, language, status,
                          line_id, scene_id, shot_id, character_id, provenance, license, license_credit, created_by)
      VALUES (${id}, ${a.workspaceId}, ${a.projectId}, ${a.kind}, ${a.role}, ${key}, ${a.mime}, ${bytes}, ${a.durationMs ?? null},
              ${a.width ?? null}, ${a.height ?? null}, ${a.language ?? null}, ${a.status},
              ${a.owner?.lineId ?? null}, ${a.owner?.sceneId ?? null}, ${a.owner?.shotId ?? null}, ${a.owner?.characterId ?? null},
              ${tx.json(a.provenance as never)}, ${a.license}, ${a.credit ?? null}, ${a.createdBy ?? null})`;
  });
  return { id, key, bytes };
}

/** Makes an Asset the one that plays for its line, scene or shot; the one that played becomes a candidate again. */
export async function selectAsset(sql: Query, assetId: string) {
  await inTransaction(sql, async tx => {
    const [a] = await tx<{ kind: string; line_id: string | null; scene_id: string | null; shot_id: string | null }[]>`
      SELECT kind, line_id, scene_id, shot_id FROM assets WHERE id = ${assetId}`;
    const owner = a && ownerColumn({ lineId: a.line_id, sceneId: a.scene_id, shotId: a.shot_id });
    if (owner) await tx`UPDATE assets SET status = 'candidate' WHERE ${tx(owner[0])} = ${owner[1]} AND kind = ${a.kind} AND status = 'selected' AND id <> ${assetId}`;
    await tx`UPDATE assets SET status = 'selected' WHERE id = ${assetId}`;
  });
}

/** Sets an Asset aside: it stops playing and leaves the lists to choose from. The file stays in the library. */
export async function setAside(sql: Query, assetId: string) {
  await sql`UPDATE assets SET status = 'rejected' WHERE id = ${assetId}`;
}

/** Sets aside the Assets of a kind on a line, or only its generated ones (a line voiced from words that changed). Returns how many. */
export async function setAsideFor(sql: Query, o: { lineId: string; kind: AssetKind; generatedOnly?: boolean }): Promise<number> {
  const r = await sql`UPDATE assets SET status = 'rejected' WHERE line_id = ${o.lineId} AND kind = ${o.kind} AND status <> 'rejected'
    ${o.generatedOnly ? sql`AND license = 'generated'` : sql``}`;
  return r.count;
}

/** Stops the recording a person chose for a line from playing, keeping it as a candidate (a recitation whose reference changed). */
export async function holdBack(sql: Query, o: { lineId: string; kind: AssetKind }): Promise<number> {
  const r = await sql`UPDATE assets SET status = 'candidate' WHERE line_id = ${o.lineId} AND kind = ${o.kind} AND status = 'selected'
    AND license <> 'generated'`;
  return r.count;
}

type Fragment = ReturnType<Query>;

/**
 * The Asset that plays for a line, scene, shot or project, as a subquery (one row, all asset columns) to join
 * LATERAL or select from: the selected one, else the newest not set aside (a tie in time breaks the same way every
 * time, so every reader picks the same one). A recitation plays only when selected, and an AI voice there only while
 * the project allows one; a voice plays only in its language (or one with none).
 */
export function playingAsset(sql: Query, o: {
  owner: 'line_id' | 'scene_id' | 'shot_id' | 'project_id';
  /** The owner's id: a value, or a column of the outer query such as sql`l.id`. */
  id: string | Fragment;
  /** The kind: a value, or an expression of the outer query. */
  kind: AssetKind | Fragment;
  language?: string | null;
  /** Further conditions on the asset row, named x. */
  where?: Fragment;
}): Fragment {
  return sql`
    SELECT x.* FROM assets x
    WHERE x.${sql(o.owner)} = ${o.id} AND x.kind = ${o.kind} AND x.status <> 'rejected'
      AND (x.kind <> 'audio_recitation' OR (x.status = 'selected' AND (x.license <> 'generated' OR NOT noor_recordings_only(x.project_id))))
      ${o.language ? sql`AND (x.kind <> 'audio_voice' OR x.language IS NULL OR x.language = ${o.language})` : sql``}
      ${o.where ?? sql``}
    ORDER BY (x.status = 'selected') DESC, x.created_at DESC, x.id DESC LIMIT 1`;
}
