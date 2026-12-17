'use strict';

// 예약 데이터 저장소.
//  - DATABASE_URL 환경변수가 있으면 Postgres에 저장 (Render 같은 호스팅용: 서버가 재시작돼도 유지)
//  - 없으면 data/db.json 파일에 저장 (노트북에서 실행할 때)
// 전체 상태({ reservations, logs })를 통째로 읽고 쓴다. 서버는 한 대만 실행해야 한다.

const fs = require('node:fs');
const path = require('node:path');

const EMPTY_STATE = () => ({ reservations: [], logs: [] });

function normalize(state) {
  return {
    reservations: Array.isArray(state && state.reservations) ? state.reservations : [],
    logs: Array.isArray(state && state.logs) ? state.logs : [],
  };
}

function createFileStorage(dataDir) {
  const file = path.join(dataDir, 'db.json');
  return {
    description: `파일 ${file}`,
    async load() {
      fs.mkdirSync(dataDir, { recursive: true });
      if (!fs.existsSync(file)) return EMPTY_STATE();
      try {
        return normalize(JSON.parse(fs.readFileSync(file, 'utf8')));
      } catch (err) {
        console.error(`\n[오류] ${file} 파일을 읽을 수 없습니다. 파일이 손상되었을 수 있습니다.`);
        console.error('       파일을 백업한 뒤 지우거나 고친 다음 다시 실행해 주세요.\n');
        throw err;
      }
    },
    async save(state) {
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
      fs.renameSync(tmp, file);
    },
  };
}

function createPostgresStorage(connectionString) {
  let Pool;
  try {
    ({ Pool } = require('pg'));
  } catch {
    throw new Error('DATABASE_URL을 쓰려면 먼저 이 폴더에서 `npm install`을 실행해 주세요.');
  }
  // Render 내부 주소(dpg-...)는 암호화 없이, 외부 주소(...render.com)나 DATABASE_SSL=true면 SSL로 접속
  const useSsl = process.env.DATABASE_SSL === 'true' || /\.render\.com/.test(connectionString);
  const pool = new Pool({ connectionString, ssl: useSsl ? { rejectUnauthorized: false } : false, max: 3 });
  pool.on('error', (err) => console.error('[DB] 연결 오류:', err.message));

  return {
    description: 'Postgres (DATABASE_URL)',
    async load() {
      await pool.query(
        'CREATE TABLE IF NOT EXISTS app_state (id INT PRIMARY KEY, data JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())',
      );
      const { rows } = await pool.query('SELECT data FROM app_state WHERE id = 1');
      return rows.length ? normalize(rows[0].data) : EMPTY_STATE();
    },
    async save(state) {
      await pool.query(
        `INSERT INTO app_state (id, data, updated_at) VALUES (1, $1::jsonb, now())
         ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
        [JSON.stringify(state)],
      );
    },
  };
}

function createStorage({ dataDir }) {
  const url = process.env.DATABASE_URL;
  return url ? createPostgresStorage(url) : createFileStorage(dataDir);
}

module.exports = { createStorage };
