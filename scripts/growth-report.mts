import { readFile } from 'node:fs/promises';
import { buildGrowthReport } from '../src/growth.mts';

const inputPath = process.argv[2];
if (!inputPath) throw new Error('Usage: node scripts/growth-report.mts <private-search-console-export.json>');
const report = buildGrowthReport(JSON.parse(await readFile(inputPath, 'utf8')));
process.stdout.write(JSON.stringify(report, null, 2) + '\n');
