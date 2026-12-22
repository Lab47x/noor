// Offline build. The installed directory contains no intermediate files and is packaged as extraResources.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('../', import.meta.url));
let cmake = 'cmake';
const args = [];
if (process.platform === 'win32') {
  const where = join(process.env['ProgramFiles(x86)'] || 'C:/Program Files (x86)', 'Microsoft Visual Studio/Installer/vswhere.exe');
  if (existsSync(where)) {
    const vs = execFileSync(where, ['-latest', '-products', '*', '-requires',
      'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationPath'], { encoding: 'utf8' }).trim();
    const embedded = join(vs, 'Common7/IDE/CommonExtensions/Microsoft/CMake/CMake/bin/cmake.exe');
    if (vs && existsSync(embedded)) cmake = embedded;
  }
  args.push('-A', 'x64');
} else {
  args.push('-DCMAKE_BUILD_TYPE=Release');
  if (process.platform === 'darwin') args.push('-DCMAKE_OSX_ARCHITECTURES=arm64;x86_64', '-DCMAKE_OSX_DEPLOYMENT_TARGET=12.0');
}

const build = 'vendor/build-guide';
const run = (...args) => execFileSync(cmake, args, { cwd, stdio: 'inherit' });
run('-S', 'native/motion-guide', '-B', build, ...args);
run('--build', build, '--config', 'Release');
run('--install', build, '--config', 'Release', '--prefix', join(cwd, 'vendor/guide'));
const bin = join(cwd, 'vendor/guide', process.platform === 'win32' ? 'noor-guide.exe' : 'noor-guide');
execFileSync(bin, ['--version'], { stdio: 'inherit' });
