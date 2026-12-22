import { z } from 'zod';
import { FRAME_RATES } from './film';

const frame = z.number().int().min(0).max(1799);
const component = z.number().min(-1000).max(1000);
const vector = z.tuple([component, component, component]);
const extent = component.min(0.001);
const id = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/);
const timing = {
  frame,
  // Outgoing segment. A hold followed by another key makes a hard cut.
  interpolation: z.enum(['hold', 'linear', 'ease']).optional(),
};
const dimension = z.number().int().min(16).max(1920).multipleOf(2);
const pose = z.strictObject({ ...timing, position: vector, rotation: vector });
const object = z.strictObject({
  id,
  parent: id.optional(),
  primitive: z.enum(['box', 'sphere']),
  size: z.tuple([extent, extent, extent]),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  poses: z.array(pose).min(1).max(1800),
  fixed: z.boolean().optional(),
});
const camera = z.strictObject({
  ...timing, eye: vector, target: vector, lensMm: z.number().min(8).max(250),
});

/**
 * Local zero-based frames. Right-handed metres, +Y up. Euler radians, X then Y then Z.
 * 36 mm horizontal sensor, look at target with world up. Near/far planes 0.05/500 metres.
 * Mesh dimensions do not scale children. The final key holds through the end of the shot.
 */
export const GuideSceneSchema = z.strictObject({
  version: z.literal(1),
  width: dimension,
  height: dimension,
  fps: z.literal(FRAME_RATES),
  frames: z.number().int().min(1).max(1800),
  camera: z.array(camera).min(1).max(1800),
  objects: z.array(object).min(1).max(256),
  markers: z.array(z.strictObject({ frame, label: z.string().trim().min(1).max(96) })).max(128),
}).superRefine((scene, ctx) => {
  const error = (message: string) => ctx.addIssue({ code: 'custom', message });
  if (scene.width * scene.height > 1920 * 1080) error('Frame exceeds 1080p.');
  const ids = new Set<string>();
  let keys = 0;
  function validateTrack(track: { frame: number }[]) {
    keys += track.length;
    if (track[0]?.frame !== 0 || track.some((k, i) => k.frame >= scene.frames || (i && track[i - 1].frame >= k.frame))) {
      error('Tracks must start at zero, increase strictly and stay inside the shot.');
    }
  }
  validateTrack(scene.camera);
  for (const { eye, target } of scene.camera) {
    if (eye[0] === target[0] && eye[2] === target[2]) error('Camera needs a horizontal direction.');
  }
  for (const o of scene.objects) {
    if (ids.has(o.id)) error('Object IDs must be unique.');
    if (o.parent && !ids.has(o.parent)) error('A parent must appear before its children.');
    ids.add(o.id);
    validateTrack(o.poses);
  }
  if (keys > 8192) error('Too many guide keys.');
  if (scene.markers.some(m => m.frame >= scene.frames)) error('Marker outside the shot.');
});

export type GuideScene = z.infer<typeof GuideSceneSchema>;
type Vec = z.infer<typeof vector>;
type Pose = z.infer<typeof pose>;
type Camera = z.infer<typeof camera>;
type Shape = z.infer<typeof object>;

