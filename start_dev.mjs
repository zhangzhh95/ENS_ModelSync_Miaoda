// Dev server launcher - loads .env.local with dotenv, then spawns concurrently
import { spawn } from 'child_process';
import { config } from 'dotenv';
import { dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
process.chdir(__dirname);

// 1. Load .env.local and .env
config({ path: '.env.local' });
config({ path: '.env' });

// 2. Force local dev mode
process.env.MIAODA_LOCAL_DEV = '1';
process.env.NODE_ENV = 'development';

// Fix SUDA_WEBUSER escaping if needed
if (process.env.SUDA_WEBUSER) {
  try {
    JSON.parse(process.env.SUDA_WEBUSER);
  } catch {
    process.env.SUDA_WEBUSER = process.env.SUDA_WEBUSER.replace(/\\"/g, '"');
  }
}

console.log('[start] CLIENT_BASE_PATH =', process.env.CLIENT_BASE_PATH);
console.log('[start] MIAODA_LOCAL_DEV =', process.env.MIAODA_LOCAL_DEV);

// 3. Use cmd.exe to run the concurrently command since we're on Windows
// This avoids Git Bash path issues
const child = spawn('cmd.exe', [
  '/c',
  'npx --no-install concurrently --names server,client --prefix-colors blue,green --kill-others-on-fail "npm run dev:server" "npm run dev:client"',
], {
  stdio: 'inherit',
  env: process.env,
  cwd: __dirname,
});

child.on('exit', (code) => process.exit(code ?? 0));
child.on('error', (err) => {
  console.error('[start] Failed:', err.message);
  process.exit(1);
});
