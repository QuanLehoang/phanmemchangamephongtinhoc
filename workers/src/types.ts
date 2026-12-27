export interface Env {
  DB: D1Database;
  CORS_ORIGINS?: string;
}

export type Role = 'admin' | 'teacher';

export interface AuthUser {
  id: string;
  username: string;
  role: Role;
}

export interface AgentIdentity {
  computer_id: string;
}

export interface ScreenIdentity {
  computer_id: string;
}

export interface StudentIdentity {
  computer_id: string;
  hostname: string;
}

export type Handler = (ctx: Ctx) => Promise<Response>;

export type Ctx = {
  req: Request;
  env: Env;
  url: URL;
  params: Record<string, string>;
};

export type UserHandler = (ctx: Ctx, user: AuthUser) => Promise<Response>;
export type AgentHandler = (ctx: Ctx, agent: AgentIdentity) => Promise<Response>;
export type ScreenHandler = (ctx: Ctx, client: ScreenIdentity) => Promise<Response>;
export type StudentHandler = (ctx: Ctx, student: StudentIdentity) => Promise<Response>;
