import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { basename, join } from 'node:path';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { profilePaths } from '../config/paths.js';

export interface ServiceStatus {
  installed: boolean;
  running?: boolean;
  detail?: string;
  servicePath?: string;
}

export interface ServiceAdapter {
  install(profile: string, cliPath: string): Promise<void>;
  start(profile: string, cliPath: string): Promise<void>;
  stop(profile: string): Promise<void>;
  restart(profile: string, cliPath: string): Promise<void>;
  unregister(profile: string): Promise<void>;
  status(profile: string): Promise<ServiceStatus>;
}

export function serviceAdapter(home?: string): ServiceAdapter {
  const os = platform();
  if (os === 'darwin') return new LaunchdServiceAdapter(home);
  if (os === 'linux') return new SystemdServiceAdapter(home);
  if (os === 'win32') return new WindowsTaskServiceAdapter(home);
  return new UnsupportedServiceAdapter(os);
}

class LaunchdServiceAdapter implements ServiceAdapter {
  constructor(private readonly home?: string) {}

  async install(profile: string, cliPath: string): Promise<void> {
    const path = launchdPath(profile);
    await mkdir(join(path, '..'), { recursive: true });
    const logs = profilePaths(profile, this.home).logsDir;
    await mkdir(logs, { recursive: true });
    await writeFile(path, plist(profile, cliPath, logs), { mode: 0o644 });
  }

  async start(profile: string, cliPath: string): Promise<void> {
    await stopLaunchdLabels([legacyLabel(profile)]);
    await rm(launchdPathForLabel(legacyLabel(profile)), { force: true });
    await this.install(profile, cliPath);
    const result = run('launchctl', ['bootstrap', launchdDomain(), launchdPath(profile)]);
    if (!result.ok && !/already bootstrapped|service already loaded/i.test(result.stderr)) throw new Error(result.stderr || 'launchctl bootstrap failed');
    const kick = run('launchctl', ['kickstart', '-k', `${launchdDomain()}/${label(profile)}`]);
    if (!kick.ok) throw new Error(kick.stderr || 'launchctl kickstart failed');
  }

  async stop(profile: string): Promise<void> {
    await stopLaunchdLabels(serviceLabels(profile));
  }

  async restart(profile: string, cliPath: string): Promise<void> {
    await stopLaunchdLabels([legacyLabel(profile)]);
    await rm(launchdPathForLabel(legacyLabel(profile)), { force: true });
    await this.install(profile, cliPath);
    const result = run('launchctl', ['kickstart', '-k', `${launchdDomain()}/${label(profile)}`]);
    if (!result.ok) {
      await this.start(profile, cliPath);
    }
  }

  async unregister(profile: string): Promise<void> {
    await this.stop(profile).catch(() => undefined);
    await Promise.all(serviceLabels(profile).map((serviceLabel) => rm(launchdPathForLabel(serviceLabel), { force: true })));
  }

  async status(profile: string): Promise<ServiceStatus> {
    const states = serviceLabels(profile).map((serviceLabel) => {
      const path = launchdPathForLabel(serviceLabel);
      const result = run('launchctl', ['print', `${launchdDomain()}/${serviceLabel}`]);
      return { serviceLabel, path, result };
    });
    const running = states.some((state) => state.result.ok);
    const installed = states.some((state) => existsSync(state.path));
    const visibleStates = states.filter((state) => state.result.ok || existsSync(state.path));
    const detail = (visibleStates.length > 0 ? visibleStates : states)
      .map((state) => `${state.serviceLabel}: ${state.result.stdout || state.result.stderr}`)
      .join('\n');
    return { installed, running, detail, servicePath: launchdPath(profile) };
  }
}

class SystemdServiceAdapter implements ServiceAdapter {
  constructor(private readonly home?: string) {}

  async install(profile: string, cliPath: string): Promise<void> {
    const path = systemdPath(profile);
    await mkdir(join(path, '..'), { recursive: true });
    const logs = profilePaths(profile, this.home).logsDir;
    await mkdir(logs, { recursive: true });
    await writeFile(path, systemdUnit(profile, cliPath, logs), { mode: 0o644 });
    run('systemctl', ['--user', 'daemon-reload']);
  }

  async start(profile: string, cliPath: string): Promise<void> {
    stopSystemdUnits([legacySystemdUnitName(profile)]);
    await rm(systemdPathForUnit(legacySystemdUnitName(profile)), { force: true });
    run('systemctl', ['--user', 'daemon-reload']);
    await this.install(profile, cliPath);
    const result = run('systemctl', ['--user', 'enable', '--now', systemdUnitName(profile)]);
    if (!result.ok) throw new Error(result.stderr || 'systemctl enable --now failed');
  }

