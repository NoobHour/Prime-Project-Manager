import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { BaseService } from '@mgmt/shared/api/foundation';
import { EntityManager, In, Repository } from 'typeorm';
import { FileContent } from './file-content.entity';
import { FileSys } from './filesys.entity';

@Injectable()
export class FileSysService extends BaseService<FileSys> {
  /** Accepts repository; initializes FileSysService and its dependencies. */
  constructor(
    @InjectRepository(FileSys)
    repository: Repository<FileSys>,
  ) {
    super();
    this.repository = repository;
  }
  /** Accepts a transaction, metadata and bytes; returns the saved metadata with its content written alongside it. */
  async store(manager: EntityManager, fields: Partial<FileSys>, content: Buffer) {
    const files = manager.getRepository(FileSys);
    const row = await files.save(files.create(fields));
    await manager.getRepository(FileContent).insert({ fileId: row.id, content });
    return row;
  }
  /** Accepts file IDs; returns the available bytes keyed by ID. */
  async contents(ids: string[]) {
    const rows = await this.repository.manager
      .getRepository(FileContent)
      .findBy({ fileId: In(ids) });
    return new Map(rows.map((row) => [row.fileId, Buffer.from(row.content)]));
  }
  /** Accepts a transaction and file ID; deletes metadata and bytes together. */
  async remove(manager: EntityManager, id: string) {
    await manager.getRepository(FileContent).delete({ fileId: id });
    await manager.getRepository(FileSys).delete({ id });
  }
}
