import { DUMMY_PASSWORD_HASH, UnsupportedPasswordFormat, hashPassword, isHex, newId, newToken, sha256Hex, verifyPassword } from './crypto';
import { ApiError, badRequest, bearerToken, conflict, forbidden, isUniqueError, json, noContent, readJson, unauthorized } from './http';
import type { AgentHandler, AuthUser, Ctx, Env, Role, ScreenHandler, StudentHandler, StudentIdentity, UserHandler } from './types';
import { charLength, unixNow } from './util';

const SESSION_SECONDS = 12 * 60 * 60;
const REMEMBERED_SESSION_SECONDS = 30 * 24 * 60 * 60;

export async function logActivity(db: D1Database, actor: string, action: string, subject: string, result = 'success'): Promise<void> {
  await db.prepare('INSERT INTO activity_log(actor,action,subject,result) VALUES(?,?,?,?)').bind(actor, action, subject, result).run();
}

export function logActivityStatement(db: D1Database, actor: string, action: string, subject: string, result = 'success'): D1PreparedStatement {
  return db.prepare('INSERT INTO activity_log(actor,action,subject,result) VALUES(?,?,?,?)').bind(actor, action, subject, result);
}

export function requireManager(user: AuthUser): void {
  if (user.role !== 'admin' && user.role !== 'teacher') throw forbidden();
}

export function requireInstallationAdmin(user: AuthUser): void {
  if (user.role !== 'admin') throw forbidden();
}

async function createSession(env: Env, user: AuthUser, remember: boolean): Promise<{ token: string; user: AuthUser }> {
  const token = newToken();
  const now = unixNow();
  const expiresAt = now + (remember ? REMEMBERED_SESSION_SECONDS : SESSION_SECONDS);
  const digest = await sha256Hex(token);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires_at<=?').bind(now),
    env.DB.prepare('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)').bind(digest, user.id, expiresAt),
  ]);
  return { token, user };
}

interface UserRow { id: string; username: string; password_hash: string; role: string }

function validUsername(value: string): boolean {
  return value.length >= 3 && value.length <= 32 && /^[A-Za-z0-9._-]+$/.test(value);
}

export async function login({ req, env }: Ctx): Promise<Response> {
  const input = await readJson<{ username?: unknown; password?: unknown; remember?: unknown }>(req);
  const username = typeof input.username === 'string' ? input.username.trim() : '';
  const password = typeof input.password === 'string' ? input.password : '';
  const remember = input.remember === true;
  const row = await env.DB.prepare('SELECT id,username,password_hash,role FROM users WHERE username=? COLLATE NOCASE').bind(username).first<UserRow>();
  if (!row) {
    try { await verifyPassword(password, DUMMY_PASSWORD_HASH); } catch { /* timing-only work */ }
    throw unauthorized();
  }
  let valid: boolean;
  try {
    valid = await verifyPassword(password, row.password_hash);
  } catch (error) {
    if (error instanceof UnsupportedPasswordFormat) {
      throw new ApiError(401, 'Tài khoản dùng mật khẩu PBKDF2 600.000 vòng mà Cloudflare Workers không xác thực được. Hãy đặt lại mật khẩu bằng workers/scripts/set-password.mjs.');
    }
    throw error;
  }
  if (!valid) throw unauthorized();
  return json(await createSession(env, { id: row.id, username: row.username, role: row.role as Role }, remember));
}

export async function register({ req, env }: Ctx): Promise<Response> {
  const input = await readJson<{ username?: unknown; password?: unknown }>(req);
  const username = typeof input.username === 'string' ? input.username.trim() : '';
  const password = typeof input.password === 'string' ? input.password : '';
  if (!validUsername(username)) throw badRequest('Tên tài khoản phải dài 3–32 ký tự, chỉ dùng chữ, số, dấu chấm, gạch dưới hoặc gạch ngang');
  if (password.length < 12 || password.length > 128) throw badRequest('Mật khẩu tài khoản mới phải dài từ 12 đến 128 ký tự');
  const passwordHash = await hashPassword(password);
  const id = newId();
  try {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO users(id,username,password_hash,role) VALUES(?,?,?,'teacher')").bind(id, username, passwordHash),
      env.DB.prepare("INSERT INTO activity_log(actor,action,subject) VALUES(?,'user_registered',?)").bind(username, username),
    ]);
  } catch (error) {
    if (isUniqueError(error, 'users.username')) throw conflict('Tên tài khoản đã được sử dụng');
    throw error;
  }
  return json(await createSession(env, { id, username, role: 'teacher' }, false), 201);
}