  async stop(profile: string): Promise<void> {
    stopSystemdUnits(serviceUnitNames(profile));
  }

  async restart(profile: string, cliPath: string): Promise<void> {
    stopSystemdUnits([legacySystemdUnitName(profile)]);
    await rm(systemdPathForUnit(legacySystemdUnitName(profile)), { force: true });
    run('systemctl', ['--user', 'daemon-reload']);
    await this.install(profile, cliPath);
    const result = run('systemctl', ['--user', 'restart', systemdUnitName(profile)]);
    if (!result.ok) throw new Error(result.stderr || 'systemctl restart failed');
  }

  async unregister(profile: string): Promise<void> {
    for (const unit of serviceUnitNames(profile)) run('systemctl', ['--user', 'disable', '--now', unit]);
    await Promise.all(serviceUnitNames(profile).map((unit) => rm(systemdPathForUnit(unit), { force: true })));
    run('systemctl', ['--user', 'daemon-reload']);
  }

  async status(profile: string): Promise<ServiceStatus> {
    const states = serviceUnitNames(profile).map((unit) => {
      const active = run('systemctl', ['--user', 'is-active', unit]);
      const detail = run('systemctl', ['--user', 'status', unit, '--no-pager']);
      const path = systemdPathForUnit(unit);
      return { unit, active, detail, path };
    });
    const visibleStates = states.filter((state) => existsSync(state.path) || state.active.stdout.trim() === 'active');
    return {
      installed: states.some((state) => existsSync(state.path)),
      running: states.some((state) => state.active.stdout.trim() === 'active'),
      detail: (visibleStates.length > 0 ? visibleStates : states).map((state) => `${state.unit}: ${state.detail.stdout || state.detail.stderr}`).join('\n'),
      servicePath: systemdPath(profile),
    };
  }
}

class WindowsTaskServiceAdapter implements ServiceAdapter {
  constructor(private readonly home?: string) {}

  async install(profile: string, cliPath: string): Promise<void> {
    const task = windowsTaskName(profile);
    const logs = profilePaths(profile, this.home).logsDir;
    await mkdir(logs, { recursive: true });
    const command = `"${process.execPath}" "${cliPath}" run --profile "${profile}"`;
    run('schtasks', ['/Create', '/TN', task, '/SC', 'ONLOGON', '/TR', command, '/F']);
  }

  async start(profile: string, cliPath: string): Promise<void> {
    run('schtasks', ['/End', '/TN', legacyWindowsTaskName(profile)]);
    run('schtasks', ['/Delete', '/TN', legacyWindowsTaskName(profile), '/F']);
    await this.install(profile, cliPath);
    const result = run('schtasks', ['/Run', '/TN', windowsTaskName(profile)]);
    if (!result.ok) throw new Error(result.stderr || 'schtasks run failed');
  }

  async stop(profile: string): Promise<void> {
    for (const task of serviceTaskNames(profile)) run('schtasks', ['/End', '/TN', task]);
  }

  async restart(profile: string, cliPath: string): Promise<void> {
    await this.stop(profile);
    await this.start(profile, cliPath);
  }

  async unregister(profile: string): Promise<void> {
    for (const task of serviceTaskNames(profile)) {
      run('schtasks', ['/End', '/TN', task]);
      run('schtasks', ['/Delete', '/TN', task, '/F']);
    }
  }

  async status(profile: string): Promise<ServiceStatus> {
    const states = serviceTaskNames(profile).map((task) => {
      const result = run('schtasks', ['/Query', '/TN', task, '/V', '/FO', 'LIST']);
      return { task, result };
    });
    const visibleStates = states.filter((state) => state.result.ok);
    return {
      installed: states.some((state) => state.result.ok),
      running: states.some((state) => /Status:\s+Running/i.test(state.result.stdout)),
      detail: (visibleStates.length > 0 ? visibleStates : states).map((state) => `${state.task}: ${state.result.stdout || state.result.stderr}`).join('\n'),
      servicePath: windowsTaskName(profile),
    };
  }
}

class UnsupportedServiceAdapter implements ServiceAdapter {
  constructor(private readonly os: NodeJS.Platform) {}

