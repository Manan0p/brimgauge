#!/usr/bin/env node

import { existsSync, rmSync, cpSync, readFileSync, writeFileSync, mkdirSync, lstatSync, unlinkSync, realpathSync } from 'node:fs';
import path, { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { homedir } from 'node:os';

export function isSupportedNodeVersion(versionString = process.versions.node) {
  if (typeof versionString !== 'string') return false;
  const clean = versionString.trim().replace(/^v/, '');
  const parts = clean.split('.');
  const major = parseInt(parts[0], 10);
  const minor = parseInt(parts[1], 10);
  if (Number.isNaN(major) || Number.isNaN(minor)) return false;
  if (major > 20) return true;
  if (major === 20 && minor >= 4) return true;
  return false;
}

const __dirname = dirname(fileURLToPath(import.meta.url));
export const rootDir = join(__dirname, '..');
export const sourcePluginDir = join(rootDir, 'dist', 'plugin');

export function getVersion() {
  try {
    const pkgPath = join(rootDir, 'package.json');
    if (existsSync(pkgPath)) {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
      if (pkg.version) return pkg.version;
    }
  } catch {}
  return '1.0.0';
}

export function showHelp() {
  console.log(`Brimgauge — Context gauge for Antigravity Desktop

Usage:
  brimgauge install [options]    Install the plugin
  brimgauge update [options]     Update the plugin in-place (preserves config edits)
  brimgauge uninstall [options]  Remove the plugin
  brimgauge --version, -v        Show version
  brimgauge --help, -h           Show this help message

Options:
  --project                      Target .agents/plugins/brimgauge in current directory
                                 (Default: ~/.gemini/config/plugins/brimgauge)
`);
}

export function resolvePluginDir(isProject, options = {}) {
  const pathModule = options.path || path;
  const currentDir = options.cwd || process.cwd();
  const userHome = options.home || homedir();

  if (isProject) {
    const pluginsBase = pathModule.resolve(currentDir, '.agents', 'plugins');
    const targetDir = pathModule.resolve(pluginsBase, 'brimgauge');
    const legacyDir = pathModule.resolve(pluginsBase, 'headroom');
    return { pluginsBase, targetDir, legacyDir };
  }

  const pluginsBase = pathModule.resolve(userHome, '.gemini', 'config', 'plugins');
  const targetDir = pathModule.resolve(pluginsBase, 'brimgauge');
  const legacyDir = pathModule.resolve(pluginsBase, 'headroom');
  return { pluginsBase, targetDir, legacyDir };
}

export function validateTargetPath(targetDir, pluginsBase, options = {}) {
  const pathModule = options.path || path;
  const userHome = pathModule.resolve(options.home || homedir());
  const currentDir = pathModule.resolve(options.cwd || process.cwd());
  const resolvedTarget = pathModule.resolve(targetDir);
  const resolvedBase = pathModule.resolve(pluginsBase);
  const parsed = pathModule.parse(resolvedTarget);

  if (resolvedTarget === parsed.root) {
    throw new Error(`Refusing to operate on root directory: ${targetDir}`);
  }
  if (resolvedTarget === userHome) {
    throw new Error(`Refusing to operate on home directory: ${targetDir}`);
  }
  if (resolvedTarget === currentDir) {
    throw new Error(`Refusing to operate on current working directory: ${targetDir}`);
  }

  const rel = pathModule.relative(resolvedBase, resolvedTarget);
  if (!rel || rel.startsWith('..') || pathModule.isAbsolute(rel)) {
    throw new Error(`Target path '${targetDir}' is not inside the expected plugins directory '${pluginsBase}'.`);
  }

  if (existsSync(resolvedTarget)) {
    const stat = lstatSync(resolvedTarget);
    if (stat.isSymbolicLink()) {
      throw new Error(`Refusing to operate on symlinked target path: ${targetDir}`);
    }
  }
}

export function safeRemoveDir(dirPath) {
  if (!existsSync(dirPath)) return;
  const stat = lstatSync(dirPath);
  if (stat.isSymbolicLink()) {
    unlinkSync(dirPath);
  } else {
    rmSync(dirPath, { recursive: true, force: true });
  }
}

export function isLegacyHeadroom(legacyDir) {
  if (!existsSync(legacyDir)) return false;

  const pluginJsonPath = join(legacyDir, 'plugin.json');
  const sidecarJsonPath = join(legacyDir, 'sidecars', 'headroom', 'sidecar.json');

  if (!existsSync(pluginJsonPath) || !existsSync(sidecarJsonPath)) {
    return false;
  }

  try {
    const pluginData = JSON.parse(readFileSync(pluginJsonPath, 'utf8'));
    if (!pluginData || typeof pluginData !== 'object' || pluginData.name !== 'headroom') {
      return false;
    }
  } catch {
    return false;
  }

  try {
    const sidecarData = JSON.parse(readFileSync(sidecarJsonPath, 'utf8'));
    if (!sidecarData || typeof sidecarData !== 'object' || sidecarData.display_name !== 'Headroom') {
      return false;
    }
  } catch {
    return false;
  }

  return true;
}

export function removeLegacyHeadroomIfMine(legacyDir) {
  if (!existsSync(legacyDir)) return;

  if (isLegacyHeadroom(legacyDir)) {
    try {
      safeRemoveDir(legacyDir);
      console.log("Found legacy 'headroom' plugin. Removed it.");
    } catch (err) {
      console.error(`Warning: Could not remove legacy 'headroom' plugin at ${legacyDir}: ${err.message}`);
    }
  } else {
    console.log("Found a 'headroom' folder that doesn't look like the old Brimgauge plugin. Left it untouched.");
  }
}

export function ensureSourceExists(sourceDir = sourcePluginDir) {
  if (!existsSync(sourceDir)) {
    console.error(`Error: Plugin build directory not found at ${sourceDir}.`);
    console.error(`If developing from source, run 'npm run build' before installing.`);
    process.exit(1);
  }
}

export function handleInstall(targetDir, legacyDir, sourceDir = sourcePluginDir) {
  ensureSourceExists(sourceDir);
  removeLegacyHeadroomIfMine(legacyDir);

  safeRemoveDir(targetDir);
  mkdirSync(targetDir, { recursive: true });
  cpSync(sourceDir, targetDir, { recursive: true, force: true });

  console.log(`Installed Brimgauge to: ${targetDir}`);
  console.log(`Restart Antigravity Desktop, then ask the agent: Open Brimgauge to check my context.`);
}

export function handleUpdate(targetDir, legacyDir, sourceDir = sourcePluginDir) {
  ensureSourceExists(sourceDir);
  removeLegacyHeadroomIfMine(legacyDir);

  const configPath = join(targetDir, 'sidecars', 'brimgauge', 'brimgauge.config.json');
  let userConfig = null;

  if (existsSync(configPath)) {
    try {
      userConfig = readFileSync(configPath, 'utf8');
    } catch {
      userConfig = null;
    }
  }

  mkdirSync(targetDir, { recursive: true });
  cpSync(sourceDir, targetDir, { recursive: true, force: true });

  if (userConfig !== null) {
    try {
      writeFileSync(configPath, userConfig, 'utf8');
      console.log(`Preserved existing configuration at ${configPath}`);
    } catch (err) {
      console.error(`Warning: Failed to restore user configuration: ${err.message}`);
    }
  }

  console.log(`Updated Brimgauge at: ${targetDir}`);
  console.log(`Restart Antigravity Desktop, then ask the agent: Open Brimgauge to check my context.`);
}

export function handleUninstall(targetDir) {
  let removed = false;
  if (existsSync(targetDir)) {
    safeRemoveDir(targetDir);
    console.log(`Uninstalled Brimgauge from: ${targetDir}`);
    removed = true;
  }

  if (!removed) {
    console.log(`Brimgauge is not installed at: ${targetDir}`);
  }
}

export function runCli(args = process.argv.slice(2), options = {}) {
  if (!isSupportedNodeVersion(process.versions.node)) {
    console.error(`Error: Node.js version 20.4.0 or higher is required. Current version is ${process.version}.`);
    process.exit(1);
  }

  if (args.length === 0 || args.includes('--help') || args.includes('-h') || args.includes('help')) {
    showHelp();
    return;
  }

  if (args.includes('--version') || args.includes('-v') || args.includes('version')) {
    console.log(getVersion());
    return;
  }

  const isProject = args.includes('--project');
  const command = args.find((a) => !a.startsWith('-'));

  if (!command) {
    showHelp();
    return;
  }

  const { pluginsBase, targetDir, legacyDir } = resolvePluginDir(isProject, options);

  try {
    validateTargetPath(targetDir, pluginsBase, options);

    switch (command) {
      case 'install':
        handleInstall(targetDir, legacyDir, options.sourceDir || sourcePluginDir);
        break;
      case 'update':
        handleUpdate(targetDir, legacyDir, options.sourceDir || sourcePluginDir);
        break;
      case 'uninstall':
        handleUninstall(targetDir);
        break;
      default:
        console.error(`Unknown command: '${command}'. See 'brimgauge --help' for available commands.`);
        process.exit(1);
    }
  } catch (err) {
    if (err.code === 'EACCES' || err.code === 'EPERM') {
      console.error(`Permission error: Access denied to '${err.path || targetDir}'. Try running with required permissions.`);
    } else if (err.code === 'ENOENT') {
      console.error(`File error: '${err.path || 'target'}' not found.`);
    } else {
      console.error(`Error: ${err.message}`);
    }
    process.exit(1);
  }
}

export function isMainModule(argvPath = process.argv[1], metaUrl = import.meta.url) {
  if (!argvPath || !metaUrl) return false;
  try {
    const realArgv = realpathSync(path.resolve(argvPath));
    const realMeta = realpathSync(fileURLToPath(metaUrl));
    if (process.platform === 'win32') {
      return realArgv.toLowerCase() === realMeta.toLowerCase();
    }
    return realArgv === realMeta;
  } catch {
    return false;
  }
}

if (isMainModule()) {
  runCli();
}
