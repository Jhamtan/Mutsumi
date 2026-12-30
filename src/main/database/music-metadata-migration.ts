/**
 * Forward-only metadata columns for music tables created by older builds.
 *
 * SQLite cannot add constraints in place, so the nullable columns are appended with
 * ALTER TABLE. Existing rows receive fallback copies of their display title so the UI
 * never shows an empty label, while the raw title remains available for manual review.
 */
import { DataType } from 'sequelize-typescript'
import type { Sequelize } from 'sequelize-typescript'

export async function migrateMusicMetadataColumns(database: Sequelize): Promise<void> {
  const queryInterface = database.getQueryInterface()
  const tables = await queryInterface.showAllTables()
  if (!tables.map(String).includes('music_tracks')) return
  const columns = await queryInterface.describeTable('music_tracks')
  const additions: Array<[string, 'TEXT' | 'STRING']> = [
    ['raw_title', 'TEXT'],
    ['original_title', 'TEXT'],
    ['translated_title', 'TEXT'],
    ['metadata_source', 'STRING']
  ]
  for (const [name, type] of additions) {
    if (columns[name]) continue
    await queryInterface.addColumn('music_tracks', name, {
      type: type === 'TEXT' ? DataType.TEXT : DataType.STRING,
      allowNull: true
    })
  }
  await database.query('UPDATE music_tracks SET raw_title = title WHERE raw_title IS NULL')
  await database.query(
    'UPDATE music_tracks SET original_title = title, translated_title = title WHERE original_title IS NULL AND translated_title IS NULL'
  )
  await database.query(
    "UPDATE music_tracks SET metadata_source = 'fallback' WHERE metadata_source IS NULL AND source = 'bilibili'"
  )
}
