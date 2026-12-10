import path from 'path';
import { defineConfig } from '@lark-apaas/fullstack-vite-preset';

const appId = 'app_4kdhcp0vhyv59';
const isServeMode = process.env.NODE_ENV !== 'production' && !process.argv.includes('build');

if (isServeMode) {
  process.env.CLIENT_BASE_PATH ||= `/app/${appId}`;
  process.env.CLIENT_DEV_PORT ||= process.env.PORT || '8080';
  process.env.MIAODA_APP_ARCH_TYPE ||= '0';
  process.env.MIAODA_APP_ID ||= appId;
  process.env.MIAODA_APP_TYPE ||= '3';
  process.env.MIAODA_LOCAL_DEV ||= '1';
  process.env.SERVER_HOST ||= 'localhost';
  process.env.SERVER_PORT ||= '3002';
}

if (isServeMode && !process.env.SUDA_WEBUSER) {
  process.env.SUDA_WEBUSER = JSON.stringify({
    user_id: '1858332629423208',
    tenant_id: 31916482,
    app_id: appId,
    env: 'preview',
    roles: [],
    user_type: '_employee',
    user_name: { zh_cn: '超级管理员预览', en_us: 'Super Admin Preview' },
  });
}

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'client/src'),
    },
  },
});
