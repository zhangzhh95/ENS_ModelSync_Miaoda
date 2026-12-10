import { APP_FILTER } from '@nestjs/core';
import { Module } from '@nestjs/common';
import { PlatformModule } from '@lark-apaas/fullstack-nestjs-core';

import { GlobalExceptionFilter } from './common/filters/exception.filter';
import { ViewModule } from './modules/view/view.module';
import { ModelSyncModule } from './modules/model-sync/model-sync.module';

@Module({
  imports: [
    // 平台 Module，提供平台能力
    PlatformModule.forRoot({
      csrfRoutes: [
        '/api/model-sync/users',
        '/api/model-sync/users/(.*)',
        '/api/model-sync/config',
        '/api/model-sync/projects',
        '/api/model-sync/systems',
        '/api/model-sync/subsystems',
        '/api/model-sync/project-members',
        '/api/model-sync/numbers/allocate',
        '/api/model-sync/numbers/export',
        '/api/model-sync/uploads/precheck',
        '/api/model-sync/uploads/submit',
      ],
    }),
    // ====== @route-section: business-modules START ======
    // Place all business modules here.Do NOT add fallback modules here.
    ModelSyncModule,
    // ====== @route-section: business-modules END ======

    // ⚠️ @route-order: last
    // ViewModule is the fallback route module, must be registered last.
    ViewModule,
  ],
  providers: [
    {
      provide: APP_FILTER,
      useClass: GlobalExceptionFilter,
    },
  ],
})
export class AppModule {}
