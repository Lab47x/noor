// Shared domain constants and types for the API and the client.
// Mirrors db/migrations (CHECK constraints) and project memory (domain model v1).

export const THREAD_STATUSES = ['queued', 'working', 'waiting_on_you', 'ready_for_review', 'idle', 'resolved', 'failed'] as const;
export type ThreadStatus = (typeof THREAD_STATUSES)[number];

export const THREAD_TYPES = ['research', 'script', 'cast_style', 'voice', 'storyboard', 'continuity', 'motion', 'animation',
  'sound', 'music', 'localization', 'edit', 'revision', 'general'] as const;
export type ThreadType = (typeof THREAD_TYPES)[number];

export const PROJECT_STATUSES = ['planning', 'scripting', 'storyboarding', 'production', 'assembly', 'delivered'] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export const PROJECT_MODES = ['stills_audio', 'animation', 'hybrid'] as const;
export type ProjectMode = (typeof PROJECT_MODES)[number];

export const DEPICTIONS = ['full', 'no_face', 'light_only', 'silhouette', 'offscreen'] as const;
export type Depiction = (typeof DEPICTIONS)[number];

export const LINE_KINDS = ['narration', 'dialogue', 'recitation', 'sfx_cue', 'music_cue', 'on_screen_text'] as const;
export type LineKind = (typeof LINE_KINDS)[number];
/** Line kinds a voice speaks. */
export const SPOKEN_KINDS: readonly LineKind[] = ['narration', 'dialogue', 'recitation'];

export const CAPABILITIES = ['llm', 'image', 'video', 'speech', 'voice_design', 'music', 'sfx', 'align', 'transcribe', 'render'] as const;
export type Capability = (typeof CAPABILITIES)[number];

export const ASSET_KINDS = ['image', 'video', 'audio_voice', 'audio_sfx', 'audio_music', 'audio_recitation', 'subtitle', 'render'] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

export const ROLES = ['owner', 'admin', 'editor', 'viewer'] as const;
export type Role = (typeof ROLES)[number];
export const roleRank = (r: Role) => ({ viewer: 0, editor: 1, admin: 2, owner: 3 })[r];

/** Design-system state names (Noor tokens and glyphs). */
export type UiState = 'queued' | 'working' | 'input' | 'review' | 'waiting' | 'blocked' | 'done' | 'failed';

export const uiState = (s: ThreadStatus, blocked = false): UiState => {
  if (blocked && (s === 'queued' || s === 'idle')) return 'blocked';
  return ({
    queued: 'queued', working: 'working', waiting_on_you: 'input', ready_for_review: 'review',
    idle: 'waiting', resolved: 'done', failed: 'failed',
  } as const)[s];
};

export const STATUS_LABEL: Record<ThreadStatus, string> = {
  queued: 'Queued', working: 'Working', waiting_on_you: 'Waiting on you', ready_for_review: 'Ready for review',
  idle: 'Idle', resolved: 'Resolved', failed: 'Failed',
};

/** Overview groups, as in Claude Code projects. Failed threads group under Waiting on you. */
export const THREAD_GROUPS: { key: UiState; label: string; statuses: ThreadStatus[] }[] = [
  { key: 'working', label: 'Working', statuses: ['working', 'queued'] },
  { key: 'input', label: 'Waiting on you', statuses: ['waiting_on_you', 'failed'] },
  { key: 'review', label: 'Ready for review', statuses: ['ready_for_review'] },
  { key: 'waiting', label: 'Idle', statuses: ['idle'] },
  { key: 'done', label: 'Resolved', statuses: ['resolved'] },
];

export const PROJECT_STATUS_LABEL: Record<ProjectStatus, string> = {
  planning: 'Planning', scripting: 'Scripting', storyboarding: 'Storyboarding', production: 'Production',
  assembly: 'Assembly', delivered: 'Delivered',
};

export const MODE_LABEL: Record<ProjectMode, string> = {
  stills_audio: 'Images + sound', animation: 'Animation', hybrid: 'Hybrid',
};

export const DEPICTION_LABEL: Record<Depiction, string> = {
  full: 'Shown in full', no_face: 'No face', light_only: 'Light only', silhouette: 'Silhouette', offscreen: 'Never shown',
};

export const LINE_KIND_LABEL: Record<LineKind, string> = {
  narration: 'Narration', dialogue: 'Dialogue', recitation: 'Recitation', sfx_cue: 'Sound cue',
  music_cue: 'Music cue', on_screen_text: 'On-screen text',
};

/** Which agent handles which thread type by default. */
export const AGENT_FOR_TYPE: Record<ThreadType, string> = {
  research: 'researcher', script: 'screenwriter', cast_style: 'casting', voice: 'voice', storyboard: 'storyboard',
  continuity: 'reviewer', motion: 'animator', animation: 'animator', sound: 'sound', music: 'composer',
  localization: 'localizer', edit: 'editor', revision: 'screenwriter', general: 'coordinator',
};

/** "CAVE-14" → { key: "CAVE", number: 14 } */
export function parseThreadRef(ref: string): { key: string; number: number } | null {
  const m = /^([A-Z][A-Z0-9]{1,5})-(\d{1,6})$/.exec(ref);
  return m ? { key: m[1], number: Number(m[2]) } : null;
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const THREAD_TYPE_LABEL: Record<ThreadType, string> = {
  research: 'Research and sources', script: 'Script', cast_style: 'Cast and style', voice: 'Voice', storyboard: 'Storyboard',
  continuity: 'Continuity review', motion: 'Motion', animation: 'Animation', sound: 'Sound design', music: 'Music',
  localization: 'Localization', edit: 'Edit and render', revision: 'Revision', general: 'General',
};

// ---------------------------------------------------------------- video: built, not launched yet

/**
 * Video generation (image to video, animation, motion threads) is built but switched off for the offline launch,
 * which makes still images with narration and sound. Nothing about video is removed: the app shows it as
 * "Coming soon", the API refuses to start it, and setting this to true turns it all back on.
 */
export const VIDEO_ENABLED = false;
export const COMING_SOON = 'Coming soon';
export const VIDEO_COMING_SOON = 'Video generation is coming soon. For now Noor makes still images with narration and sound.';
/** Project modes that need video generation. */
export const VIDEO_MODES: readonly ProjectMode[] = ['animation', 'hybrid'];
/** Thread types that need video generation. */
export const VIDEO_THREAD_TYPES: readonly ThreadType[] = ['motion', 'animation'];
export const modeComingSoon = (m: ProjectMode) => !VIDEO_ENABLED && VIDEO_MODES.includes(m);
export const threadTypeComingSoon = (t: ThreadType) => !VIDEO_ENABLED && VIDEO_THREAD_TYPES.includes(t);
