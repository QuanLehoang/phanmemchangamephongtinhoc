import { builtinGames, matchGameEvidence, shouldAutoBlock } from './games';
import type { Env } from './types';
import { nowIso } from './util';

let seedPromise: Promise<void> | null = null;

/** Idempotent equivalent of `sac_database::endpoints::seed_default_game_blocklist` (runs once per isolate). */
export async function ensureSeeded(env: Env): Promise<void> {
  if (!seedPromise) {
    seedPromise = seedAndRejectPending(env).catch(error => {
      seedPromise = null;
      throw error;
    });
  }
  await seedPromise;
}

async function seedAndRejectPending(env: Env): Promise<void> {
  const db = env.DB;
  const seeded = await db.prepare("SELECT 1 AS x FROM application_control_seeds WHERE id='game-blocklist-v1'").first();
  if (!seeded) {
    const admin = await db.prepare("SELECT id FROM users WHERE role='admin' ORDER BY CASE WHEN id='bootstrap-admin' THEN 0 ELSE 1 END LIMIT 1").first<{ id: string }>();
    if (admin) {
      const statements: D1PreparedStatement[] = [];
      for (const game of builtinGames()) {
        game.applications.forEach((appName, index) => {
          const id = `builtin-game-${game.id}-${String(index).padStart(2, '0')}`;
          statements.push(db.prepare("INSERT OR IGNORE INTO application_policies(id,name,app_name,app_version,publisher,sha256,effect,mode,scope_type,scope_value,enabled,reason,created_by) VALUES(?,?,?,NULL,NULL,NULL,'block','block','school',NULL,1,?,?)")
            .bind(id, `Chặn game mặc định: ${appName}`, appName, `Danh mục game THCSKL mặc định (${game.name})`, admin.id));
        });
      }
      statements.push(db.prepare("INSERT OR IGNORE INTO application_control_seeds(id) VALUES('game-blocklist-v1')"));
      await db.batch(statements);
    }
  }
  await autoRejectPendingGameDownloads(env);
}

async function autoRejectPendingGameDownloads(env: Env): Promise<void> {
  const db = env.DB;
  const { results } = await db.prepare("SELECT id, computer_id, file_name, sha256 FROM download_requests WHERE status='pending'")
    .all<{ id: string; computer_id: string; file_name: string; sha256: string }>();
  for (const row of results) {
    // Đồng bộ logic với recordDownload: chỉ bằng chứng mạnh/file cài đặt mới tự từ chối.
    const match = matchGameEvidence({ fileName: row.file_name, sha256: row.sha256 });
    if (!match || !shouldAutoBlock(match.strength)) continue;
    const game = match.game;
    const reason = `Tự động từ chối theo danh sách game: ${game.name}.`;
    const update = await db.prepare("UPDATE download_requests SET status='rejected',reviewed_at=?,scan_detail=CASE WHEN scan_detail IS NULL OR trim(scan_detail)='' THEN ? ELSE scan_detail || ' ' || ? END WHERE id=? AND status='pending'")
      .bind(nowIso(), reason, reason, row.id).run();
    if ((update.meta?.changes ?? 0) > 0) {
      await db.batch([
        db.prepare("INSERT INTO activity_log(actor,action,subject,result) VALUES('system','game_download_auto_rejected',?,'success')").bind(row.file_name),
        db.prepare("INSERT OR IGNORE INTO device_events(computer_id,event_type,severity,summary,details,dedupe_key) VALUES(?,'game_file_auto_blocked','warning',?,?,?)")
          .bind(row.computer_id, `Đã tự động chặn file game ${game.name}`, `${row.file_name} · SHA-256 ${row.sha256}`, `game-file:${row.sha256.toLowerCase()}`),
      ]);
    }
  }
}
