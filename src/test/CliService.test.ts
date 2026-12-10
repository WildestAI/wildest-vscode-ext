// Copyright (C) 2025  Wildest AI
// SPDX-License-Identifier: GPL-3.0-or-later

import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { CliCancelledError, CliService } from '../services/CliService';

const fileError = (code: string): NodeJS.ErrnoException => Object.assign(new Error(code), { code });
const regularFileStats = { isFile: () => true } as fs.Stats;
const checksumFixtureBinary = Buffer.from('checksum-fixture-cli');
const checksumFixtureDigest = require('crypto').createHash('sha256').update(checksumFixtureBinary).digest('hex');
const checksumFixtureReadFile = (candidate: fs.PathLike): Buffer => path.basename(candidate.toString()) === 'SHA256SUMS'
	? Buffer.from(['wild-linux-x64', 'wild-linux-arm64', 'wild-macos-x64', 'wild-macos-arm64', 'wild-win.exe']
		.map(name => `${checksumFixtureDigest}  ${name}`).join('\n'))
	: checksumFixtureBinary;

const validPeHeader = (length: number): Buffer => {
	const header = Buffer.alloc(0x86);
	header[0] = 0x4d;
	header[1] = 0x5a;
	header.writeUInt32LE(0x80, 0x3c);
	header.write('PE\0\0', 0x80, 'binary');
	header.writeUInt16LE(0x8664, 0x84);
	return header.subarray(0, length);
};

const windowsPeHeader = (machine: number, length: number): Buffer => {
	const header = Buffer.alloc(0x86);
	header[0] = 0x4d;
	header[1] = 0x5a;
	header.writeUInt32LE(0x80, 0x3c);
	header.write('PE\0\0', 0x80, 'binary');
	header.writeUInt16LE(machine, 0x84);
	return header.subarray(0, length);
};

const linuxElfHeader = (machine: number, length: number): Buffer => {
	const header = Buffer.alloc(20);
	header.set([0x7f, 0x45, 0x4c, 0x46, 2, 1]);
	header.writeUInt16LE(machine, 18);
	return header.subarray(0, length);
};

const macosMachOHeader = (cpuType: number, length: number): Buffer => {
	const header = Buffer.alloc(32);
	header.set([0xcf, 0xfa, 0xed, 0xfe]);
	header.writeUInt32LE(cpuType, 4);
	return header.subarray(0, length);
};

const compatibleProbeArtifact = JSON.stringify({
	schema_version: '2.0',
	generated_at: '2026-08-30T09:30:00Z',
	wild_version: '1.1.0',
	diff_ref: { kind: 'unstaged' },
	files: [],
	symbols: [],
	relationships: [],
	metadata: { privacy_tier: 'local' },
});

