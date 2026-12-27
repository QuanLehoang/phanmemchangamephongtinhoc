export class ApiError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

export const badRequest = (message: string) => new ApiError(400, message);
export const unauthorized = () => new ApiError(401, 'Tên đăng nhập hoặc mật khẩu không đúng, hoặc phiên đã hết hạn');
export const forbidden = () => new ApiError(403, 'Tài khoản giáo viên không có quyền thực hiện thao tác này');
export const notFound = () => new ApiError(404, 'Không tìm thấy dữ liệu');
export const conflict = (message: string) => new ApiError(409, message);

export function json(data: unknown, status = 200, headers?: HeadersInit): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
  });
}

export function noContent(): Response {
  return new Response(null, { status: 204 });
}

export async function readJson<T>(req: Request): Promise<T> {
  try {
    const value = (await req.json()) as T;
    if (value === null || typeof value !== 'object') throw new Error('not an object');
    return value;
  } catch {
    throw badRequest('Dữ liệu gửi lên không phải JSON hợp lệ');
  }
}

export function bearerToken(req: Request): string | null {
  const header = req.headers.get('authorization');
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice('Bearer '.length).trim();
  return token.length > 0 ? token : null;
}

export function isUniqueError(error: unknown, target: string): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes(`UNIQUE constraint failed: ${target}`);
}
