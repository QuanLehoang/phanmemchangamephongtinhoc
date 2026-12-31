import blocklistJson from '../../deploy/windows/game-blocklist.json';

interface GameBlocklistEntry {
  id: string;
  name: string;
  applications: string[];
  executable_names: string[];
  installer_names: string[];
  /** SHA-256 hex của tệp game cài đặt/chạy — bằng chứng mạnh nhất (v2). */
  sha256?: string[];
  /** Glob đường dẫn cài đặt, ví dụ `*\Roblox\Versions\*` (v2). */
  paths?: string[];
  /** Chủ thể chữ ký số của nhà phát hành (v2). */
  signers?: string[];
  /** Tên tiến trình đang chạy (v2). */
  process_names?: string[];
}

const blocklist = blocklistJson as { version: number; games: GameBlocklistEntry[] };

/** Same catalog as `sac_core::game_blocklist()` (embedded from deploy/windows/game-blocklist.json). */
export function builtinGames(): GameBlocklistEntry[] {
  return blocklist.games;
}

/** Mức độ tin cậy của kết quả khớp — chỉ các mức mạnh (trừ `name`) được tự động chặn. */
export type MatchStrength = 'hash' | 'signer' | 'path' | 'process' | 'installer_name' | 'name';

export interface GameFileEvidence {
  fileName?: string | null;
  filePath?: string | null;
  sha256?: string | null;
  signer?: string | null;
  processName?: string | null;
}

export interface GameMatch {
  game: GameBlocklistEntry;
  strength: MatchStrength;
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern.toLowerCase().replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`);
}

export function matchGameApplication(name: string): GameBlocklistEntry | undefined {
  const target = name.trim();
  return blocklist.games.find(game => game.applications.some(alias => alias.toLowerCase() === target.toLowerCase()));
}

export function matchGameFile(fileName: string): GameBlocklistEntry | undefined {
  const lower = fileName.trim().toLowerCase();
  return blocklist.games.find(game =>
    [...game.executable_names, ...game.installer_names].some(blocked => blocked.toLowerCase() === lower));
}

/**
 * Khớp tệp/tiến trình với danh mục game theo 5 lớp bằng chứng, mạnh đến yếu:
 * hash → chữ ký số + tên → đường dẫn → tên tiến trình → tên file (yếu, chỉ cảnh báo).
 * Trả về undefined nếu không khớp; `strength` quyết định hành động (chặn hay chỉ báo).
 */
export function matchGameEvidence(evidence: GameFileEvidence): GameMatch | undefined {
  const sha = (evidence.sha256 ?? '').trim().toLowerCase();
  const signer = (evidence.signer ?? '').trim().toLowerCase();
  const path = (evidence.filePath ?? '').trim().toLowerCase().replaceAll('/', '\\');
  // Tên tiến trình là bằng chứng riêng — KHÔNG fallback theo tên file (spec: chặn theo
  // tên tiến trình thật, tránh báo nhầm khi đang chơi game).
  const process = (evidence.processName ?? '').trim().toLowerCase();
  const file = (evidence.fileName ?? '').trim().toLowerCase();

  for (const game of blocklist.games) {
    if (sha && (game.sha256 ?? []).some(h => h.trim().toLowerCase() === sha)) {
      return { game, strength: 'hash' };
    }
  }
  for (const game of blocklist.games) {
    const signerHit = signer && (game.signers ?? []).some(s => s.trim().toLowerCase() === signer);
    const nameHit = file && [...game.executable_names, ...game.installer_names].some(n => n.toLowerCase() === file);
    if (signerHit && nameHit) return { game, strength: 'signer' };
  }
  for (const game of blocklist.games) {
    if (path && (game.paths ?? []).some(pattern => globToRegExp(pattern).test(path))) {
      return { game, strength: 'path' };
    }
  }
  for (const game of blocklist.games) {
    if (process && (game.process_names ?? [...game.executable_names]).some(n => n.toLowerCase() === process)) {
      return { game, strength: 'process' };
    }
  }
  for (const game of blocklist.games) {
    if (file && game.installer_names.some(n => n.toLowerCase() === file)) {
      return { game, strength: 'installer_name' };
    }
  }
  for (const game of blocklist.games) {
    if (file && game.executable_names.some(n => n.toLowerCase() === file)) {
      return { game, strength: 'name' };
    }
  }
  return undefined;
}

/**
 * Chỉ bằng chứng mạnh (hash/chữ ký/đường dẫn/tiến trình) hoặc file cài đặt mới tự động chặn.
 * Khớp tên file thực thi alone → cảnh báo để admin duyệt, tránh báo nhầm khi đang chơi game
 * (lỗi test Roblox trước đây: file game đang chạy bị coi là file tải về và bị xóa).
 */
export function shouldAutoBlock(strength: MatchStrength): boolean {
  return strength !== 'name';
}

export function classifyInstalledGame(name: string, publisher: string | null): [string, string] | null {
  const known = matchGameApplication(name);
  if (known) return [known.id, known.name];
  const lowerName = name.trim().toLowerCase();
  for (const game of blocklist.games) {
    if (game.executable_names.some(n => n.replace(/\.exe$/i, '').toLowerCase() === lowerName)) return [game.id, game.name];
    if (game.process_names?.some(n => n.replace(/\.exe$/i, '').toLowerCase() === lowerName)) return [game.id, game.name];
    if (game.signers?.some(s => publisher && s.toLowerCase() === publisher.trim().toLowerCase())
      && game.applications.some(alias => lowerName.includes(alias.toLowerCase()))) return [game.id, game.name];
  }
  return null;
}
