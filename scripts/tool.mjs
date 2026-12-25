/**
 * Запускает внешний проверяющий инструмент закреплённой версии: node scripts/tool.mjs trivy config .
 * Файл скачивается из официального релиза и запускается, только если совпала контрольная сумма ниже.
 * Trivy намеренно 0.69.3: выпуски 0.69.4–0.69.6 в марте 2026 были вредоносными (CVE-2026-33634).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const TOOLS = {
  trivy: {
    base: 'https://github.com/aquasecurity/trivy/releases/download/v0.69.3/trivy_0.69.3_',
    'linux-x64': ['Linux-64bit.tar.gz', '1816b632dfe529869c740c0913e36bd1629cb7688bd5634f4a858c1d57c88b75'],
    'linux-arm64': ['Linux-ARM64.tar.gz', '7e3924a974e912e57b4a99f65ece7931f8079584dae12eb7845024f97087bdfd'],
    'darwin-x64': ['macOS-64bit.tar.gz', 'fec4a9f7569b624dd9d044fca019e5da69e032700edbb1d7318972c448ec2f4e'],
    'darwin-arm64': ['macOS-ARM64.tar.gz', 'a2f2179afd4f8bb265ca3c7aefb56a666bc4a9a411663bc0f22c3549fbc643a5'],
  },
  hadolint: {
    base: 'https://github.com/hadolint/hadolint/releases/download/v2.14.0/hadolint-',
    'linux-x64': ['linux-x86_64', '6bf226944684f56c84dd014e8b979d27425c0148f61b3bd99bcc6f39e9dc5a47'],
    'linux-arm64': ['linux-arm64', '331f1d3511b84a4f1e3d18d52fec284723e4019552f4f47b19322a53ce9a40ed'],
    'darwin-x64': ['macos-x86_64', '2b69a853433f1eca522ffb921cd490bd1321424d03331fd8390f93b7fb4a02e9'],
    'darwin-arm64': ['macos-arm64', '3625e2e9f43dcfe7bd38738a5f5520ed50ce39ed28485266e6803dd7bc197b10'],
  },
  actionlint: {
    base: 'https://github.com/rhysd/actionlint/releases/download/v1.7.12/actionlint_1.7.12_',
    'linux-x64': ['linux_amd64.tar.gz', '8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8'],
    'linux-arm64': ['linux_arm64.tar.gz', '325e971b6ba9bfa504672e29be93c24981eeb1c07576d730e9f7c8805afff0c6'],
    'darwin-x64': ['darwin_amd64.tar.gz', '5b44c3bc2255115c9b69e30efc0fecdf498fdb63c5d58e17084fd5f16324c644'],
    'darwin-arm64': ['darwin_arm64.tar.gz', 'aba9ced2dee8d27fecca3dc7feb1a7f9a52caefa1eb46f3271ea66b6e0e6953f'],
  },
};

const [name, ...arguments_] = process.argv.slice(2);
const tool = TOOLS[name];
const build = tool?.[`${process.platform}-${process.arch}`];
if (!build) {
  console.error(`Нет сборки ${name} для ${process.platform}-${process.arch}. В Windows используйте WSL.`);
  process.exit(1);
}

const [suffix, expected] = build;
const dir = join('.cache', 'tools', `${name}-${expected.slice(0, 12)}`);
const archive = join(dir, 'download');
const bin = suffix.endsWith('.tar.gz') ? join(dir, name) : archive;
if (!existsSync(archive)) {
  const res = await fetch(tool.base + suffix);
  if (!res.ok) throw new Error(`Не удалось скачать ${name}: HTTP ${res.status}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(archive, Buffer.from(await res.arrayBuffer()));
}
// Сумма проверяется при каждом запуске, а не только после скачивания.
const actual = createHash('sha256').update(readFileSync(archive)).digest('hex');
if (actual !== expected) throw new Error(`Контрольная сумма ${name} не совпала: ${actual}`);
if (bin === archive) chmodSync(bin, 0o755);
else execFileSync('tar', ['-xzf', archive, '-C', dir, name]);
process.exit(spawnSync(bin, arguments_, { stdio: 'inherit' }).status ?? 1);
