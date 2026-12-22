# Noor motion guide

The guide is an offline rehearsal tool. A scene consists of geometry and camera tracks. The C++ executable reads a numeric scene on standard input, writes RGB24 frames on standard output and sends progress and diagnostics to standard error. The executable takes no paths and has no provider or network integration.

## Build and test

Run `npm run build:guide` in the repository root with CMake 3.16 or newer and a C++17 compiler. The script finds Visual Studio Build Tools on Windows and installs the helper under `vendor/guide/`. A macOS build targets both arm64 and x64. Build the helper before packaging. Ordinary app development and existing project playback can continue without it.

Run `npm test -- test/guide.test.ts` after building. Native tests skip if no executable exists. Export tests require FFmpeg with a working encoder. The tests can use ffprobe to count decoded frames or FFmpeg alone. `NOOR_GUIDE`, `NOOR_FFMPEG`, and the test-only `NOOR_FFPROBE` select local executables. Packaged desktop builds use the staged helper in Electron resources.

## Version 1 scene

[GuideSceneSchema](../../src/shared/guide.ts) defines the editable JSON. The staircase example represents shot 06 of the 45-second fixture. Its 120 frames at 24 fps cover the interval [0, 5) seconds. Frame 48 starts the default follow. The lantern is a child of the actor's hand. The foreground rail occludes it in the opening frame. By frame 72 it is visible. The camera and actor have independent tracks.

- Coordinates are right-handed metres with +Y up. The camera looks from eye to target, with right given by forward cross world up. Straight vertical look directions are unsupported. The horizontal sensor spans 36 mm. Depth clipping spans 0.05 to 500 metres.
- Transforms rotate in local X, then Y, then Z order in radians, then translate into parent space. Box dimensions and sphere diameters are local and do not scale descendants. Parents must precede children. A fixed flag records a direction to preserve that object when editing the scene. It does not disable its existing animation.
- Every track starts at local frame zero. Each key sets the interpolation to the next key. Linear is the default, ease uses smoothstep, and hold jumps at the next key. Angles are unwrapped, so use a full turn of 2π to request a revolution. A final key holds. Event labels and edit flags stay in Noor.
- Frames are integers in [0, frames). Rates use the film clock. A scene allows at most 1,800 frames, 256 objects, 8,192 total animation keys and 128 markers. Dimensions must be even, between 16 and 1,920 inclusive, with up to 2,073,600 pixels.
- [guideInput](../../src/server/guide.ts) sends the version, dimensions, total frames, requested start and count, camera track, object count and objects. Each track begins with a key count. Each key contains frame, interpolation (hold 0, linear 1, ease 2), position and either Euler rotation or camera target and lens. Each object begins with primitive (box 0, sphere 1), parent index (root −1), three dimensions and three RGB values, then its pose track. No timeline rate is needed to evaluate an integer frame. The supervisor supplies the rate to FFmpeg.

## Scope

The backend can serve an individual PNG without FFmpeg or pipe a complete shot to FFmpeg for a silent MP4. Requests are bounded to four simultaneous jobs, eight seconds per preview and three minutes per encode. A 24 MiB session cache holds at most 240 entries and skips MP4s larger than 8 MiB. Rendering keys include the helper version, numeric scene, frame range, frame rate, preset and encoder where applicable. Rewording a marker preserves a cached result.

The guide service does not select a master, create a generation job, persist approvals or retain a project library across restarts. Callers own the returned export until they call its cleanup function. Cross-session storage, guide revision history, approval records and recovery after a hard crash need the rehearsal data model.
