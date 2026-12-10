// Load .env.local before starting NestJS dev server
import { spawn } from 'child_process';
import { config } from 'dotenv';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
process.chdir(__dirname);

// Load env files
config({ path: '.env.local' });
config({ path: '.env' });

// Force local dev mode
process.env.MIAODA_LOCAL_DEV = '1';
process.env.NODE_ENV = 'development';

// Pass ALL env vars to child process
const child = spawn('npx', ['nest', 'start', '--watch'], {
  stdio: 'inherit',
  env: process.env,
  cwd: __dirname,
});

child.on('exit', (code) => process.exit(code ?? 0));
child.on('error', (err) => {
  console.error('Failed to start NestJS:', err.message);
  process.exit(1);
});
