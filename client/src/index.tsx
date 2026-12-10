import React from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { ErrorBoundary } from 'react-error-boundary';

import { AppContainer } from '@lark-apaas/client-toolkit/components/AppContainer';
import { ErrorRender } from '@lark-apaas/client-toolkit/components/ErrorRender';

import RoutesComponent from './app.tsx';
import './index.css';
import { createPortal } from 'react-dom';
import { Toaster } from '@client/src/components/ui/sonner';

const CLIENT_BASE_PATH = process.env.CLIENT_BASE_PATH || '/';
const APP_TITLE = '模型同步管理系统';

function syncBrowserBrand() {
  document.title = APP_TITLE;

  const normalizedBase = CLIENT_BASE_PATH === '/' ? '' : CLIENT_BASE_PATH.replace(/\/$/, '');
  const icoHref = `${normalizedBase}/desktop_logo.ico?v=20260630`;
  const pngHref = `${normalizedBase}/desktop_logo.png?v=20260630`;
  const iconLinks = [
    { rel: 'apple-touch-icon', type: 'image/png', href: pngHref },
    { rel: 'icon', type: 'image/png', href: pngHref, sizes: '32x32' },
    { rel: 'shortcut icon', type: 'image/x-icon', href: icoHref },
    { rel: 'icon', type: 'image/x-icon', href: icoHref },
  ];

  document.querySelectorAll<HTMLLinkElement>('link[rel]').forEach((link) => {
    if (!link.rel.toLowerCase().includes('icon')) return;
    link.remove();
  });

  iconLinks.slice().reverse().forEach((item) => {
    const link = document.createElement('link');
    link.rel = item.rel;
    link.type = item.type;
    link.href = item.href;
    if (item.sizes) link.sizes = item.sizes;
    document.head.prepend(link);
  });
}

const MainApp = () => {
  return (
    <BrowserRouter basename={CLIENT_BASE_PATH}>
      <AppContainer defaultTheme="light">
        <ErrorBoundary
          fallbackRender={({ error, resetErrorBoundary }) => (
            <ErrorRender
              error={error as Error}
              resetErrorBoundary={resetErrorBoundary}
            />
          )}
        >
          <RoutesComponent />
          {createPortal(<Toaster />, document.body)}
        </ErrorBoundary>
      </AppContainer>
    </BrowserRouter>
  );
};

syncBrowserBrand();
createRoot(document.getElementById('root')!).render(<MainApp />);
