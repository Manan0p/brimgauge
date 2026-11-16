import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, symlinkSync } from 'node:fs';
import path, { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import os from 'node:os';

import {
  isSupportedNodeVersion,
  resolvePluginDir,
  validateTargetPath,
  isLegacyHeadroom,
  safeRemoveDir,
  getVersion,
  isMainModule,
} from '../bin/brimgauge.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const cliPath = path.join(repoRoot, 'bin', 'brimgauge.mjs');

function runCliProcess(args = [], envOverrides = {}, cwd = repoRoot) {
  const env = {
    ...process.env,
    ...envOverrides,
  };
  return spawnSync(process.execPath, [cliPath, ...args], {
    cwd,
    env,
    encoding: 'utf8',
  });
}

test('Node version check function validates versions correctly', () => {
  assert.strictEqual(isSupportedNodeVersion('18.0.0'), false);
  assert.strictEqual(isSupportedNodeVersion('20.3.9'), false);
  assert.strictEqual(isSupportedNodeVersion('20.4.0'), true);
  assert.strictEqual(isSupportedNodeVersion('22.0.0'), true);
  assert.strictEqual(isSupportedNodeVersion('v18.0.0'), false);
  assert.strictEqual(isSupportedNodeVersion('v20.4.0'), true);
  assert.strictEqual(isSupportedNodeVersion('26.7.0'), true);
  assert.strictEqual(isSupportedNodeVersion('invalid'), false);
});

test('Windows path handling produces correct paths with win32 semantics', () => {
  const winHome = 'C:\\Users\\testuser';
  const resolved = resolvePluginDir(false, { path: path.win32, home: winHome });

  assert.strictEqual(resolved.pluginsBase, 'C:\\Users\\testuser\\.gemini\\config\\plugins');
  assert.strictEqual(resolved.targetDir, 'C:\\Users\\testuser\\.gemini\\config\\plugins\\brimgauge');
  assert.strictEqual(resolved.legacyDir, 'C:\\Users\\testuser\\.gemini\\config\\plugins\\headroom');

  const winCwd = 'D:\\projects\\demo';
  const projResolved = resolvePluginDir(true, { path: path.win32, cwd: winCwd });
  assert.strictEqual(projResolved.pluginsBase, 'D:\\projects\\demo\\.agents\\plugins');
  assert.strictEqual(projResolved.targetDir, 'D:\\projects\\demo\\.agents\\plugins\\brimgauge');
  assert.strictEqual(projResolved.legacyDir, 'D:\\projects\\demo\\.agents\\plugins\\headroom');
});

test('Path safety refuses targets equal to HOME, root, CWD, outside base, or symlinks', () => {
  const fakeHome = 'C:\\Users\\fakehome';
  const fakePlugins = 'C:\\Users\\fakehome\\.gemini\\config\\plugins';

  // Target equal to HOME
  assert.throws(
    () => validateTargetPath(fakeHome, fakePlugins, { path: path.win32, home: fakeHome }),
    /Refusing to operate on home directory/
  );

  // Target equal to root
  assert.throws(
    () => validateTargetPath('C:\\', fakePlugins, { path: path.win32, home: fakeHome }),
    /Refusing to operate on root directory/
  );

  // Target equal to CWD
  assert.throws(
    () => validateTargetPath('D:\\working', 'D:\\working\\.agents\\plugins', { path: path.win32, cwd: 'D:\\working' }),
    /Refusing to operate on current working directory/
  );

  // Target outside plugins base
  assert.throws(
    () => validateTargetPath('C:\\Users\\fakehome\\other', fakePlugins, { path: path.win32, home: fakeHome }),
    /Target path '.*' is not inside the expected plugins directory/
  );

  // Symlinked target
  const tempDir = mkdtempSync(join(os.tmpdir(), 'brim-symtest-'));
  try {
    const realTarget = join(tempDir, 'real-target');
    const symlinkTarget = join(tempDir, 'plugins', 'brimgauge');
    mkdirSync(realTarget);
    mkdirSync(join(tempDir, 'plugins'), { recursive: true });
    symlinkSync(realTarget, symlinkTarget, 'junction');

    assert.throws(
      () => validateTargetPath(symlinkTarget, join(tempDir, 'plugins')),
      /Refusing to operate on symlinked target path/
    );
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test('CLI flags: --help, --version, and unknown commands', () => {
  // --help
  const helpRes = runCliProcess(['--help']);
  assert.strictEqual(helpRes.status, 0);
  assert.match(helpRes.stdout, /Brimgauge — Context gauge for Antigravity Desktop/);
  assert.match(helpRes.stdout, /Usage:/);

  // --version
  const verRes = runCliProcess(['--version']);
  assert.strictEqual(verRes.status, 0);
  assert.strictEqual(verRes.stdout.trim(), getVersion());

  // Unknown command
  const unknownRes = runCliProcess(['nonexistent-command']);
  assert.strictEqual(unknownRes.status, 1);
  assert.match(unknownRes.stderr, /Unknown command: 'nonexistent-command'/);
  assert.doesNotMatch(unknownRes.stderr, /\bat\b.*:\d+:\d+/); // No stack trace
});

test('CLI install to global target path and install --project', () => {
  const tempDir = mkdtempSync(join(os.tmpdir(), 'brim-inst-test-'));
  const fakeHome = join(tempDir, 'fakehome');
  const tempProject = join(tempDir, 'project');
  mkdirSync(fakeHome, { recursive: true });
  mkdirSync(tempProject, { recursive: true });

  const env = {
    HOME: fakeHome,
    USERPROFILE: fakeHome,
    HOMEDRIVE: fakeHome.split(':')[0] ? fakeHome.split(':')[0] + ':' : '',
    HOMEPATH: fakeHome.split(':')[1] || fakeHome,
  };

  try {
    // 1. Global install
    const resGlobal = runCliProcess(['install'], env);
    assert.strictEqual(resGlobal.status, 0, `Global install failed: ${resGlobal.stderr}`);
    const globalPlugin = join(fakeHome, '.gemini', 'config', 'plugins', 'brimgauge');
    assert.ok(existsSync(join(globalPlugin, 'plugin.json')));
    assert.ok(existsSync(join(globalPlugin, 'sidecars', 'brimgauge', 'server.mjs')));
    assert.ok(existsSync(join(globalPlugin, 'sidecars', 'brimgauge', 'brimgauge.config.json')));

    // 2. Project install
    const resProject = runCliProcess(['install', '--project'], env, tempProject);
    assert.strictEqual(resProject.status, 0, `Project install failed: ${resProject.stderr}`);
    const projectPlugin = join(tempProject, '.agents', 'plugins', 'brimgauge');
    assert.ok(existsSync(join(projectPlugin, 'plugin.json')));
    assert.ok(existsSync(join(projectPlugin, 'sidecars', 'brimgauge', 'server.mjs')));
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test('CLI update preserves edited brimgauge.config.json and creates it if missing', () => {
  const tempDir = mkdtempSync(join(os.tmpdir(), 'brim-upd-test-'));
  const fakeHome = join(tempDir, 'fakehome');
  mkdirSync(fakeHome, { recursive: true });

  const env = {
    HOME: fakeHome,
    USERPROFILE: fakeHome,
    HOMEDRIVE: fakeHome.split(':')[0] ? fakeHome.split(':')[0] + ':' : '',
    HOMEPATH: fakeHome.split(':')[1] || fakeHome,
  };

  try {
    // Install first
    runCliProcess(['install'], env);
    const cfgPath = join(fakeHome, '.gemini', 'config', 'plugins', 'brimgauge', 'sidecars', 'brimgauge', 'brimgauge.config.json');
    assert.ok(existsSync(cfgPath));

    // Edit config
    const customConfig = JSON.parse(readFileSync(cfgPath, 'utf8'));
    customConfig.customTokenLimit = 999999;
    writeFileSync(cfgPath, JSON.stringify(customConfig, null, 2), 'utf8');

    // Update
    const resUpdate = runCliProcess(['update'], env);
    assert.strictEqual(resUpdate.status, 0);
    const updatedConfig = JSON.parse(readFileSync(cfgPath, 'utf8'));
    assert.strictEqual(updatedConfig.customTokenLimit, 999999, 'User configuration edit must be preserved');

    // Now delete config and verify update creates it
    rmSync(cfgPath);
    assert.ok(!existsSync(cfgPath));
    const resUpdate2 = runCliProcess(['update'], env);
    assert.strictEqual(resUpdate2.status, 0);
    assert.ok(existsSync(cfgPath), 'Config must be created if missing during update');
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test('Legacy cleanup removes only matching headroom plugin, leaves non-matching alone', () => {
  const tempDir = mkdtempSync(join(os.tmpdir(), 'brim-clean-test-'));
  const fakeHome = join(tempDir, 'fakehome');
  mkdirSync(fakeHome, { recursive: true });

  const env = {
    HOME: fakeHome,
    USERPROFILE: fakeHome,
    HOMEDRIVE: fakeHome.split(':')[0] ? fakeHome.split(':')[0] + ':' : '',
    HOMEPATH: fakeHome.split(':')[1] || fakeHome,
  };

  const pluginsDir = join(fakeHome, '.gemini', 'config', 'plugins');
  const headroomDir = join(pluginsDir, 'headroom');

  try {
    // 1. Create a non-matching headroom directory
    mkdirSync(headroomDir, { recursive: true });
    writeFileSync(join(headroomDir, 'plugin.json'), JSON.stringify({ name: 'unrelated-plugin' }));

    const resNonMatch = runCliProcess(['install'], env);
    assert.strictEqual(resNonMatch.status, 0);
    assert.match(
      resNonMatch.stdout,
      /Found a 'headroom' folder that doesn't look like the old Brimgauge plugin\. Left it untouched\./
    );
    assert.ok(existsSync(headroomDir), 'Non-matching headroom folder must NOT be deleted');

    // 2. Create a matching old headroom directory
    rmSync(headroomDir, { recursive: true, force: true });
    mkdirSync(join(headroomDir, 'sidecars', 'headroom'), { recursive: true });
    writeFileSync(join(headroomDir, 'plugin.json'), JSON.stringify({ name: 'headroom' }));
    writeFileSync(
      join(headroomDir, 'sidecars', 'headroom', 'sidecar.json'),
      JSON.stringify({ display_name: 'Headroom' })
    );

    const resMatch = runCliProcess(['install'], env);
    assert.strictEqual(resMatch.status, 0);
    assert.match(resMatch.stdout, /Found legacy 'headroom' plugin\. Removed it\./);
    assert.ok(!existsSync(headroomDir), 'Matching old headroom plugin must be removed');
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test('CLI uninstall removes only brimgauge and leaves an unrelated headroom folder untouched', () => {
  const tempDir = mkdtempSync(join(os.tmpdir(), 'brim-uninst-test-'));
  const fakeHome = join(tempDir, 'fakehome');
  mkdirSync(fakeHome, { recursive: true });

  const env = {
    HOME: fakeHome,
    USERPROFILE: fakeHome,
    HOMEDRIVE: fakeHome.split(':')[0] ? fakeHome.split(':')[0] + ':' : '',
    HOMEPATH: fakeHome.split(':')[1] || fakeHome,
  };

  const pluginsDir = join(fakeHome, '.gemini', 'config', 'plugins');
  const brimgaugeDir = join(pluginsDir, 'brimgauge');
  const headroomDir = join(pluginsDir, 'headroom');

  try {
    // Install brimgauge
    runCliProcess(['install'], env);
    assert.ok(existsSync(brimgaugeDir));

    // Place an unrelated headroom folder
    mkdirSync(headroomDir, { recursive: true });
    writeFileSync(join(headroomDir, 'data.txt'), 'some other plugin');

    // Run uninstall
    const uninstRes = runCliProcess(['uninstall'], env);
    assert.strictEqual(uninstRes.status, 0);
    assert.match(uninstRes.stdout, /Uninstalled Brimgauge from:/);
    assert.ok(!existsSync(brimgaugeDir), 'brimgauge directory must be removed');
    assert.ok(existsSync(headroomDir), 'headroom folder must remain untouched on uninstall');
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test('isMainModule unit test: resolves real paths accurately', () => {
  assert.strictEqual(isMainModule(cliPath, fileURLToPath(import.meta.url)), false);
  const cliMetaUrl = pathToFileURL(cliPath).href;
  assert.strictEqual(isMainModule(cliPath, cliMetaUrl), true);
  assert.strictEqual(isMainModule(null, cliMetaUrl), false);
  assert.strictEqual(isMainModule('non-existent-path-12345', cliMetaUrl), false);
});

test('CLI executed via symlink runs correctly and isMainModule resolves symlink target', (t) => {
  const tempDir = mkdtempSync(join(os.tmpdir(), 'brim-symbin-test-'));
  const symlinkBin = join(tempDir, 'brimgauge-symlink.mjs');
  const fakeHome = join(tempDir, 'fakehome');
  mkdirSync(fakeHome, { recursive: true });

  const env = {
    ...process.env,
    HOME: fakeHome,
    USERPROFILE: fakeHome,
    HOMEDRIVE: fakeHome.split(':')[0] ? fakeHome.split(':')[0] + ':' : '',
    HOMEPATH: fakeHome.split(':')[1] || fakeHome,
  };

  try {
    try {
      symlinkSync(cliPath, symlinkBin, 'file');
    } catch (err) {
      if (err.code === 'EPERM' || err.code === 'EACCES') {
        t.skip('File symlink creation is not permitted on this environment (e.g. Windows non-developer mode)');
        return;
      }
      throw err;
    }

    // 1. Run `node <symlink> --version`
    const verRes = spawnSync(process.execPath, [symlinkBin, '--version'], {
      env,
      encoding: 'utf8',
    });
    assert.strictEqual(verRes.status, 0, `Symlink --version failed: ${verRes.stderr}`);
    assert.strictEqual(verRes.stdout.trim(), getVersion());

    // 2. Run `node <symlink> install` with fake HOME
    const instRes = spawnSync(process.execPath, [symlinkBin, 'install'], {
      env,
      encoding: 'utf8',
    });
    assert.strictEqual(instRes.status, 0, `Symlink install failed: ${instRes.stderr}`);
    const installedPlugin = join(fakeHome, '.gemini', 'config', 'plugins', 'brimgauge');
    assert.ok(existsSync(join(installedPlugin, 'plugin.json')), 'plugin.json must exist in installed dir');
    assert.ok(existsSync(join(installedPlugin, 'sidecars', 'brimgauge', 'server.mjs')), 'bundled server.mjs must exist');
    assert.ok(existsSync(join(installedPlugin, 'sidecars', 'brimgauge', 'index.html')), 'minified index.html must exist');
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});
