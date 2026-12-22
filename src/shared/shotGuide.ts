import { z } from 'zod';
import { GuideSceneSchema, type GuideScene } from './guide';
import { frameFor } from './timeline';

const moves = ['push', 'pull', 'pan-l', 'pan-r', 'tilt', 'static'] as const;
export const cameraMoves = {
  push: 'Push in', pull: 'Pull back', 'pan-l': 'Track left', 'pan-r': 'Track right', tilt: 'Tilt up', static: 'Fixed',
};
export const ShotGuideSettings = z.strictObject({
  preset: z.literal('camera_v1'),
  lensMm: z.int().min(18).max(85),
  move: z.enum(moves),
  startFrame: z.int().min(0).max(1799),
  distance: z.int().min(0).max(100),
});
export type ShotGuideControls = z.infer<typeof ShotGuideSettings>;
export interface ShotGuideTiming { aspect: string; frames: number; fps: GuideScene['fps'] }
export interface ShotGuideVersion extends ShotGuideTiming {
  id: string; version: number; settings: ShotGuideControls; media_hash: string;
  source_hash: string; approved_at: string | null;
}
export interface ShotGuideSheet extends ShotGuideTiming {
  source_hash: string; number: string; description: string; move: string;
  keyframe: string | null; versions: ShotGuideVersion[];
}

export function defaultGuide(sheet: ShotGuideSheet): ShotGuideControls {
  return { preset: 'camera_v1', lensMm: 38, startFrame: 0, distance: 65,
    move: z.enum(moves).catch('push').parse(sheet.move) };
}

/** A neutral subject with foreground uprights and a tiled stage to make camera travel visible.
 * The original six storyboard camera directions use the same explicit frame clock as the film. */
export function cameraGuide({ frames, fps, aspect }: ShotGuideTiming, settings: ShotGuideControls): GuideScene {
  const { lensMm, startFrame, distance, move } = settings;
  const { width, height } = frameFor(aspect).render;
  const objects: GuideScene['objects'] = [];
  type Vec = [number, number, number];
  function add(id: string, size: Vec, position: Vec, color: string, primitive: 'box' | 'sphere' = 'box') {
    objects.push({ id, primitive, color, size, fixed: true, poses: [{ frame: 0, position, rotation: [0, 0, 0] }] });
  }
  add('floor', [32, 0.2, 32], [0, -0.1, 0], '#607888');
  add('wall', [32, 16, 0.3], [0, 6, -6], '#7896ae');
  for (let i = 0; i < 21; i++) {
    add('depth' + i, [0.015, 0.01, 16], [i - 10, 0, 2], '#99acb4');
    add('width' + i, [32, 0.01, 0.015], [0, 0, i - 6], '#99acb4');
  }
  for (let i = 0; i < 15; i++) add('rib' + i, [0.22, 12, 0.4], [(i - 7) * 1.5, 5, -5.7], '#55748e');
  for (const sign of [-1, 1]) {
    const side = sign < 0 ? 'l' : 'r';
    add('post' + side, [0.16, 3.2, 0.16], [sign * 1.68, 1.6, 1.22], '#26465f');
    add('leg' + side, [0.18, 0.89, 0.22], [sign * 0.11, 0.46, 0], '#334766');
    add('boot' + side, [0.20, 0.13, 0.33], [sign * 0.11, 0.07, 0.045], '#23334a');
    add('arm' + side, [0.15, 0.65, 0.2], [sign * 0.255, 1.18, 0], '#d28145', 'sphere');
  }
  add('torso', [0.50, 0.84, 0.34], [0, 1.18, 0], '#ef923f', 'sphere');
  add('head', [0.31, 0.37, 0.31], [0, 1.71, 0], '#ffe1a2', 'sphere');

  const last = frames - 1;
  // Portrait projects need a narrower field at the same subject height.
  const z = 5.4 * Math.max(0.48, (width / height) / (16 / 9));
  const travel = distance / 100;
  const truck = move === 'pan-l' ? -1 : move === 'pan-r' ? 1 : 0;
  function cameraKey(frame: number, fraction: number): GuideScene['camera'][number] {
    const x = truck * (fraction - 0.5) * travel * z * 0.55;
    const y = 1 + (move === 'tilt' ? (fraction - 0.5) * travel * 1.55 : 0);
    const push = move === 'push' ? fraction : move === 'pull' ? 1 - fraction : 0;
    return { frame, lensMm, eye: [x, 1.35, z * (1 - 0.45 * travel * push)], target: [0, y, 0], interpolation: 'ease' };
  }
  const camera = [cameraKey(0, 0)];
  if (startFrame > 0) camera.push(cameraKey(startFrame, 0));
  if (last > startFrame) camera.push(cameraKey(last, 1));
  return GuideSceneSchema.parse({
    version: 1, fps, frames, width: width / 3, height: height / 3, camera, objects,
    markers: move === 'static' ? [] : [{ frame: startFrame, label: cameraMoves[move] }],
  });
}
