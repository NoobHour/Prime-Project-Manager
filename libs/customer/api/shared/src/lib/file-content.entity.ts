import { Column, Entity, PrimaryColumn } from 'typeorm';

// Bytes live apart from metadata so listing, tagging and renaming never read or rewrite an attachment.
@Entity('file_content')
export class FileContent {
  @PrimaryColumn({ type: 'text' }) fileId: string;
  @Column({ type: 'blob' }) content: Buffer;
}
