import type { ShotGuideControls } from './shotGuide';
import type { Timeline } from './timeline';
import type { RuleSet } from './rules';

export const REVIEW_STAGES = ['storyboard', 'prototype'] as const;
export type Stage = typeof REVIEW_STAGES[number];

export interface StageSnapshot {
  stage: Stage;
  title: string;
  version: number | null;
  aspect: string;
  script_id: string | null;
  script_status: string | null;
  script: {
    script: { title: string; logline: string; synopsis: string; source_ref: string };
    scenes: {
      scene: { id: string; number: number; title: string };
      lines: { id: string; kind: string; text: string; speaker_label: string }[] | null;
    }[] | null;
  } | null;
  shots: {
    id: string; number: string; scene: string; description: string; prompt: string;
    move: string; asset_id: string | null; placeholder: boolean; details: Record<string, unknown>;
  }[];
  guides: {
    id: string; shot_id: string; number: string; version: number;
    settings: ShotGuideControls; media_hash: string; approved_at: string;
  }[];
  timeline: Timeline | null;
  directions: string[];
  instructions: string;
  rules: Partial<RuleSet>;
  cast: { id: string; name: string; reference_sheet_asset_ids: string[] }[];
  style: { id: string; name: string; reference_asset_ids: string[] } | null;
  assets: { id: string; kind: string; placeholder: boolean; license: string; label: string; storage: string | null }[];
}

export interface Review {
  id: string;
  stage: Stage;
  version: number;
  parent_id: string | null;
  key: string;
  status: 'pending' | 'approved' | 'changes_requested' | 'withdrawn';
  requested_at: string;
  requested_by: string;
  answered_at: string | null;
  answered_by: string | null;
  note: string;
  acknowledged_warnings: boolean;
  reopened_at: string | null;
  reopened_by: string | null;
  reopen_note: string;
  stale: boolean;
}

export interface StageSummary {
  key: string;
  blockers: string[];
  warnings: string[];
  approved: Review | null;
  pending: Review | null;
}

export interface HandoverState {
  current_stage: Stage | 'production';
  script_status: string | null;
  script_version: number | null;
  stages: Record<Stage, StageSummary>;
  history: Review[];
  can_edit: boolean;
}

export interface HandoverDetail {
  review: Review;
  snapshot: StageSnapshot;
  changes: string[];
  blockers: string[];
  warnings: string[];
}
