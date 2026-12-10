import { Body, Controller, Get, Param, Post, Put, Query, Req } from '@nestjs/common';
import { NeedLogin } from '@lark-apaas/fullstack-nestjs-core';
import type { Request } from 'express';
import { ModelSyncService } from './model-sync.service';
import type { UploadSubmitDto } from './model-sync.types';

@Controller('api/model-sync')
@NeedLogin()
export class ModelSyncController {
  constructor(private readonly service: ModelSyncService) {}

  @Get('bootstrap')
  bootstrap(@Req() req: Request) {
    return this.service.bootstrap(req);
  }

  @Get('dashboard')
  dashboard(@Req() req: Request) {
    return this.service.dashboard(req);
  }

  @Put('users/:id/role')
  setUserRole(@Req() req: Request, @Param('id') id: string, @Body() body: { role: string; enabled?: boolean }) {
    return this.service.setUserRole(req, id, body);
  }

  @Post('users')
  saveUser(@Req() req: Request, @Body() body: any) {
    return this.service.saveUser(req, body);
  }

  @Post('users/batch')
  saveUsers(@Req() req: Request, @Body() body: { users: any[]; role: string; projectIds: string[] }) {
    return this.service.saveUsers(req, body);
  }

  @Post('users/:id/delete')
  deleteUser(@Req() req: Request, @Param('id') id: string) {
    return this.service.deleteUser(req, id);
  }

  @Post('users/:id/transfer')
  transferUserData(@Req() req: Request, @Param('id') id: string, @Body() body: { targetUserId: string }) {
    return this.service.transferUserData(req, id, body.targetUserId);
  }

  @Put('users/:id/projects')
  setUserProjects(@Req() req: Request, @Param('id') id: string, @Body() body: { projectIds: string[] }) {
    return this.service.setUserProjects(req, id, body.projectIds || []);
  }

  @Post('config')
  setConfig(@Req() req: Request, @Body() body: { key: string; value: string }) {
    return this.service.setConfig(req, body.key, body.value);
  }

  @Post('projects')
  saveProject(@Req() req: Request, @Body() body: any) {
    return this.service.saveProject(req, body);
  }

  @Put('projects/:id/active')
  setProjectActive(@Req() req: Request, @Param('id') id: string, @Body() body: { isActive: boolean }) {
    return this.service.setProjectActive(req, id, body.isActive);
  }

  @Post('projects/:id/delete')
  deleteProject(@Req() req: Request, @Param('id') id: string) {
    return this.service.deleteProject(req, id);
  }

  @Post('systems')
  saveSystem(@Req() req: Request, @Body() body: any) {
    return this.service.saveSystem(req, body);
  }

  @Post('subsystems')
  saveSubsystem(@Req() req: Request, @Body() body: any) {
    return this.service.saveSubsystem(req, body);
  }

  @Post('subsystems/:id/delete')
  deleteSubsystem(@Req() req: Request, @Param('id') id: string) {
    return this.service.deleteSubsystem(req, id);
  }

  @Put('subsystem-uploaders')
  setSubsystemUploaders(@Req() req: Request, @Body() body: { systemId: string; subsystemId?: string | null; userIds: string[] }) {
    return this.service.setSubsystemUploaders(req, body.systemId, body.subsystemId, body.userIds || []);
  }

  @Post('project-members')
  setProjectMembers(@Req() req: Request, @Body() body: { projectId: string; userIds: string[] }) {
    return this.service.setProjectMembers(req, body.projectId, body.userIds || []);
  }

  @Post('numbers/allocate')
  allocateNumbers(@Req() req: Request, @Body() body: any) {
    return this.service.allocateNumbers(req, body);
  }

  @Get('numbers/history')
  numberHistory(@Req() req: Request, @Query() query: any) {
    return this.service.numberHistory(req, query);
  }

  @Post('numbers/export')
  exportNumberHistory(@Req() req: Request, @Body() body: any) {
    return this.service.exportNumberHistory(req, body);
  }

  @Get('model-management')
  modelManage(@Req() req: Request, @Query() query: any) {
    return this.service.modelManage(req, query);
  }

