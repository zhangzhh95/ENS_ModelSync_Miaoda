import { Controller, Get, Render, Req, Res } from '@nestjs/common';
import { NeedLogin } from '@lark-apaas/fullstack-nestjs-core';
import { existsSync } from 'fs';
import { join } from 'path';
import type { Request } from 'express';
import type { Response } from 'express';

@Controller()
@NeedLogin()
export class ViewController {
  @Get('desktop_logo.png')
  logo(@Res() res: Response) {
    const candidates = [
      join(__dirname, '..', '..', 'assets', 'desktop_logo.png'),
      join(process.cwd(), 'assets', 'desktop_logo.png'),
      join(process.cwd(), 'dist', 'server', 'assets', 'desktop_logo.png'),
      join(process.cwd(), 'server', 'assets', 'desktop_logo.png'),
      join(process.cwd(), 'dist', 'client', 'desktop_logo.png'),
      join(process.cwd(), 'client', 'public', 'desktop_logo.png'),
      join(process.cwd(), 'client', 'src', 'assets', 'desktop_logo.png'),
    ];
    const file = candidates.find((item) => existsSync(item));
    if (!file) return res.status(404).send('desktop_logo.png not found');
    return res.type('png').sendFile(file);
  }

  @Get(['/', '*'])
  @Render('index')
  async render(@Req() req: Request): Promise<{ __platform__: string }>  {
    const userContext = (req as any).userContext ?? {};
    const platformData = {
      ...(req.__platform_data__ ?? {}),
      serverUserContext: userContext,
    };
    return {
      __platform__: JSON.stringify(platformData),
    };
  }
}
