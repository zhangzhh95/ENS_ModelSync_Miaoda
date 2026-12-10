// Dev server launcher with proper env loading
import { spawn } from 'child_process';
import { config } from 'dotenv';
import { dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));

// 1. Load env files BEFORE anything else
config({ path: '.env.local' });
config({ path: '.env' });

// 2. Force local dev
process.env.MIAODA_LOCAL_DEV = '1';
process.env.NODE_ENV = 'development';

// 3. Fix SUDA_WEBUSER escaping
const raw = process.env.SUDA_WEBUSER || '';
if (raw && raw.includes('\\"')) {
  process.env.SUDA_WEBUSER = raw.replace(/\\"/g, '"');
}

console.log('[dev] CLIENT_BASE_PATH:', process.env.CLIENT_BASE_PATH);
console.log('[dev] MIAODA_LOCAL_DEV:', process.env.MIAODA_LOCAL_DEV);
console.log('[dev] Starting NestJS server + Vite client...');

// 4. Spawn both services
const server = spawn('npx', ['nest', 'start', '--watch'], {
  cwd: __dirname,
  stdio: 'inherit',
  env: process.env,
  shell: true,
});

// Small delay between starts
setTimeout(() => {
  const client = spawn('npx', ['vite', '--config', 'vite.config.ts'], {
    cwd: __dirname,
    stdio: 'inherit',
    env: process.env,
    shell: true,
  });

  client.on('exit', (code) => {
    console.log('[dev] Client exited with code', code);
    server.kill();
    process.exit(code ?? 0);
  });
}, 2000);

server.on('exit', (code) => {
  console.log('[dev] Server exited with code', code);
  process.exit(code ?? 0);
});
