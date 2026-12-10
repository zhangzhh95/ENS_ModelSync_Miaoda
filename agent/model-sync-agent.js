#!/usr/bin/env node
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const baseUrl = process.env.MODEL_SYNC_APP_BASE_URL;
const agentId = process.env.MODEL_SYNC_AGENT_ID || require('os').hostname();
const token = process.env.MODEL_SYNC_AGENT_TOKEN || '';
const once = process.argv.includes('--once');
const intervalMs = Number(process.env.MODEL_SYNC_AGENT_INTERVAL_MS || 15000);

if (!baseUrl) {
  console.error('MODEL_SYNC_APP_BASE_URL is required');
  process.exit(2);
}

async function api(route, body) {
  const res = await fetch(`${baseUrl}${route}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body || {}),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`${route} failed: ${res.status} ${text}`);
  }
  return res.json();
}

function parseSource(ref) {
  try {
    const parsed = JSON.parse(ref || '{}');
    return parsed.url ? parsed : null;
  } catch {
    return null;
  }
}

async function download(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`download failed: ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

function ensureDir(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
}

function makeWritable(filePath) {
  try {
    if (fs.existsSync(filePath)) fs.chmodSync(filePath, 0o666);
  } catch (_) {}
}

function makeReadonly(filePath) {
  try {
    fs.chmodSync(filePath, 0o444);
  } catch (_) {}
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

async function processFile(file) {
  const source = parseSource(file.source_file_ref || file.sourceFileRef);
  const destPath = file.expected_dest_path || file.expectedDestPath;
  if (!source?.url) throw new Error('source_file_ref missing downloadable url');
  if (!destPath) throw new Error('expected_dest_path missing');

  const content = await download(source.url);
  ensureDir(destPath);
  makeWritable(destPath);
  fs.writeFileSync(destPath, content);
  makeReadonly(destPath);
  const stat = fs.statSync(destPath);
  return {
    modelKey: file.model_key || file.modelKey,
    fileName: file.file_name || file.fileName,
    status: 'success',
    version: Number(file.version || 0) || 1,
    fileHash: sha256(content),
    size: stat.size,
    mtime: stat.mtimeMs,
    destPath,
    message: null,
  };
}

async function tick() {
  await api('/api/model-sync/agent/heartbeat', { agentId, lastAction: 'polling' });
  const claim = await api('/api/model-sync/agent/claim', { agentId });
  if (!claim?.batch) {
    await api('/api/model-sync/agent/heartbeat', { agentId, lastAction: 'idle' });
    return;
  }

  const batchUid = claim.batch.batch_uid || claim.batch.batchUid;
  const results = [];
  for (const file of claim.files || []) {
    try {
      results.push(await processFile(file));
    } catch (error) {
      results.push({
        modelKey: file.model_key || file.modelKey,
        fileName: file.file_name || file.fileName,
        status: 'failed',
        message: error.message,
      });
    }
  }
  const successFiles = results.filter((item) => item.status === 'success').length;
  const skippedFiles = results.filter((item) => item.status === 'skipped').length;
  const failedFiles = results.filter((item) => item.status === 'failed').length;
  await api(`/api/model-sync/agent/uploads/${batchUid}/complete`, {
    status: failedFiles && successFiles ? 'partial_failed' : failedFiles ? 'failed' : 'success',
    successFiles,
    skippedFiles,
    failedFiles,
    files: results,
    errorMessage: failedFiles ? `${failedFiles} files failed` : null,
  });
}

(async function main() {
  do {
    try {
      await tick();
    } catch (error) {
      console.error(error);
      try {
        await api('/api/model-sync/agent/heartbeat', { agentId, lastAction: 'error', lastError: error.message });
      } catch (_) {}
    }
    if (!once) await new Promise((resolve) => setTimeout(resolve, intervalMs));
  } while (!once);
})();
