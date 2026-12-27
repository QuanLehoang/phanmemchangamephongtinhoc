import blocklistJson from '../../deploy/windows/game-blocklist.json';

export interface GameBlocklistEntry {
  id: string;
  name: string;
  applications: string[];
  executable_names: string[];
  installer_names: string[];
}

const blocklist = blocklistJson as { version: number; games: GameBlocklistEntry[] };

/** Same catalog as `sac_core::game_blocklist()` (embedded from deploy/windows/game-blocklist.json). */
export function gameBlocklist(): GameBlocklistEntry[] {
  return blocklist.games;
}

export function matchGameApplication(name: string): GameBlocklistEntry | undefined {
  const target = name.trim();
  return blocklist.games.find(game => game.applications.some(alias => alias.toLowerCase() === target.toLowerCase()));
}

export function matchGameFile(fileName: string): GameBlocklistEntry | undefined {
  const leaf = fileName.split(/[\\/]/).pop()?.trim() ?? '';
  const lower = leaf.toLowerCase();
  return blocklist.games.find(game =>
    [...game.executable_names, ...game.installer_names].some(blocked => blocked.toLowerCase() === lower));
}

const KNOWN_TERMS = [
  'roblox', 'minecraft', 'steam', 'epic games', 'fortnite', 'riot client',
  'league of legends', 'valorant', 'battle.net', 'blizzard', 'hoyoplay',
  'genshin impact', 'honkai', 'zenless zone zero', 'wuthering waves', 'ea app',
  'apex legends', 'ubisoft connect', 'rockstar games launcher', 'pubg',
  'fall guys', 'elden ring', 'garena', 'vnggames', 'vng games', 'crossfire', 'tencent games',
  'game launcher',
];

const KNOWN_PUBLISHERS = [
  'valve', 'roblox corporation', 'mojang', 'riot games', 'epic games',
  'blizzard entertainment', 'hoyoverse', 'mihoyo', 'kuro games', 'electronic arts',
  'ubisoft', 'rockstar games', 'krafton', 'garena', 'vng games', 'tencent games',
  'nexon', 'bandai namco', 'square enix', 'capcom', 'sega', 'konami',
];

/** Mirrors `sac_core::classify_installed_game`. */
export function classifyInstalledGame(name: string, publisher: string | null): [string, string] | null {
  const known = matchGameApplication(name);
  if (known) return [known.id, known.name];
  const lowerName = name.trim().toLowerCase();
  const lowerPublisher = (publisher ?? '').trim().toLowerCase();
  const knownTerm = KNOWN_TERMS.some(term => lowerName.includes(term));
  const knownPublisher = KNOWN_PUBLISHERS.some(vendor => lowerPublisher.includes(vendor));
  return knownTerm || knownPublisher ? ['unclassified', 'Game/launcher cần phân loại'] : null;
}
