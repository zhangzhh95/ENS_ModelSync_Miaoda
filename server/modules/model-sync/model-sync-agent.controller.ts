import { Body, Controller, Get, NotFoundException, Param, Post, Req, Res } from '@nestjs/common';
import type { Request } from 'express';
import type { Response } from 'express';
import { existsSync } from 'fs';
import { join } from 'path';
import { ModelSyncService } from './model-sync.service';
import type { AgentCompleteDto } from './model-sync.types';

@Controller('api/model-sync/agent')
export class ModelSyncAgentController {
  constructor(private readonly service: ModelSyncService) {}

  @Get('download')
  download(@Res() res: Response) {
    const candidates = [
      join(process.cwd(), 'dist', 'server', 'assets', 'ENSModelSyncAgentSetup.exe'),
      join(process.cwd(), 'server', 'assets', 'ENSModelSyncAgentSetup.exe'),
    ];
    const filePath = candidates.find((candidate) => existsSync(candidate));
    if (!filePath) throw new NotFoundException('Agent 安装包尚未随应用发布');
    return res.download(filePath, 'ENSModelSyncAgentSetup.exe');
  }

  @Post('heartbeat')
  heartbeat(@Req() req: Request, @Body() body: { agentId: string; ownerUserId?: string | null; ownerName?: string | null; lastAction: string; lastError?: string | null }) {
    return this.service.agentHeartbeat(req, body);
  }

  @Post('claim')
  claim(@Req() req: Request, @Body() body: { agentId: string; ownerUserId?: string | null; capabilities?: string[] }) {
    return this.service.agentClaim(req, body.agentId, body.ownerUserId, body.capabilities || []);
  }

  @Post('uploads/:batchUid/complete')
  complete(@Req() req: Request, @Param('batchUid') batchUid: string, @Body() body: AgentCompleteDto) {
    return this.service.agentComplete(req, batchUid, body);
  }

  @Post('exports/:jobUid/target')
  setExportTarget(@Req() req: Request, @Param('jobUid') jobUid: string, @Body() body: any) {
    return this.service.agentSetExportTarget(req, jobUid, body);
  }

  @Post('exports/:jobUid/complete')
  completeExport(@Req() req: Request, @Param('jobUid') jobUid: string, @Body() body: any) {
    return this.service.agentCompleteExport(req, jobUid, body);
  }
}
