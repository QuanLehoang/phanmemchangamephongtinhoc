#!/usr/bin/env node
// Creates or resets a teacher/admin password in the D1 database.
//
// Why this exists: workerd (Cloudflare Workers) caps WebCrypto PBKDF2 at
// 100,000 iterations, while sac-server historically stores 600,000-iteration
// hashes. Node's crypto supports that count, so this script writes a
// 100,000-iteration hash in the same `pbkdf2-sha256$<iterations>$<salt>$<hash>`
// format — accepted by both the Worker and sac-server.
//
// Usage:
//   node scripts/set-password.mjs --username thcskl --password "<mat khau>" --local
//   node scripts/set-password.mjs --username thcskl --password "<mat khau>" --remote
//   SAC_ADMIN_PASSWORD="..." node scripts/set-password.mjs --remote

import { pbkdf2Sync, randomBytes, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ITERATIONS = 100_000;
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 && index + 1 < process.argv.length ? process.argv[index + 1] : fallback;
}

const username = arg('username', 'thcskl').trim();
const remote = process.argv.includes('--remote');
const local = process.argv.includes('--local') || !remote;
const database = arg('db', 'sac-db');
const password = arg('password', process.env.SAC_ADMIN_PASSWORD ?? '') ;

if (!/^[A-Za-z0-9._-]{3,32}$/.test(username)) {
  console.error('Tên tài khoản phải dài 3–32 ký tự, chỉ dùng chữ, số, dấu chấm, gạch dưới hoặc gạch ngang.');
  process.exit(1);
}
if (password.length < 12 || password.length > 128) {
  console.error('Mật khẩu phải dài từ 12 đến 128 ký tự. Truyền bằng --password hoặc biến môi trường SAC_ADMIN_PASSWORD.');
  process.exit(1);
}

const salt = randomBytes(16).toString('hex');
const hash = pbkdf2Sync(password, Buffer.from(salt, 'hex'), ITERATIONS, 32, 'sha256').toString('hex');
const encoded = `pbkdf2-sha256$${ITERATIONS}$${salt}$${hash}`;
const id = randomUUID();
const sql = `INSERT INTO users (id, username, password_hash, role) VALUES ('${id}', '${username}', '${encoded}', 'admin') ON CONFLICT(username) DO UPDATE SET password_hash=excluded.password_hash, role='admin';`;

const wrangler = join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
readFileSync(wrangler); // fail fast with a clear ENOENT if dependencies are not installed

const result = spawnSync(process.execPath, [wrangler, 'd1', 'execute', database, remote ? '--remote' : '--local', '--command', sql], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
});
if (result.status !== 0) process.exit(result.status ?? 1);
console.log(`\nĐã đặt mật khẩu cho tài khoản quản trị "${username}" trên D1 ${remote ? '(remote)' : '(local)'} (PBKDF2-SHA256 ${ITERATIONS} vòng).`);