export async function logout({ req, env }: Ctx): Promise<Response> {
  const token = bearerToken(req);
  if (token) await env.DB.prepare('DELETE FROM sessions WHERE token_hash=?').bind(await sha256Hex(token)).run();
  return noContent();
}

export async function currentUser(_ctx: Ctx, user: AuthUser): Promise<Response> {
  return json(user);
}

export async function studentLogin({ req, env }: Ctx): Promise<Response> {
  const input = await readJson<{ student_token?: unknown }>(req);
  const token = typeof input.student_token === 'string' ? input.student_token : '';
  if (!isHex(token, 64)) throw unauthorized();
  const identity = await authenticateStudent(env, token);
  if (!identity) throw unauthorized();
  return json({ id: identity.computer_id, hostname: identity.hostname });
}

async function sessionTokenIsHex(token: string): Promise<boolean> {
  return isHex(token, 64);
}

export async function authenticateUser(env: Env, token: string): Promise<AuthUser | null> {
  if (!(await sessionTokenIsHex(token))) return null;
  const digest = await sha256Hex(token);
  const row = await env.DB.prepare('SELECT u.id AS id, u.username AS username, u.role AS role FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>? LIMIT 1')
    .bind(digest, unixNow()).first<AuthUser>();
  return row ?? null;
}

export async function authenticateAgent(env: Env, token: string): Promise<string | null> {
  const row = await env.DB.prepare('SELECT c.id AS id FROM agent_tokens t JOIN computers c ON c.id=t.computer_id WHERE t.token_hash=?')
    .bind(await sha256Hex(token)).first<{ id: string }>();
  return row?.id ?? null;
}

export async function authenticateScreenClient(env: Env, token: string): Promise<string | null> {
  const row = await env.DB.prepare('SELECT c.id AS id FROM screen_tokens t JOIN computers c ON c.id=t.computer_id WHERE t.token_hash=?')
    .bind(await sha256Hex(token)).first<{ id: string }>();
  return row?.id ?? null;
}

export async function authenticateStudent(env: Env, token: string): Promise<StudentIdentity | null> {
  const row = await env.DB.prepare('SELECT c.id AS computer_id, c.hostname AS hostname FROM student_device_tokens t JOIN computers c ON c.id=t.computer_id WHERE t.token_hash=?')
    .bind(await sha256Hex(token)).first<StudentIdentity>();
  return row ?? null;
}

export function withUser(handler: UserHandler): (ctx: Ctx) => Promise<Response> {
  return async ctx => {
    const token = bearerToken(ctx.req);
    if (!token) throw unauthorized();
    const user = await authenticateUser(ctx.env, token);
    if (!user) throw unauthorized();
    return handler(ctx, user);
  };
}

export function withAgent(handler: AgentHandler): (ctx: Ctx) => Promise<Response> {
  return async ctx => {
    const token = bearerToken(ctx.req);
    if (!token) throw unauthorized();
    const computerId = await authenticateAgent(ctx.env, token);
    if (!computerId) throw unauthorized();
    return handler(ctx, { computer_id: computerId });
  };
}

export function withScreenClient(handler: ScreenHandler): (ctx: Ctx) => Promise<Response> {
  return async ctx => {
    const token = bearerToken(ctx.req);
    if (!token) throw unauthorized();
    const computerId = await authenticateScreenClient(ctx.env, token);
    if (!computerId) throw unauthorized();
    return handler(ctx, { computer_id: computerId });
  };
}

export function withStudent(handler: StudentHandler): (ctx: Ctx) => Promise<Response> {
  return async ctx => {
    const token = bearerToken(ctx.req);
    if (!token) throw unauthorized();
    const student = await authenticateStudent(ctx.env, token);
    if (!student) throw unauthorized();
    return handler(ctx, student);
  };
}

export { charLength };
