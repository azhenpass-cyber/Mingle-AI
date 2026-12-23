import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const releaseDir = path.join(root, 'release-package');
const outputs = [];

function sha256(file) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(file));
  return hash.digest('hex');
}

if (!fs.existsSync(releaseDir)) {
  console.error('未找到 release-package/，请先执行打包。');
  process.exit(1);
}

const zipFiles = fs.readdirSync(releaseDir).filter((name) => name.toLowerCase().endsWith('.zip')).sort();
for (const name of zipFiles) {
  const file = path.join(releaseDir, name);
  if (!fs.statSync(file).isFile()) continue;
  outputs.push({ label: name, file, hash: sha256(file) });
}

const exe = path.join(releaseDir, 'win-unpacked', 'Mingle AI.exe');
if (fs.existsSync(exe) && fs.statSync(exe).isFile()) {
  outputs.push({ label: 'win-unpacked/Mingle AI.exe', file: exe, hash: sha256(exe) });
}

if (!outputs.length) {
  console.error('release-package/ 下没有可校验的 ZIP 或 Mingle AI.exe。');
  process.exit(1);
}

const lines = [
  '# Mingle AI release checksums (SHA-256)',
  `# generated at ${new Date().toISOString()}`,
  '',
  ...outputs.map((item) => `${item.hash}  ${item.label}`),
  '',
];
const outFile = path.join(releaseDir, 'SHA256SUMS.txt');
fs.writeFileSync(outFile, lines.join('\n'), 'utf8');
for (const item of outputs) console.log(`${item.hash}  ${item.label}`);
console.log(`\n已写入 ${outFile}`);
