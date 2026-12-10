import { Module } from '@nestjs/common';
import { ModelSyncController } from './model-sync.controller';
import { ModelSyncAgentController } from './model-sync-agent.controller';
import { ModelSyncService } from './model-sync.service';

@Module({
  controllers: [ModelSyncController, ModelSyncAgentController],
  providers: [ModelSyncService],
})
export class ModelSyncModule {}
