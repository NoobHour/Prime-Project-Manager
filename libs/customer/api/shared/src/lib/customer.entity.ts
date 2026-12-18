import { Column, Entity } from 'typeorm';
import { BaseEntity } from '@mgmt/shared/api/foundation';

// Persistent customer fields retain the original API names.
@Entity('customer')
export class Customer extends BaseEntity {
  @Column({ unique: true }) slug: string;
  @Column({ default: '' }) name: string;
  @Column({ default: '' }) email: string;
  @Column({ default: '' }) body: string;
  @Column({ default: '' }) authorId: string;
  @Column({ type: 'simple-json', default: '[]' }) jobList: string[];
  @Column({ type: 'simple-json', default: '[]' }) calendar: string[];
  @Column({ default: '' }) phone: string;
  @Column({ default: '' }) address: string;
  @Column({ default: '' }) avatar: string;
  // The lifecycle migration gives lane its foreign key. Archival is separate, so restoring keeps the stage.
  @Column({ default: 'active' }) lane: 'lead' | 'active' | 'complete';
  @Column({ default: false }) isArchived: boolean;
  @Column({ type: 'simple-json', default: '[]' }) cstmrFilesShortL: string[];
}
