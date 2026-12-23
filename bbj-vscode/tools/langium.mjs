// Runs the Langium CLI (`npm run langium:generate`, `langium:watch`, and `prepare` on npm install).
//
// langium-cli 4.3 validates its config with jsonschema 1.5, which throws "TypeError: Invalid URL"
// on Node 26. On Node 26 or later the CLI therefore runs with a Node 22 that npx downloads into
// npm's cache; an older Node (GitHub uses 22) runs it directly. Remove this file, and call
// `langium` from package.json again, once langium-cli works on Node 26.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const packageDir = fileURLToPath(new URL('..', import.meta.url));
const cli = ['./node_modules/langium-cli/bin/langium.js', ...process.argv.slice(2)];
const major = Number(process.versions.node.split('.')[0]);

const result = major >= 26
    ? spawnSync('npx', ['-y', '-p', 'node@22', 'node', ...cli], { cwd: packageDir, stdio: 'inherit', shell: process.platform === 'win32' })
    : spawnSync(process.execPath, cli, { cwd: packageDir, stdio: 'inherit' });

if (result.error) {
    console.error(`Could not run the Langium CLI: ${result.error.message}`);
}
process.exit(result.status ?? 1);
