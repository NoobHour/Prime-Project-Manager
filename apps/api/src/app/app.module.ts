import { PlanningFields1790700000000 } from '@mgmt/shared/api/config/src/lib/migrations/planning-fields';
import { FileContent1792600000000 } from '@mgmt/shared/api/config/src/lib/migrations/file-content';
import { ForeignKeys1793000000000 } from '@mgmt/shared/api/config/src/lib/migrations/foreign-keys';
import { LifecycleLanes1797500000000 } from '@mgmt/shared/api/config/src/lib/migrations/lifecycle-lanes';
import { WorkspaceWorkflows1792200000000 } from '@mgmt/shared/api/config/src/lib/migrations/workspace-workflows';
import { JobCalendar1790800000000 } from '@mgmt/shared/api/config/src/lib/migrations/job-calendar';
import { JobDiscussionsFileTags1790900000000 } from '@mgmt/shared/api/config/src/lib/migrations/job-discussions-file-tags';
import { Module } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { isolateTransactions } from '@mgmt/shared/api/config/src/lib/sqlite-transactions';
import { TypeOrmModule } from '@nestjs/typeorm';
import { UserApiHandlersModule } from '@mgmt/user/api/handlers';
import { CustomerApiHandlersModule } from '@mgmt/customer/api/handlers';
import { User } from '@mgmt/user/api/shared';
import {
  Customer,
  Job,
  Calendar,
  Comment,
  FileSys,
  FileContent,
  Upload,
} from '@mgmt/customer/api/shared';
import {
  runtime,
  configureDatabase,
} from '@mgmt/shared/api/config/src/lib/runtime';
import { connectDatabase, prepareDatabase } from '@mgmt/shared/api/config/src/lib/prepare-database';
// Schema initialization is permitted only for a new database, never for an existing one.
@Module({
  imports: [
    TypeOrmModule.forRootAsync({
      /** Accepts no input; inspects and backs up the closed database before returning its connection options. */
      useFactory: async () => {
        const { isNew } = await prepareDatabase(runtime.database);
        return {
          type: 'better-sqlite3' as const,
          database: runtime.database,
          prepareDatabase: configureDatabase,
          migrations: [PlanningFields1790700000000, JobCalendar1790800000000, JobDiscussionsFileTags1790900000000, WorkspaceWorkflows1792200000000, FileContent1792600000000, ForeignKeys1793000000000, LifecycleLanes1797500000000],
          entities: [User, Customer, Job, Calendar, Comment, FileSys, FileContent, Upload],
          synchronize: isNew,
          // A failed migration cannot succeed on retry; report it at once.
          retryAttempts: 0,
        };
      },
      /** Accepts connection options; returns a data source whose transactions exclude other requests. */
      dataSourceFactory: async (options) => connectDatabase(isolateTransactions(new DataSource(options))),
    }),
    UserApiHandlersModule,
    CustomerApiHandlersModule,
  ],
})
export class AppModule {}
