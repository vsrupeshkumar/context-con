import { readiness } from './readiness.mjs';

const result = await readiness(process.argv.slice(2), process.env);
process.stdout.write(JSON.stringify(result) + '\n');
if (!result.ok) process.exitCode = 1;
