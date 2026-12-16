import { MigrationInterface, QueryRunner } from 'typeorm';

/** Moves attachment bytes out of file metadata, preserving every byte, identity and version. */
export class FileContent1792600000000 implements MigrationInterface {
  name = 'FileContent1792600000000';
  /** Accepts a transactional runner; moves and verifies one file at a time, then drops the emptied column. */
  async up(runner: QueryRunner) {
    await runner.query('CREATE TABLE IF NOT EXISTS "file_content" ("fileId" text PRIMARY KEY NOT NULL, "content" blob NOT NULL)');
    const columns: { name: string }[] = await runner.query('PRAGMA table_info(filesys)');
    if (!columns.some((column) => column.name === 'content')) return;
    const files: { id: string }[] = await runner.query('SELECT id FROM filesys WHERE content IS NOT NULL');
    for (const { id } of files) {
      await runner.query('INSERT INTO file_content(fileId,content) SELECT id,content FROM filesys WHERE id=?', [id]);
      const [copy] = await runner.query('SELECT c.content IS f.content AS identical FROM filesys f JOIN file_content c ON c.fileId=f.id WHERE f.id=?', [id]);
      if (!copy?.identical) throw new Error('File content verification failed; the upgrade was rolled back.');
      // Clearing each original lets the next copy reuse its pages, so neither extra space nor VACUUM (which overflows Docker's small /tmp) is needed.
      await runner.query('UPDATE filesys SET content=NULL WHERE id=?', [id]);
    }
    // TypeORM's dropColumn would rebuild the table and change its column order.
    await runner.query('ALTER TABLE filesys DROP COLUMN content');
  }
  /** Accepts a rollback runner; refuses to rebuild the old layout and directs recovery to the automatic backup. */
  async down(_runner: QueryRunner) {
    throw new Error('Restore a verified backup to roll back file content storage.');
  }
}