suite('CliService runtime diagnostics', () => {
	const context = {
		extensionPath: path.join(path.parse(process.cwd()).root, 'extension'),
	} as vscode.ExtensionContext;

	test('uses the same ready packaged binary for diagnostics and execution', () => {
		const executable = path.join(context.extensionPath, 'bin', 'wild-linux-arm64');
		const runtime = {
			platform: 'linux' as NodeJS.Platform, architecture: 'arm64', env: {},
			existsSync: (candidate: fs.PathLike) => candidate.toString() === executable,
			accessSync: () => undefined,
			statSync: () => regularFileStats,
			readFile: checksumFixtureReadFile,
		};
		const diagnostics = CliService.inspectRuntime(context, runtime);
		const command = CliService.setupCommand(['--version'], context, runtime);
		assert.strictEqual(diagnostics.status, 'ready');
		assert.strictEqual(diagnostics.executable, executable);
		assert.strictEqual(diagnostics.detail, 'The packaged CLI is selected because development mode is disabled.');
		assert.strictEqual(command.executable, executable);
	});

	test('reports a missing binary with release guidance', () => {
		const diagnostics = CliService.inspectRuntime(context, {
			platform: 'darwin', architecture: 'x64', env: {}, existsSync: () => false,
			accessSync: () => { throw fileError('ENOENT'); },
			statSync: () => regularFileStats,
		});
		assert.strictEqual(diagnostics.status, 'missing');
		assert.match(diagnostics.detail, /Install a release that includes/);
		assert.match(diagnostics.detail, /wild-macos-x64/);
	});

	test('rejects a present but non-executable packaged binary consistently', () => {
		const runtime = {
			platform: 'linux' as NodeJS.Platform, architecture: 'x64', env: {}, existsSync: () => true,
			accessSync: () => { throw fileError('EACCES'); },
			statSync: () => regularFileStats,
		};
		const diagnostics = CliService.inspectRuntime(context, runtime);
		assert.strictEqual(diagnostics.status, 'permission-denied');
		assert.match(diagnostics.detail, /exists but cannot be executed/);
		assert.match(diagnostics.detail, /Reinstall/);
		assert.throws(
			() => CliService.setupCommand([], context, runtime),
			/Packaged CLI is not executable.*Reinstall/
		);
	});

	test('restores execute permission only after verifying a packaged checksum', () => {
		const executable = path.join(context.extensionPath, 'bin', 'wild-linux-x64');
		let executableMode = false;
		let chmodCalls = 0;
		const runtime = {
			platform: 'linux' as NodeJS.Platform, architecture: 'x64', env: {},
			existsSync: () => true,
			accessSync: () => { if (!executableMode) { throw fileError('EACCES'); } },
			statSync: () => ({ isFile: () => true, mode: 0o644 } as fs.Stats),
			readFile: checksumFixtureReadFile,
			chmodSync: (candidate: fs.PathLike, mode: number) => {
				assert.strictEqual(candidate.toString(), executable);
				assert.strictEqual(mode, 0o755);
				chmodCalls += 1;
				executableMode = true;
			},
		};
		const diagnostics = CliService.inspectRuntime(context, runtime);
		assert.strictEqual(diagnostics.status, 'permission-denied');
		assert.strictEqual(CliService.restorePackagedExecutablePermission(diagnostics, runtime), true);
		assert.strictEqual(chmodCalls, 1);
	});

	test('refuses permission repair when the packaged checksum cannot be verified', () => {
		const executable = path.join(context.extensionPath, 'bin', 'wild-linux-x64');
		let chmodCalls = 0;
		const runtime = {
			platform: 'linux' as NodeJS.Platform, architecture: 'x64', env: {},
			existsSync: () => true,
			accessSync: () => { throw fileError('EACCES'); },
			statSync: () => ({ isFile: () => true, mode: 0o644 } as fs.Stats),
			readFile: () => Buffer.from('altered binary'),
			chmodSync: () => { chmodCalls += 1; },
		};
		const diagnostics = CliService.inspectRuntime(context, runtime);
		assert.strictEqual(diagnostics.executable, executable);
		assert.strictEqual(CliService.restorePackagedExecutablePermission(diagnostics, runtime), false);
		assert.strictEqual(chmodCalls, 0);
	});

	test('keeps missing and invalid packaged command failures actionable', () => {
		const missingRuntime = {
			platform: 'linux' as NodeJS.Platform, architecture: 'x64', env: {}, existsSync: () => false,
			accessSync: () => { throw fileError('ENOENT'); },
			statSync: () => regularFileStats,
		};
		assert.throws(
			() => CliService.setupCommand([], context, missingRuntime),
			/Packaged CLI is missing.*Reinstall/
		);

		const invalidRuntime = {
			...missingRuntime,
			existsSync: () => true,
			accessSync: () => { throw fileError('EIO'); },
		};
		assert.throws(
			() => CliService.setupCommand([], context, invalidRuntime),
			/Packaged CLI is invalid.*Reinstall/
		);
	});

	test('does not report an unexpected I/O failure as permission-denied', () => {
		const diagnostics = CliService.inspectRuntime(context, {
			platform: 'linux', architecture: 'x64', env: {}, existsSync: () => true,
			accessSync: () => { throw fileError('EIO'); },
			statSync: () => regularFileStats,
		});

		assert.strictEqual(diagnostics.status, 'invalid');
		assert.match(diagnostics.detail, /could not be validated/);
	});

	test('distinguishes a non-executable development CLI from a missing environment', () => {
		const venvPath = path.join(path.parse(process.cwd()).root, 'venv');
		const executable = path.join(venvPath, 'bin', 'wild');
		const diagnostics = CliService.inspectRuntime(context, {
			platform: 'linux', architecture: 'x64',
			env: { WILDEST_DEV_MODE: '1', WILDEST_VENV_PATH: venvPath },
			existsSync: candidate => [venvPath, executable].includes(candidate.toString()),
			accessSync: () => { throw fileError('EACCES'); },
			statSync: () => regularFileStats,
		});

		assert.strictEqual(diagnostics.status, 'permission-denied');
		assert.match(diagnostics.detail, /Restore execute permission/);
		assert.throws(
			() => CliService.setupCommand([], context, {
				platform: 'linux', architecture: 'x64',
				env: { WILDEST_DEV_MODE: '1', WILDEST_VENV_PATH: venvPath },
				existsSync: candidate => [venvPath, executable].includes(candidate.toString()),
				accessSync: () => { throw fileError('EACCES'); },
				statSync: () => regularFileStats,
			}),
			/Wild executable cannot be executed.*Restore execute permission/
		);
	});

	test('reports a missing development virtual environment', () => {
		const venvPath = path.join(path.parse(process.cwd()).root, 'missing-venv');
		const diagnostics = CliService.inspectRuntime(context, {
			platform: 'linux', architecture: 'x64',
			env: { WILDEST_DEV_MODE: '1', WILDEST_VENV_PATH: venvPath },
			existsSync: () => false,
			accessSync: () => { throw fileError('ENOENT'); },
			statSync: () => { throw fileError('ENOENT'); },
		});

		assert.strictEqual(diagnostics.status, 'missing');
		assert.match(diagnostics.detail, /Development mode is enabled, so the configured development CLI is selected/);
		assert.match(diagnostics.detail, /virtual environment is missing/);
		assert.match(diagnostics.detail, new RegExp(venvPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
	});

	test('reports an inaccessible development virtual environment', () => {
		const venvPath = path.join(path.parse(process.cwd()).root, 'inaccessible-venv');
		const runtime = {
			platform: 'linux' as NodeJS.Platform, architecture: 'x64',
			env: { WILDEST_DEV_MODE: '1', WILDEST_VENV_PATH: venvPath },
			existsSync: () => false,
			accessSync: () => undefined,
			statSync: () => { throw fileError('EACCES'); },
		};

		const diagnostics = CliService.inspectRuntime(context, runtime);
		assert.strictEqual(diagnostics.status, 'permission-denied');
		assert.match(diagnostics.detail, /virtual environment cannot be accessed/);
		assert.match(diagnostics.detail, new RegExp(venvPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
		assert.throws(() => CliService.setupCommand([], context, runtime), /cannot be accessed/);
	});

	test('reports a missing development executable', () => {
		const venvPath = path.join(path.parse(process.cwd()).root, 'venv');
		const executable = path.join(venvPath, 'bin', 'wild');
		const diagnostics = CliService.inspectRuntime(context, {
			platform: 'linux', architecture: 'x64',
			env: { WILDEST_DEV_MODE: '1', WILDEST_VENV_PATH: venvPath },
			existsSync: candidate => candidate.toString() === venvPath,
			accessSync: () => { throw fileError('ENOENT'); },
			statSync: () => regularFileStats,
		});

		assert.strictEqual(diagnostics.status, 'missing');
		assert.match(diagnostics.detail, /wild executable is missing/);
		assert.match(diagnostics.detail, new RegExp(executable.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
		assert.throws(() => CliService.setupCommand([], context, {
			platform: 'linux', architecture: 'x64',
			env: { WILDEST_DEV_MODE: '1', WILDEST_VENV_PATH: venvPath },
			existsSync: candidate => candidate.toString() === venvPath,
			accessSync: () => { throw fileError('ENOENT'); },
			statSync: () => regularFileStats,
		}), /Wild executable is missing.*Recreate/);
	});

	test('rejects an existing non-launchable Windows artifact consistently', () => {
		const executable = path.join(context.extensionPath, 'bin', 'wild-win.exe');
		const runtime = {
			platform: 'win32' as NodeJS.Platform, architecture: 'x64', env: {},
			existsSync: (candidate: fs.PathLike) => candidate.toString() === executable,
			accessSync: () => undefined,
			statSync: () => regularFileStats,
			readFileHeader: () => Buffer.from('#!'),
		};

		const diagnostics = CliService.inspectRuntime(context, runtime);
		assert.strictEqual(diagnostics.status, 'invalid');
		assert.match(diagnostics.detail, /not a launchable file/);
		assert.throws(() => CliService.setupCommand([], context, runtime), /Packaged CLI is invalid.*Reinstall/);
	});

	test('rejects an MZ-only Windows artifact', () => {
		const diagnostics = CliService.inspectRuntime(context, {
			platform: 'win32', architecture: 'x64', env: {}, existsSync: () => true,
			accessSync: () => undefined,
			statSync: () => regularFileStats,
			readFileHeader: () => Buffer.from('MZ'),
		});

		assert.strictEqual(diagnostics.status, 'invalid');
		assert.match(diagnostics.detail, /not a launchable file/);
	});

	test('reports a packaged Windows binary for the wrong architecture before launch', () => {
		const runtime = {
			platform: 'win32' as NodeJS.Platform, architecture: 'x64', env: {}, existsSync: () => true,
			accessSync: () => undefined,
			statSync: () => regularFileStats,
			readFileHeader: (_candidate: fs.PathLike, length: number) => windowsPeHeader(0xaa64, length),
		};

		const diagnostics = CliService.inspectRuntime(context, runtime);
		assert.strictEqual(diagnostics.status, 'architecture-mismatch');
		assert.match(diagnostics.detail, /does not match this win32\/x64 machine/);
		assert.throws(
			() => CliService.setupCommand([], context, runtime),
			/architecture does not match this machine.*Reinstall/
		);
	});

	test('accepts a matching packaged Windows PE binary', () => {
		const diagnostics = CliService.inspectRuntime(context, {
			platform: 'win32', architecture: 'x64', env: {}, existsSync: () => true,
			accessSync: () => undefined,
			statSync: () => regularFileStats,
			readFile: checksumFixtureReadFile,
			readFileHeader: (_candidate: fs.PathLike, length: number) => windowsPeHeader(0x8664, length),
		});

		assert.strictEqual(diagnostics.status, 'ready');
	});

	test('rejects an executable directory on POSIX', () => {
		const runtime = {
			platform: 'linux' as NodeJS.Platform, architecture: 'x64', env: {}, existsSync: () => true,
			accessSync: () => undefined,
			statSync: () => ({ isFile: () => false } as fs.Stats),
		};

		assert.strictEqual(CliService.inspectRuntime(context, runtime).status, 'invalid');
		assert.throws(() => CliService.setupCommand([], context, runtime), /Packaged CLI is invalid.*Reinstall/);
	});

	test('reports a packaged Linux binary for the wrong architecture before launch', () => {
		const runtime = {
			platform: 'linux' as NodeJS.Platform, architecture: 'x64', env: {}, existsSync: () => true,
			accessSync: () => undefined,
			statSync: () => regularFileStats,
			readFileHeader: (_candidate: fs.PathLike, length: number) => linuxElfHeader(183, length),
		};

		const diagnostics = CliService.inspectRuntime(context, runtime);
		assert.strictEqual(diagnostics.status, 'architecture-mismatch');
		assert.match(diagnostics.detail, /does not match this linux\/x64 machine/);
		assert.throws(
			() => CliService.setupCommand([], context, runtime),
			/architecture does not match this machine.*Reinstall/
		);
	});

	test('accepts a matching packaged Linux ELF binary', () => {
		const diagnostics = CliService.inspectRuntime(context, {
			platform: 'linux', architecture: 'arm64', env: {}, existsSync: () => true,
			accessSync: () => undefined,
			statSync: () => regularFileStats,
			readFile: checksumFixtureReadFile,
			readFileHeader: (_candidate: fs.PathLike, length: number) => linuxElfHeader(183, length),
		});

		assert.strictEqual(diagnostics.status, 'ready');
	});

	test('accepts a packaged CLI that matches the bundled release checksum', () => {
		const executable = path.join(context.extensionPath, 'bin', 'wild-linux-x64');
		const binary = Buffer.from('verified-cli');
		const checksum = require('crypto').createHash('sha256').update(binary).digest('hex');
		const runtime = {
			platform: 'linux' as NodeJS.Platform, architecture: 'x64', env: {}, existsSync: () => true,
			accessSync: () => undefined,
			statSync: () => regularFileStats,
			readFileHeader: (_candidate: fs.PathLike, length: number) => linuxElfHeader(62, length),
			readFile: (candidate: fs.PathLike) => candidate.toString() === executable
				? binary
				: Buffer.from(`${checksum}  wild-linux-x64\n`),
		};

		assert.strictEqual(CliService.inspectRuntime(context, runtime).status, 'ready');
		assert.doesNotThrow(() => CliService.setupCommand([], context, runtime));
	});

	test('refuses a packaged CLI when checksum reads are unavailable', () => {
		const runtime = {
			platform: 'linux' as NodeJS.Platform, architecture: 'x64', env: {}, existsSync: () => true,
			accessSync: () => undefined,
			statSync: () => regularFileStats,
			readFileHeader: (_candidate: fs.PathLike, length: number) => linuxElfHeader(62, length),
		};

		const diagnostics = CliService.inspectRuntime(context, runtime);
		assert.strictEqual(diagnostics.status, 'integrity-mismatch');
		assert.match(diagnostics.detail, /verified checksum/);
		assert.throws(() => CliService.setupCommand([], context, runtime), /checksum verification failed.*do not run/);
	});

	test('refuses a packaged CLI whose checksum does not match the bundled release record', () => {
		const executable = path.join(context.extensionPath, 'bin', 'wild-linux-x64');
		const runtime = {
			platform: 'linux' as NodeJS.Platform, architecture: 'x64', env: {}, existsSync: () => true,
			accessSync: () => undefined,
			statSync: () => regularFileStats,
			readFileHeader: (_candidate: fs.PathLike, length: number) => linuxElfHeader(62, length),
			readFile: (candidate: fs.PathLike) => candidate.toString() === executable
				? Buffer.from('altered-cli')
				: Buffer.from(`${'0'.repeat(64)}  wild-linux-x64\n`),
		};

		const diagnostics = CliService.inspectRuntime(context, runtime);
		assert.strictEqual(diagnostics.status, 'integrity-mismatch');
		assert.match(diagnostics.detail, /verified checksum/);
		assert.throws(() => CliService.setupCommand([], context, runtime), /checksum verification failed.*do not run/);
	});

	test('reports a packaged macOS binary for the wrong architecture before launch', () => {
		const runtime = {
			platform: 'darwin' as NodeJS.Platform, architecture: 'arm64', env: {}, existsSync: () => true,
			accessSync: () => undefined,
			statSync: () => regularFileStats,
			readFileHeader: (_candidate: fs.PathLike, length: number) => macosMachOHeader(0x01000007, length),
		};

		const diagnostics = CliService.inspectRuntime(context, runtime);
		assert.strictEqual(diagnostics.status, 'architecture-mismatch');
		assert.match(diagnostics.detail, /does not match this darwin\/arm64 machine/);
		assert.throws(
			() => CliService.setupCommand([], context, runtime),
			/architecture does not match this machine.*Reinstall/
		);
	});

	test('rejects a truncated packaged macOS Mach-O binary before launch', () => {
		const diagnostics = CliService.inspectRuntime(context, {
			platform: 'darwin', architecture: 'x64', env: {}, existsSync: () => true,
			accessSync: () => undefined,
			statSync: () => regularFileStats,
			readFileHeader: () => macosMachOHeader(0x01000007, 12),
		});

		assert.strictEqual(diagnostics.status, 'invalid');
	});

	test('reports a quarantined packaged macOS binary with a safe remediation', () => {
		const runtime = {
			platform: 'darwin' as NodeJS.Platform, architecture: 'arm64', env: {}, existsSync: () => true,
			accessSync: () => undefined,
			statSync: () => regularFileStats,
			readFile: checksumFixtureReadFile,
			readFileHeader: (_candidate: fs.PathLike, length: number) => macosMachOHeader(0x0100000c, length),
			isQuarantined: () => true,
		};

		const diagnostics = CliService.inspectRuntime(context, runtime);
		assert.strictEqual(diagnostics.status, 'quarantined');
		assert.match(diagnostics.detail, /blocked by macOS quarantine/);
		assert.match(diagnostics.detail, /do not bypass Gatekeeper/);
		assert.throws(
			() => CliService.setupCommand([], context, runtime),
			/Packaged CLI is quarantined.*trusted source/
		);
	});

	test('accepts a matching complete packaged macOS Mach-O binary', () => {
		const diagnostics = CliService.inspectRuntime(context, {
			platform: 'darwin', architecture: 'x64', env: {}, existsSync: () => true,
			accessSync: () => undefined,
			statSync: () => regularFileStats,
			readFile: checksumFixtureReadFile,
			readFileHeader: (_candidate: fs.PathLike, length: number) => macosMachOHeader(0x01000007, length),
		});

		assert.strictEqual(diagnostics.status, 'ready');
	});

	test('keeps an execute-only packaged Linux binary launchable', () => {
		const runtime = {
			platform: 'linux' as NodeJS.Platform, architecture: 'x64', env: {}, existsSync: () => true,
			accessSync: () => undefined,
			statSync: () => regularFileStats,
			readFile: checksumFixtureReadFile,
			readFileHeader: () => { throw fileError('EACCES'); },
		};

		assert.strictEqual(CliService.inspectRuntime(context, runtime).status, 'ready');
		assert.doesNotThrow(() => CliService.setupCommand([], context, runtime));
	});

	test('rejects unsupported architecture instead of selecting a wrong binary', () => {
		const diagnostics = CliService.inspectRuntime(context, {
			platform: 'win32', architecture: 'arm64', env: {}, existsSync: () => true,
			accessSync: () => undefined,
			statSync: () => regularFileStats,
		});
		assert.strictEqual(diagnostics.status, 'unsupported');
		assert.strictEqual(diagnostics.executable, undefined);
		assert.match(diagnostics.detail, /win32\/arm64/);
	});

	test('reports development virtual environment readiness', () => {
		const venvPath = path.join(path.parse(process.cwd()).root, 'venv');
		const executable = path.join(venvPath, 'bin', 'wild');
		const diagnostics = CliService.inspectRuntime(context, {
			platform: 'linux', architecture: 'x64',
			env: { WILDEST_DEV_MODE: '1', WILDEST_VENV_PATH: venvPath },
			existsSync: candidate => [venvPath, executable].includes(candidate.toString()),
			accessSync: () => undefined,
			statSync: () => regularFileStats,
		});
		assert.strictEqual(diagnostics.source, 'development environment');
		assert.strictEqual(diagnostics.status, 'ready');
		assert.strictEqual(diagnostics.executable, executable);
		assert.strictEqual(diagnostics.detail, 'The configured development CLI is selected because development mode is enabled.');
	});

	for (const target of [
		{ platform: 'linux' as NodeJS.Platform, binDir: 'bin', executableName: 'wild' },
		{ platform: 'win32' as NodeJS.Platform, binDir: 'Scripts', executableName: 'wild.exe' },
	]) {
		test(`uses the same ${target.platform} development executable for diagnostics and execution`, () => {
			const venvPath = path.join(path.parse(process.cwd()).root, `${target.platform}-venv`);
			const executable = path.join(venvPath, target.binDir, target.executableName);
			const runtime = {
				platform: target.platform,
				architecture: 'x64',
				env: { WILDEST_DEV_MODE: '1', WILDEST_VENV_PATH: venvPath, PATH: 'existing-path' },
				existsSync: (candidate: fs.PathLike) => [venvPath, executable].includes(candidate.toString()),
				accessSync: () => undefined,
				statSync: () => regularFileStats,
				readFileHeader: (_candidate: fs.PathLike, length: number) => validPeHeader(length),
			};

			const diagnostics = CliService.inspectRuntime(context, runtime);
			const command = CliService.setupCommand(['--version'], context, runtime);

			assert.strictEqual(diagnostics.status, 'ready');
			assert.strictEqual(diagnostics.executable, executable);
			assert.strictEqual(command.executable, executable);
			assert.strictEqual(command.env.VIRTUAL_ENV, venvPath);
		});
	}

	test('resolves the default development environment from the extension root', () => {
		const venvPath = path.resolve(context.extensionPath, '..', 'wild', '.venv');
		const executable = path.join(venvPath, 'bin', 'wild');
		const runtime = {
			platform: 'linux' as NodeJS.Platform,
			architecture: 'x64',
			env: { WILDEST_DEV_MODE: '1' },
			existsSync: (candidate: fs.PathLike) => [venvPath, executable].includes(candidate.toString()),
			accessSync: () => undefined,
			statSync: () => regularFileStats,
		};

		assert.strictEqual(CliService.inspectRuntime(context, runtime).executable, executable);
		assert.strictEqual(CliService.setupCommand([], context, runtime).executable, executable);
	});
	test('probes CLI version and deterministic JSON schema capability', async () => {
		const executable = path.join(context.extensionPath, 'bin', 'wild-linux-x64');
		const runtime = {
			platform: 'linux' as NodeJS.Platform, architecture: 'x64', env: {},
			existsSync: (candidate: fs.PathLike) => candidate.toString() === executable,
			accessSync: () => undefined,
			statSync: () => regularFileStats,
			readFile: checksumFixtureReadFile,
		};
		const calls: Array<{ args: string[]; cwd?: string }> = [];
		let disposed = false;
		const probe = await CliService.probeRuntime(
			CliService.inspectRuntime(context, runtime),
			async (_executable, args, timeoutMs, cwd) => {
				calls.push({ args, cwd });
				assert.strictEqual(timeoutMs, 5000);
				return args[0] === '--version'
					? { stdout: 'wild, version 1.1.0\n', stderr: '' }
					: { stdout: compatibleProbeArtifact, stderr: '' };
			},
			async () => ({ cwd: '/synthetic-repository', dispose: () => { disposed = true; } }),
		);

		assert.deepStrictEqual(calls, [
			{ args: ['--version'], cwd: undefined },
			{ args: ['diff', '--format', 'json'], cwd: '/synthetic-repository' },
		]);
		assert.strictEqual(disposed, true);
		assert.strictEqual(probe.status, 'compatible');
		assert.strictEqual(probe.cliVersion, '1.1.0');
		assert.match(probe.schemaSupport, /schema major 2/);
	});

	test('rejects an unparseable CLI version without running a DiffGraph probe', async () => {
		const runtime = {
			platform: 'linux' as NodeJS.Platform, architecture: 'x64', env: {},
			existsSync: () => true,
			accessSync: () => undefined,
			statSync: () => regularFileStats,
			readFile: checksumFixtureReadFile,
		};
		let workspaceCreated = false;
		const calls: string[] = [];
		const probe = await CliService.probeRuntime(
			CliService.inspectRuntime(context, runtime),
			async (_executable, args) => {
				calls.push(args.join(' '));
				return { stdout: 'wild development build', stderr: '' };
			},
			async () => {
				workspaceCreated = true;
				return { cwd: '/synthetic-repository', dispose: () => undefined };
			},
		);

		assert.strictEqual(probe.status, 'incompatible');
		assert.strictEqual(probe.cliVersion, 'unknown');
		assert.strictEqual(probe.schemaSupport, 'not checked');
		assert.match(probe.detail, /recognizable semantic version/);
		assert.deepStrictEqual(calls, ['--version']);
		assert.strictEqual(workspaceCreated, false);
	});

	test('reports an incompatible CLI when its v2 artifact is incomplete', async () => {
		const runtime = {
			platform: 'linux' as NodeJS.Platform, architecture: 'x64', env: {},
			existsSync: () => true,
			accessSync: () => undefined,
			statSync: () => regularFileStats,
			readFile: checksumFixtureReadFile,
		};
		let disposed = false;
		const probe = await CliService.probeRuntime(
			CliService.inspectRuntime(context, runtime),
			async (_executable, args) => args[0] === '--version'
				? { stdout: 'wild, version 1.1.0', stderr: '' }
				: { stdout: '{"schema_version":"2.0","metadata":{"privacy_tier":"local"}}', stderr: '' },
			async () => ({ cwd: '/synthetic-repository', dispose: () => { disposed = true; } }),
		);

		assert.strictEqual(disposed, true);
		assert.strictEqual(probe.status, 'incompatible');
		assert.match(probe.schemaSupport, /invalid DiffGraph schema-v2 artifact/);
		assert.match(probe.detail, /complete, compatible/);
	});

	for (const artifact of [
		{ name: 'unrelated JSON output', output: '{"format":"json","help":"--format"}', expected: /versioned/ },
		{ name: 'a mismatched schema major', output: '{"schema_version":"3.0"}', expected: /schema major 3/ },
	]) {
		test(`reports an incompatible CLI for ${artifact.name}`, async () => {
			const runtime = {
				platform: 'linux' as NodeJS.Platform, architecture: 'x64', env: {},
				existsSync: () => true,
				accessSync: () => undefined,
				statSync: () => regularFileStats,
				readFile: checksumFixtureReadFile,
			};
			const probe = await CliService.probeRuntime(
				CliService.inspectRuntime(context, runtime),
				async (_executable, args) => args[0] === '--version'
					? { stdout: 'wild, version 1.0.0', stderr: '' }
					: { stdout: artifact.output, stderr: '' },
				async () => ({ cwd: '/synthetic-repository', dispose: () => undefined }),
			);

			assert.strictEqual(probe.status, 'incompatible');
			assert.match(probe.schemaSupport, artifact.expected);
			assert.match(probe.detail, /--format json/);
		});
	}

	test('does not execute a probe when the runtime is missing', async () => {
		let executed = false;
		const diagnostics = CliService.inspectRuntime(context, {
			platform: 'darwin', architecture: 'arm64', env: {},
			existsSync: () => false,
			accessSync: () => { throw fileError('ENOENT'); },
			statSync: () => regularFileStats,
		});
		const probe = await CliService.probeRuntime(diagnostics, async () => {
			executed = true;
			return { stdout: '', stderr: '' };
		});

		assert.strictEqual(executed, false);
		assert.strictEqual(probe.status, 'unavailable');
		assert.strictEqual(probe.cliVersion, 'not available');
	});

	test('does not spawn a CLI operation that was cancelled before it starts', async () => {
		let spawnCalls = 0;
		const command = { executable: 'wild', args: ['diff'], env: {} };
		const cancelled = {
			isCancellationRequested: true,
			onCancellationRequested: () => ({ dispose: () => undefined }),
		} as unknown as vscode.CancellationToken;
		const spawn = () => {
			spawnCalls += 1;
			return {} as any;
		};

		await assert.rejects(
			CliService.execute(command, '/synthetic-repository', undefined, cancelled, spawn as any),
			CliCancelledError,
		);
		assert.strictEqual(spawnCalls, 0);
	});

	test('redacts CLI probe failures', async () => {
		const diagnostics = CliService.inspectRuntime(context, {
			platform: 'linux', architecture: 'x64', env: {},
			existsSync: () => true,
			accessSync: () => undefined,
			statSync: () => regularFileStats,
		});
		const probe = await CliService.probeRuntime(
			diagnostics,
			async () => { throw new Error('secret path and token'); },
		);

		assert.strictEqual(probe.status, 'unavailable');
		assert.doesNotMatch(probe.detail, /secret|token/);
	});

	test('distinguishes a timed-out CLI health probe from an unavailable runtime', async () => {
		const diagnostics = CliService.inspectRuntime(context, {
			platform: 'linux', architecture: 'x64', env: {},
			existsSync: () => true,
			accessSync: () => undefined,
			statSync: () => regularFileStats,
			readFile: checksumFixtureReadFile,
		});
		const timeout = Object.assign(new Error('sensitive process output'), {
			code: 'ETIMEDOUT',
			killed: true,
		});
		const probe = await CliService.probeRuntime(diagnostics, async () => { throw timeout; });

		assert.strictEqual(probe.status, 'timed-out');
		assert.match(probe.detail, /timed out after 5 seconds/);
		assert.doesNotMatch(probe.detail, /sensitive/);
	});

	test('classifies and redacts probe workspace cleanup failures', async () => {
		const diagnostics = CliService.inspectRuntime(context, {
			platform: 'linux', architecture: 'x64', env: {},
			existsSync: () => true,
			accessSync: () => undefined,
			statSync: () => regularFileStats,
			readFile: checksumFixtureReadFile,
		});
		const probe = await CliService.probeRuntime(
			diagnostics,
			async (_executable, args) => args[0] === '--version'
				? { stdout: 'wild, version 1.0.0', stderr: '' }
				: { stdout: compatibleProbeArtifact, stderr: '' },
			async () => ({
				cwd: '/secret/fixture/path',
				dispose: () => { throw new Error('locked secret fixture'); },
			}),
		);

		assert.strictEqual(probe.status, 'unavailable');
		assert.strictEqual(probe.cliVersion, 'unknown');
		assert.doesNotMatch(probe.detail, /secret|fixture|locked/);
	});

});