  @Post('model-management/components')
  createModelManageComponent(@Req() req: Request, @Body() body: any) {
    return this.service.createModelManageComponent(req, body);
  }

  @Put('model-management/components/:id')
  updateModelManageComponent(@Req() req: Request, @Param('id') id: string, @Body() body: any) {
    return this.service.updateModelManageComponent(req, id, body);
  }

  @Post('model-management/components/:id/delete')
  deleteModelManageComponent(@Req() req: Request, @Param('id') id: string) {
    return this.service.deleteModelManageComponent(req, id);
  }

  @Post('model-management/records')
  createModelManageRecord(@Req() req: Request, @Body() body: any) {
    return this.service.createModelManageRecord(req, body);
  }

  @Post('model-management/references')
  createModelManageReference(@Req() req: Request, @Body() body: any) {
    return this.service.createModelManageReference(req, body);
  }

  @Put('model-management/masters/:id')
  updateModelManageMaster(@Req() req: Request, @Param('id') id: string, @Body() body: any) {
    return this.service.updateModelManageMaster(req, id, body);
  }

  @Put('model-management/nodes/move')
  moveModelManageNodes(@Req() req: Request, @Body() body: any) {
    return this.service.moveModelManageNodes(req, body);
  }

  @Put('model-management/nodes/:id/move')
  moveModelManageNode(@Req() req: Request, @Param('id') id: string, @Body() body: any) {
    return this.service.moveModelManageNode(req, id, body);
  }

  @Post('model-management/nodes/:id/delete')
  deleteModelManageNode(@Req() req: Request, @Param('id') id: string) {
    return this.service.deleteModelManageNode(req, id);
  }

  @Post('uploads/precheck')
  precheckUpload(@Req() req: Request, @Body() body: UploadSubmitDto) {
    return this.service.precheckUpload(req, body);
  }

  @Post('uploads/submit')
  submitUpload(@Req() req: Request, @Body() body: UploadSubmitDto) {
    return this.service.submitUpload(req, body);
  }

  @Post('uploads/:batchUid/complete-local')
  completeLocalUpload(@Req() req: Request, @Param('batchUid') batchUid: string, @Body() body: any) {
    return this.service.completeLocalUpload(req, batchUid, body);
  }

  @Get('agent/status')
  agentStatus(@Req() req: Request) {
    return this.service.agentStatus(req);
  }

  @Post('agent/local-heartbeat')
  localAgentHeartbeat(@Req() req: Request, @Body() body: any) {
    return this.service.localAgentHeartbeat(req, body);
  }

  @Get('uploads')
  uploadHistory(@Req() req: Request, @Query() query: any) {
    return this.service.uploadHistory(req, query);
  }

  @Get('uploads/files')
  uploadFileHistory(@Req() req: Request, @Query() query: any) {
    return this.service.uploadFileHistory(req, query);
  }

  @Post('exports/model-folder')
  exportModelFolder(@Req() req: Request, @Body() body: any) {
    return this.service.submitModelFolderExport(req, body);
  }

  @Get('exports/model-folder/:jobUid')
  exportModelFolderStatus(@Req() req: Request, @Param('jobUid') jobUid: string) {
    return this.service.modelFolderExportStatus(req, jobUid);
  }

  @Post('exports/model-folder/:jobUid/target-local')
  setLocalModelFolderExportTarget(@Req() req: Request, @Param('jobUid') jobUid: string, @Body() body: any) {
    return this.service.setLocalModelFolderExportTarget(req, jobUid, body);
  }

  @Post('exports/model-folder/:jobUid/complete-local')
  completeLocalModelFolderExport(@Req() req: Request, @Param('jobUid') jobUid: string, @Body() body: any) {
    return this.service.completeLocalModelFolderExport(req, jobUid, body);
  }

  @Post('exports/project-config-to-nx')
  exportProjectConfigToNx(@Req() req: Request, @Body() body: any) {
    return this.service.submitProjectConfigToNxExport(req, body);
  }

  @Get('versions')
  versions(@Req() req: Request, @Query() query: any) {
    return this.service.versions(req, query);
  }

  @Get('operations')
  operations(@Req() req: Request) {
    return this.service.operations(req);
  }

}
