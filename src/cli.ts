import { Command } from 'commander';
import { createRequire } from 'node:module';
import { serviceAdapter } from './daemon/service-adapter.js';
import { ProfileStore } from './config/profile-store.js';
import type { CodexAuthMode, Tenant } from './config/schema.js';
import { runBridge, runnerForProfile } from './runtime/app.js';
import { RuntimeRegistry } from './runtime/registry.js';
import { resolveWorkspace } from './policy/workspace.js';

export async function main(argv = process.argv): Promise<void> {
  const program = new Command();
  program.name('feishu-codex').description('Feishu/Lark connector for Codex').version(packageVersion());

  program
    .command('run')
    .option('--profile <name>')
    .option('--workspace <path>')
    .option('--home <path>')
    .option('--preflight', 'run checks and exit')
    .option('--bootstrap-owner', 'make the first private sender an admin when no access list exists')
    .option('--tenant <tenant>', 'feishu or lark')
    .option('--app-id <id>', 'use an existing PersonalAgent app and skip QR creation')
    .option('--app-secret <secret>', 'App Secret for --app-id')
    .option('--codex-auth <mode>', 'api-key, codex-home, or inherit-user')
    .option('--codex-api-key <key>', 'OpenAI API key for api-key auth')
    .option('--codex-path <path>', 'Codex binary path override')
    .option('--poll-chat <chatId...>', 'poll specific chat IDs as a fallback when long-connection events are not configured')
    .action(async (opts) => {
      if (opts.tenant) opts.tenant = normalizeTenant(opts.tenant);
      if (opts.codexAuth) opts.codexAuth = normalizeAuth(opts.codexAuth);
      await runBridge(opts);
      if (!opts.preflight) process.exit(0);
    });

  program
    .command('start')
    .option('--profile <name>')
    .option('--home <path>')
    .action(async (opts) => {
      const store = new ProfileStore(opts.home);
      const profile = await store.read(opts.profile);
      await serviceAdapter(store.paths.home).start(profile.name, process.argv[1] ?? 'feishu-codex');
      console.log(`service started for ${profile.name}`);
    });

  program
    .command('stop')
    .option('--profile <name>')
    .option('--home <path>')
    .action(async (opts) => {
      const store = new ProfileStore(opts.home);
      const profile = await store.read(opts.profile);
      await serviceAdapter(store.paths.home).stop(profile.name);
      console.log(`service stopped for ${profile.name}`);
    });

  program
    .command('restart')
    .option('--profile <name>')
    .option('--home <path>')
    .action(async (opts) => {
      const store = new ProfileStore(opts.home);
      const profile = await store.read(opts.profile);
      await serviceAdapter(store.paths.home).restart(profile.name, process.argv[1] ?? 'feishu-codex');
      console.log(`service restarted for ${profile.name}`);
    });

  program
    .command('status')
    .option('--profile <name>')
    .option('--home <path>')
    .action(async (opts) => {
      const store = new ProfileStore(opts.home);
      const profile = await store.read(opts.profile);
      console.log(JSON.stringify(await serviceAdapter(store.paths.home).status(profile.name), null, 2));
    });

  program
    .command('unregister')
    .option('--profile <name>')
    .option('--home <path>')
    .action(async (opts) => {
      const store = new ProfileStore(opts.home);
      const profile = await store.read(opts.profile);
      await serviceAdapter(store.paths.home).unregister(profile.name);
      console.log(`service unregistered for ${profile.name}`);
    });

  program
    .command('ps')
    .option('--home <path>')
    .action(async (opts) => {
      const rows = await new RuntimeRegistry(new ProfileStore(opts.home).paths.home).list();
      if (rows.length === 0) {
        console.log('no running connector processes');
        return;
      }
      for (const row of rows) {
        console.log(`${row.id}\tpid:${row.pid}\tprofile:${row.profile}\tapp:*${row.appId.slice(-6)}\tlog:${row.logPath ?? '-'}`);
      }
    });

  program
    .command('kill <target>')
    .option('--home <path>')
    .action(async (target, opts) => {
      const registry = new RuntimeRegistry(new ProfileStore(opts.home).paths.home);
      const killed = await registry.kill(target);
      if (!killed) throw new Error(`process not found: ${target}`);
      console.log(`sent SIGTERM to ${killed.id} pid:${killed.pid}`);
    });

  program
    .command('doctor')
    .option('--profile <name>')
    .option('--home <path>')
    .option('--json')
    .action(async (opts) => {
      const store = new ProfileStore(opts.home);
      const profile = await store.read(opts.profile);
      const runner = runnerForProfile(profile);
      const availability = await runner.checkAvailability();
      const workspace = await resolveWorkspace(profile.workspaces.default);
      const processes = await new RuntimeRegistry(store.paths.home).list();
      const report = {
        profile: profile.name,
        tenant: profile.tenant,
        appIdSuffix: profile.app.id.slice(-6),
        backend: availability,
        workspace,
        service: await serviceAdapter(store.paths.home).status(profile.name),
        processes,
        codexAuth: profile.codex.auth.mode,
        larkCli: profile.feishuCli.identityPreset,
      };
      if (opts.json) console.log(JSON.stringify(report, null, 2));
      else {
        console.log(`Profile: ${report.profile}`);
        console.log(`Tenant: ${report.tenant}`);
        console.log(`Backend: ${availability.label} (${availability.ok ? 'ok' : 'failed'})`);
        console.log(`Workspace: ${workspace.ok ? workspace.cwdRealpath : workspace.userVisible}`);
        console.log(`Service: ${report.service.installed ? 'installed' : 'not installed'} / ${report.service.running ? 'running' : 'stopped'}`);
        console.log(`Processes: ${processes.length}`);
      }
    });

  const profile = program.command('profile').description('Manage local profiles');
  profile
    .command('create <name>')
    .option('--tenant <tenant>', 'feishu or lark', 'feishu')
    .requiredOption('--app-id <id>')
    .requiredOption('--app-secret <secret>')
    .option('--codex-auth <mode>', 'api-key, codex-home, or inherit-user', 'api-key')
    .option('--codex-api-key <key>')
    .option('--codex-backend <backend>', 'sdk or exec-json', 'sdk')
    .option('--codex-path <path>')
    .option('--workspace <path>')
    .option('--home <path>')
    .action(async (name, opts) => {
      const tenant = normalizeTenant(opts.tenant);
      const auth = normalizeAuth(opts.codexAuth);
      const store = new ProfileStore(opts.home);
      const created = await store.create({
        name,
        tenant,
        appId: opts.appId,
        appSecret: opts.appSecret,
        codexAuthMode: auth,
        codexApiKey: opts.codexApiKey,
        workspace: opts.workspace,
        codexBackend: opts.codexBackend,
        codexPath: opts.codexPath,
      });
      console.log(`created profile ${created.name}`);
    });

  profile
    .command('list')
    .option('--home <path>')
    .action(async (opts) => {
      const store = new ProfileStore(opts.home);
      const rows = await store.list();
      for (const row of rows) {
        console.log(`${row.active ? '*' : ' '} ${row.name}\t${row.tenant}\tapp:*${row.appIdSuffix}\tworkspace:${row.workspaceStatus}\t${row.backend}\t${row.codexAuthMode}\tlark-cli:${row.feishuCliIdentity}`);
      }
    });

  profile
    .command('use <name>')
    .option('--home <path>')
    .action(async (name, opts) => {
      await new ProfileStore(opts.home).use(name);
      console.log(`active profile: ${name}`);
    });

  profile
    .command('remove <name>')
    .option('--purge')
    .option('--yes')
    .option('--home <path>')
    .action(async (name, opts) => {
      const result = await new ProfileStore(opts.home).remove(name, { purge: opts.purge, yes: opts.yes });
      console.log(result);
    });

  profile
    .command('export <name>')
    .option('--include-secrets')
    .option('--yes')
    .option('--home <path>')
    .action(async (name, opts) => {
      if (opts.includeSecrets && !opts.yes) throw new Error('--include-secrets requires --yes');
      console.log(JSON.stringify(await new ProfileStore(opts.home).export(name, { includeSecrets: opts.includeSecrets }), null, 2));
    });

  await program.parseAsync(argv);
}

function packageVersion(): string {
  try {
    const require = createRequire(import.meta.url);
    return (require('../package.json') as { version?: string }).version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function normalizeTenant(value: string): Tenant {
  if (value === 'feishu' || value === 'lark') return value;
  throw new Error('tenant must be feishu or lark');
}

function normalizeAuth(value: string): CodexAuthMode {
  if (value === 'api-key' || value === 'codex-home' || value === 'inherit-user') return value;
  throw new Error('codex auth must be api-key, codex-home, or inherit-user');
}
