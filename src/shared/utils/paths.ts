// paths.ts: Path utility functions related to Antigravity.

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
  GEMINI_ROOT_DIR_NAME,
  ANTIGRAVITY_DIR_NAME,
  ANTIGRAVITY_LEGACY_DIR_NAME,
  ANTIGRAVITY_CLI_DIR_NAME,
  CONFIG_DIR_NAME,
  MCP_CONFIG_FILE_NAME,
  BROWSER_ALLOWLIST_FILE_NAME
} from "./constants";
import { isAntigravityApp } from "./platform";

export interface CacheDirResolutionDeps {
  rootDir?: string;
  exists?: (targetPath: string) => boolean;
  /** Whether Google's Antigravity extension is installed in this editor (editors other than Antigravity) */
  antigravityExtension?: boolean;
}

function hasCacheSubdirs(baseDir: string, exists: (targetPath: string) => boolean): boolean {
  return exists(path.join(baseDir, "brain")) || exists(path.join(baseDir, "conversations"));
}

export function getGeminiRootDir(): string {
  return path.join(os.homedir(), GEMINI_ROOT_DIR_NAME);
}

/**
 * Resolves the Antigravity IDE app data directory under `.gemini/`.
 * Prefers modern `~/.gemini/antigravity` (2.6+), falling back to legacy `~/.gemini/antigravity-ide`
 * when only legacy cache subdirectories exist.
 */
export function getGeminiBaseDir(deps?: CacheDirResolutionDeps): string {
  const rootDir = deps?.rootDir ?? getGeminiRootDir();
  const exists = deps?.exists ?? fs.existsSync;
  const modernDir = path.join(rootDir, ANTIGRAVITY_DIR_NAME);
  if (hasCacheSubdirs(modernDir, exists)) {
    return modernDir;
  }
  const legacyDir = path.join(rootDir, ANTIGRAVITY_LEGACY_DIR_NAME);
  if (hasCacheSubdirs(legacyDir, exists)) {
    return legacyDir;
  }
  return modernDir;
}

/** App data directory of the standalone agy CLI */
export function getCliBaseDir(rootDir: string = getGeminiRootDir()): string {
  return path.join(rootDir, ANTIGRAVITY_CLI_DIR_NAME);
}

/**
 * App data directory whose caches the cache view manages: the Antigravity IDE's own
 * inside Antigravity, the agy CLI's in other editors (e.g. VS Code). With Google's
 * Antigravity extension installed there, its backend (`agy --hub --app_data_dir=antigravity`)
 * uses the IDE's directory, so that one is managed unless only the CLI has caches.
 */
export function getCacheBaseDir(appName: string, deps?: CacheDirResolutionDeps): string {
  const ideDir = getGeminiBaseDir(deps);
  if (isAntigravityApp(appName)) {
    return ideDir;
  }
  const cliDir = getCliBaseDir(deps?.rootDir);
  const exists = deps?.exists ?? fs.existsSync;
  const usesIdeDir = deps?.antigravityExtension && (hasCacheSubdirs(ideDir, exists) || !hasCacheSubdirs(cliDir, exists));
  return usesIdeDir ? ideDir : cliDir;
}

export function getBrainDir(baseDir: string = getGeminiBaseDir()): string {
  return path.join(baseDir, "brain");
}

export function getConversationsDir(baseDir: string = getGeminiBaseDir()): string {
  return path.join(baseDir, "conversations");
}

export function getMcpConfigPath(): string {
  return path.join(getGeminiRootDir(), CONFIG_DIR_NAME, MCP_CONFIG_FILE_NAME);
}

export function getBrowserAllowlistPath(): string {
  return path.join(getGeminiRootDir(), CONFIG_DIR_NAME, BROWSER_ALLOWLIST_FILE_NAME);
}

export function getCodeContextsDir(baseDir: string = getGeminiBaseDir()): string {
  return getConversationsDir(baseDir);
}
