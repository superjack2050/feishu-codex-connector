import { constants } from 'node:fs';
import { access, cp, mkdir, readdir, readFile, rm, rename, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { ensureDir, readJsonFile, writeJsonAtomic, writeTextAtomic } from '../platform/atomic.js';
import { bridgePaths, profilePaths, type BridgePaths, type ProfilePaths } from './paths.js';
import { LocalKeystore } from './keystore.js';
import {
  createDefaultProfileConfig,
  normalizeProfileConfig,
  redactProfileConfig,
  type CodexAuthMode,
  type CreateProfileInput,
  type ProfileConfig,
  type SecretRef,
  type Tenant,
} from './schema.js';

export interface RootConfigFile {
  schemaVersion: 1;
  activeProfile?: string;
  profiles: Record<string, ProfileConfig>;
}

export interface ProfileSummary {
  name: string;
  active: boolean;
  tenant: Tenant;
  appIdSuffix: string;
  workspaceStatus: 'configured' | 'missing';
  backend: string;
  codexAuthMode: CodexAuthMode;
  feishuCliIdentity: string;
}

export interface CreateProfileWithSecretsInput {
  name: string;
  tenant: Tenant;
  appId: string;
  appSecret: string;
  codexAuthMode: CodexAuthMode;
  codexApiKey?: string;
  workspace?: string;
  codexPath?: string;
  codexBackend?: CreateProfileInput['codexBackend'];
  setActive?: boolean;
}

export class ProfileStore {
  readonly paths: BridgePaths;

  constructor(private readonly home = bridgePaths().home) {
    this.paths = bridgePaths(home);
  }

  profilePaths(name: string): ProfilePaths {
    return profilePaths(name, this.home);
  }

  keystore(name: string): LocalKeystore {
    return new LocalKeystore(this.profilePaths(name));
  }

  async init(): Promise<void> {
    await ensureDir(this.paths.home);
    await ensureDir(this.paths.profilesDir);
    await ensureDir(this.paths.registryDir);
  }

  async create(input: CreateProfileWithSecretsInput): Promise<ProfileConfig> {
    await this.init();
    const paths = this.profilePaths(input.name);
    await ensureDir(paths.root);
    await ensureDir(paths.mediaDir);
    await ensureDir(paths.logsDir);
    await ensureDir(paths.codexHome);
    await ensureDir(paths.feishuCliDir);

    const keystore = this.keystore(input.name);
    const appSecretRef: SecretRef = { source: 'keystore', id: `app-${input.appId}` };
    await keystore.set(appSecretRef.id, input.appSecret);

    let auth: CreateProfileInput['codexAuth'];
    if (input.codexAuthMode === 'api-key') {
      if (!input.codexApiKey) throw new Error('codexApiKey is required for api-key auth mode');
      const apiKeyRef: SecretRef = { source: 'keystore', id: `openai-api-key-${input.name}` };
      await keystore.set(apiKeyRef.id, input.codexApiKey);
      auth = { mode: 'api-key', apiKey: apiKeyRef };
    } else {
      auth = { mode: input.codexAuthMode };
    }

    const profile = createDefaultProfileConfig({
      name: input.name,
      tenant: input.tenant,
      appId: input.appId,
      appSecret: appSecretRef,
      codexAuth: auth,
      workspace: input.workspace,
      home: this.home,
      codexBackend: input.codexBackend,
      codexPath: input.codexPath,
    });

    await writeJsonAtomic(paths.config, profile);
    await writeJsonAtomic(paths.sessions, {});
    await writeJsonAtomic(paths.sessionCatalog, { schemaVersion: 1, entries: [] });
    await writeJsonAtomic(paths.workspaces, { schemaVersion: 1, currentByScope: {}, aliases: {} });
    if (input.setActive !== false) await this.use(input.name);
    await this.writeRootConfig();
    return profile;
  }

  async read(name?: string): Promise<ProfileConfig> {
    const profileName = name ?? (await this.activeProfile());
    if (!profileName) throw new Error('no active profile');
    const raw = await readJsonFile<unknown>(this.profilePaths(profileName).config, null);
    if (!raw) throw new Error(`profile not found: ${profileName}`);
    return normalizeProfileConfig(raw);
  }

  async write(profile: ProfileConfig): Promise<void> {
    await writeJsonAtomic(this.profilePaths(profile.name).config, normalizeProfileConfig(profile));
    await this.writeRootConfig();
  }

  async list(): Promise<ProfileSummary[]> {
    await this.init();
    const active = await this.activeProfile().catch(() => undefined);
    const entries = await readdir(this.paths.profilesDir, { withFileTypes: true }).catch(() => []);
    const summaries: ProfileSummary[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      try {
        const profile = await this.read(entry.name);
        summaries.push({
          name: profile.name,
          active: profile.name === active,
          tenant: profile.tenant,
          appIdSuffix: suffix(profile.app.id),
          workspaceStatus: profile.workspaces.default ? 'configured' : 'missing',
          backend: profile.codex.backend,
          codexAuthMode: profile.codex.auth.mode,
          feishuCliIdentity: profile.feishuCli.identityPreset,
        });
      } catch {
        // Ignore malformed archived folders during list.
      }
    }
    return summaries.sort((a, b) => a.name.localeCompare(b.name));
  }

  async use(name: string): Promise<void> {
    await this.assertExists(name);
    await writeTextAtomic(this.paths.activeProfileFile, `${name}\n`);
    await this.writeRootConfig(name);
  }

  async activeProfile(): Promise<string | undefined> {
    try {
      const raw = await readFile(this.paths.activeProfileFile, 'utf8');
      const value = raw.trim();
      return value.length > 0 ? value : undefined;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  }

  async remove(name: string, opts: { purge?: boolean; yes?: boolean } = {}): Promise<string> {
    const paths = this.profilePaths(name);
    await this.assertExists(name);
    if (opts.purge) {
      if (!opts.yes) throw new Error('profile purge requires --yes');
      await rm(paths.root, { recursive: true, force: true });
      await this.clearActiveIf(name);
      await this.writeRootConfig();
      return 'purged';
    }
    const archived = `${paths.root}.archived-${Date.now()}`;
    await rename(paths.root, archived);
    await this.clearActiveIf(name);
    await this.writeRootConfig();
    return archived;
  }

  async export(name: string, opts: { includeSecrets?: boolean } = {}): Promise<unknown> {
    const profile = await this.read(name);
    if (!opts.includeSecrets) return redactProfileConfig(profile);
    return {
      profile,
      secrets: await this.keystore(name).export(true),
    };
  }

  async importFilesFrom(name: string, sourceDir: string): Promise<void> {
    const target = this.profilePaths(name).root;
    await mkdir(target, { recursive: true });
    await cp(sourceDir, target, { recursive: true, force: true });
  }

  private async assertExists(name: string): Promise<void> {
    await access(this.profilePaths(name).config, constants.R_OK);
  }

  private async writeRootConfig(activeOverride?: string): Promise<void> {
    await this.init();
    const entries = await readdir(this.paths.profilesDir, { withFileTypes: true }).catch(() => []);
    const profiles: Record<string, ProfileConfig> = {};
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      try {
        profiles[entry.name] = await this.read(entry.name);
      } catch {
        // Ignore malformed archived folders.
      }
    }
    const activeProfile = activeOverride ?? (await this.activeProfile().catch(() => undefined));
    const root: RootConfigFile = {
      schemaVersion: 1,
      ...(activeProfile ? { activeProfile } : {}),
      profiles,
    };
    await writeJsonAtomic(this.paths.configFile, root);
  }

  private async clearActiveIf(name: string): Promise<void> {
    const active = await this.activeProfile();
    if (active !== name) return;
    const next = (await this.list()).find((summary) => summary.name !== name);
    if (next) {
      await this.use(next.name);
    } else {
      await writeTextAtomic(this.paths.activeProfileFile, '');
    }
  }
}

export async function profileExists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

function suffix(value: string): string {
  return value.length <= 6 ? value : value.slice(-6);
}

export function profileNameFromPath(path: string): string {
  return basename(path);
}

export function profileLogPath(paths: ProfilePaths, kind: string): string {
  return join(paths.logsDir, `${kind}.jsonl`);
}
