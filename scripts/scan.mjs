// Run n8n's community package scanner and fail on warnings too: the scanner itself
// only fails on errors, but n8n's verification review asks for warnings to be fixed.
// It runs through npx because, as a dev dependency, it installs a second `tsc` binary.
import { spawnSync } from 'child_process';
import { mkdtempSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const SCANNER = '@n8n/scan-community-package@1.6.1';

const report = join(mkdtempSync(join(tmpdir(), 'n8n-scan-')), 'report.json');
const { status } = spawnSync('npx', ['--yes', SCANNER, '.', '--output', report], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
});
if (status !== 0) process.exit(status ?? 1);

const { warnings } = JSON.parse(readFileSync(report, 'utf8'));
if (warnings.length > 0) {
  console.error(`The n8n scan reported ${warnings.length} warning(s).`);
  process.exit(1);
}