  async install(): Promise<void> {
    throw new Error(`service management is not supported on ${this.os}`);
  }
  async start(): Promise<void> {
    throw new Error(`service management is not supported on ${this.os}`);
  }
  async stop(): Promise<void> {
    throw new Error(`service management is not supported on ${this.os}`);
  }
  async restart(): Promise<void> {
    throw new Error(`service management is not supported on ${this.os}`);
  }
  async unregister(): Promise<void> {
    throw new Error(`service management is not supported on ${this.os}`);
  }
  async status(): Promise<ServiceStatus> {
    return { installed: false, running: false, detail: `unsupported platform ${this.os}` };
  }
}

function run(command: string, args: string[]): { ok: boolean; stdout: string; stderr: string } {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  return {
    ok: result.status === 0,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? result.error?.message ?? '',
  };
}

function label(profile: string): string {
  return `com.feishu-codex-connector.${safeName(profile)}`;
}

function legacyLabel(profile: string): string {
  return `com.feishu-codex-bridge.${safeName(profile)}`;
}

function serviceLabels(profile: string): string[] {
  return [label(profile), legacyLabel(profile)];
}

function safeName(value: string): string {
  return value.replace(/[^a-zA-Z0-9_.-]/g, '-');
}

function launchdDomain(): string {
  const uid = typeof process.getuid === 'function' ? process.getuid() : undefined;
  return uid === undefined ? 'gui/501' : `gui/${uid}`;
}

function launchdPath(profile: string): string {
  return launchdPathForLabel(label(profile));
}

function launchdPathForLabel(serviceLabel: string): string {
  return join(homedir(), 'Library', 'LaunchAgents', `${serviceLabel}.plist`);
}

async function stopLaunchdLabels(labels: string[]): Promise<void> {
  for (const serviceLabel of labels) {
    const path = launchdPathForLabel(serviceLabel);
    const targetResult = run('launchctl', ['bootout', `${launchdDomain()}/${serviceLabel}`]);
    if (targetResult.ok || launchdStopIsMissing(targetResult)) continue;
    const pathResult = existsSync(path)
      ? run('launchctl', ['bootout', launchdDomain(), path])
      : { ok: false, stdout: '', stderr: 'No such file' };
    if (pathResult.ok || launchdStopIsMissing(pathResult)) continue;
    throw new Error(pathResult.stderr || targetResult.stderr || 'launchctl bootout failed');
  }
}

function launchdStopIsMissing(result: { stderr: string }): boolean {
  return /No such process|Could not find service|No such file|does not exist|not found/i.test(result.stderr);
}

function plist(profile: string, cliPath: string, logs: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${xml(label(profile))}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xml(process.execPath)}</string>
    <string>${xml(cliPath)}</string>
    <string>run</string>
    <string>--profile</string>
    <string>${xml(profile)}</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${xml(join(logs, 'daemon.out.log'))}</string>
  <key>StandardErrorPath</key><string>${xml(join(logs, 'daemon.err.log'))}</string>
</dict>
</plist>
`;
}

function systemdUnitName(profile: string): string {
  return `${label(profile)}.service`;
}

function legacySystemdUnitName(profile: string): string {
  return `${legacyLabel(profile)}.service`;
}

function serviceUnitNames(profile: string): string[] {
  return [systemdUnitName(profile), legacySystemdUnitName(profile)];
}

function systemdPath(profile: string): string {
  return systemdPathForUnit(systemdUnitName(profile));
}

function systemdPathForUnit(unit: string): string {
  return join(homedir(), '.config', 'systemd', 'user', unit);
}

function stopSystemdUnits(units: string[]): void {
  for (const unit of units) {
    const result = run('systemctl', ['--user', 'stop', unit]);
    if (!result.ok && !/not loaded|not-found|could not be found/i.test(result.stderr)) throw new Error(result.stderr || 'systemctl stop failed');
  }
}

function systemdUnit(profile: string, cliPath: string, logs: string): string {
  return `[Unit]
Description=Feishu Codex Connector (${profile})

[Service]
ExecStart=${process.execPath} ${cliPath} run --profile ${profile}
Restart=always
RestartSec=5
StandardOutput=append:${join(logs, 'daemon.out.log')}
StandardError=append:${join(logs, 'daemon.err.log')}

[Install]
WantedBy=default.target
`;
}

function windowsTaskName(profile: string): string {
  return `FeishuCodexConnector-${safeName(profile)}-${basename(homedir())}`;
}

function legacyWindowsTaskName(profile: string): string {
  return `FeishuCodexBridge-${safeName(profile)}-${basename(homedir())}`;
}

function serviceTaskNames(profile: string): string[] {
  return [windowsTaskName(profile), legacyWindowsTaskName(profile)];
}

function xml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}
