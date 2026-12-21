#!/usr/bin/env node
// Executor de migrations SQL versionadas (zero dependências externas além de config/database.js)
const fs = require('fs');
const path = require('path');
const { loadEnv } = require('../utils/loadEnv');

loadEnv();

const MIGRATIONS_DIR = path.join(__dirname, '../migrations');

async function runMigrations({ sql, withTransaction }) {
  await sql`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version VARCHAR(255) PRIMARY KEY,
      applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `;

  const appliedResult = await sql`SELECT version FROM schema_migrations ORDER BY version ASC`;
  const applied = new Set(appliedResult.rows.map((row) => row.version));

  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b));

  let appliedCount = 0;

  for (const file of files) {
    if (applied.has(file)) {
      console.log(`⏭️  Já aplicada: ${file}`);
      continue;
    }

    const migrationSql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
    console.log(`🚀 Aplicando migration: ${file}...`);

    await withTransaction(async (txSql) => {
      await txSql.query(migrationSql);
      await txSql`
        INSERT INTO schema_migrations (version)
        VALUES (${file})
      `;
    });

    appliedCount += 1;
    console.log(`✅ Migration aplicada: ${file}`);
  }

  console.log(`\n📦 Concluído. ${appliedCount} migration(s) nova(s) aplicada(s), ${applied.size} já existente(s).`);
  return { appliedCount, skippedCount: applied.size };
}

if (require.main === module) {
  const { sql, withTransaction } = require('../config/database');
  runMigrations({ sql, withTransaction })
    .then(() => process.exit(0))
    .catch((error) => {
      console.error('❌ Falha ao executar migrations:', error.message);
      process.exit(1);
    });
}

module.exports = { runMigrations };