/** The staircase exercise. At 24 fps this is a five-second shot. Camera edits preserve the actor's blocking. */
export function staircaseGuide({ lensMm = 38, followFrame, fps = 24, frames = 120 }: {
  lensMm?: number; followFrame?: number; fps?: GuideScene['fps']; frames?: number;
} = {}): GuideScene {
  const last = frame.parse(frames - 1);
  const follow = followFrame ?? Math.min(48, Math.round(last * 0.4));
  if (!Number.isInteger(follow) || follow < 0 || follow > last) throw new Error('Follow frame outside the shot.');
  const objects: Shape[] = [];
  const zero: Vec = [0, 0, 0];
  function key(position: Vec, rotation: Vec = zero, frame = 0): Pose { return { frame, position, rotation }; }
  function add(id: string, size: Vec, color: string, poses: Pose[], parent?: string, primitive: Shape['primitive'] = 'box') {
    objects.push({ id, size, color, poses, parent, primitive, fixed: !parent && poses.length === 1 });
  }
  const stone = '#526382', tread = '#a0b1c8', metal = '#37516a', brass = '#edaf61';
  const rise = 0.18, run = 0.41, steps = 12;
  const start = -steps * run / 2, top = steps * rise;
  const slope = Math.atan(rise / run);
  add('floor', [20, 0.25, 12], stone, [key([0, -0.125, 0])]);
  for (let i = 0; i <= steps; i++) {
    const x = start + i * run, y = i * rise;
    if (i > 0) add('step' + i, [run, y, 2], stone, [key([x, y / 2, 0])]);
    add('tread' + i, [run + 0.05, 0.04, 2.04], tread, [key([x, y, 0])]);
    if (i % 2 === 0) {
      for (const z of [-0.94, 0.94]) {
        add((z > 0 ? 'post' : 'farPost') + i, [0.055, 1.15, 0.06], metal, [key([x, y + 0.55, z])]);
      }
    }
  }
  for (const z of [-0.94, 0.94]) {
    const id = z > 0 ? 'rail' : 'farRail';
    const span = steps * Math.hypot(run, rise) + 0.3;
    add(id, [span, 0.17, 0.1], metal, [key([0, top / 2 + 1.09, z], [0, 0, slope])]);
    add(id + 'Trim', [span, 0.035, 0.115], brass, [key([0, top / 2 + 1.19, z], [0, 0, slope])]);
  }
  add('landing', [4, top, 2.05], stone, [key([-start + 2 + run / 2, top / 2, 0])]);
  add('platform', [4, 0.04, 2.06], tread, [key([-start + 2 + run / 2, top, 0])]);
  for (let i = 0; i < 6; i++) {
    add('pillar' + i, [0.38, 14, 0.38], '#4a5d75', [key([-6 + i * 2.5, 5, -3.5])]);
  }

  // Two equal-length segments. Solve at the blocking keys so the helper only needs plain transforms.
  function limb() { return { upper: [] as Pose[], lower: [] as Pose[], tip: [] as Pose[] }; }
  function bend(track: ReturnType<typeof limb>, root: Vec, tip: Vec, length: number, side: 1 | -1, f: number) {
    const dx = tip[0] - root[0], dy = tip[1] - root[1], d = Math.hypot(dx, dy);
    const h = side * Math.sqrt(Math.max(0, length ** 2 - d * d / 4)) / d;
    const joint: Vec = [root[0] + dx / 2 - dy * h, root[1] + dy / 2 + dx * h, tip[2]];
    function segment(a: Vec, b: Vec) {
      return key([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, a[2]],
        [0, 0, Math.atan2(b[1] - a[1], b[0] - a[0])], f);
    }
    track.upper.push(segment(root, joint));
    track.lower.push(segment(joint, tip));
    track.tip.push(key(tip, zero, f));
  }
  const trajectory: Pose[] = [], hand = limb(), legs = [limb(), limb()];
  const duration = Math.min(last, (steps + 1) * 5);
  for (let i = 0; i <= duration; i++) {
    const u = i / (duration || 1), f = Math.round(last * u);
    const t = (steps + 1) * u;
    const step = Math.floor(t), phase = t - step;
    const centre = Math.max(0, t - 0.5);
    const x = centre * run, y = 1.075 + Math.min(top, centre * rise);
    trajectory.push(key([start + x, y, 0], zero, f));
    const lift = Math.min(1, Math.max(0, (u - 0.28) / 0.12));
    bend(hand, [0, 0.21, 0.26], [0.4, 0.38 + lift * 0.44, 0.26], 0.37, -1, f);
    for (const [side, leg] of legs.entries()) {
      const z = side ? -0.115 : 0.115;
      const swing = step % 2 === side;
      const stride = swing ? Math.max(0, step - 1 + phase * 2) : step;
      const footY = Math.min(top, stride * rise) + 0.1 + (swing ? Math.sin(phase * Math.PI) * 0.24 : 0);
      bend(leg, [0, -0.24, z], [stride * run - x, footY - y, z], 0.43, 1, f);
    }
  }
  const coat = '#fa8155', shadow = '#b25349', skin = '#ffca91';
  add('actor', [0.37, 0.71, 0.46], coat, trajectory, undefined, 'sphere');
  add('head', [0.36, 0.41, 0.34], skin, [key([0, 0.54, 0])], 'actor', 'sphere');
  add('hood', [0.39, 0.47, 0.39], shadow, [key([-0.09, 0.055, 0])], 'head', 'sphere');
  for (const [side, leg] of legs.entries()) {
    const color = side ? '#384363' : '#28334c';
    add('thigh' + side, [0.49, 0.15, 0.16], color, leg.upper, 'actor');
    add('shin' + side, [0.47, 0.13, 0.14], color, leg.lower, 'actor');
    add('boot' + side, [0.27, 0.14, 0.16], '#172036', leg.tip, 'actor');
  }
  add('arm', [0.16, 0.59, 0.15], shadow, [key([-0.1, 0, -0.23], [0, 0, -0.38])], 'actor');
  add('sleeve', [0.44, 0.15, 0.17], coat, hand.upper, 'actor');
  add('forearm', [0.41, 0.14, 0.15], coat, hand.lower, 'actor');
  add('hand', [0.15, 0.15, 0.15], skin, hand.tip, 'actor', 'sphere');
  add('loop', [0.035, 0.16, 0.035], brass, [key([0, -0.08, 0])], 'hand');
  add('lantern', [0.2, 0.23, 0.18], '#ffed69', [key([0, -0.265, 0])], 'hand');
  for (const i of [-1, 1]) {
    add(i < 0 ? 'base' : 'cap', [0.235, 0.04, 0.21], brass, [key([0, i * 0.13, 0])], 'lantern');
  }

  const camera: Camera[] = [{
    frame: 0, interpolation: follow ? 'hold' : 'ease', eye: [-0.35, 3.45, 6.9], target: [-1.15, 1.49, 0], lensMm,
  }];
  if (follow) camera.push({ ...camera[0], frame: follow, interpolation: 'ease' });
  if (last > follow) camera.push({ frame: last, eye: [3.35, 4.34, 6.5], target: [2.1, 2.83, 0], lensMm });
  return GuideSceneSchema.parse({
    version: 1, width: 640, height: 360, fps, frames, camera, objects,
    markers: [{ frame: follow, label: 'Begin camera follow' }, { frame: last, label: 'Right landing' }],
  });
}
