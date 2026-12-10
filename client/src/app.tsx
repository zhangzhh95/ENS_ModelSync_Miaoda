import React from 'react';
import { Route, Routes } from 'react-router-dom';

// This is a temporary placeholder component from spark-framework
import { Welcome } from '@lark-apaas/client-toolkit/components/Welcome';

import Layout from './components/Layout';
import NotFound from './pages/NotFound/NotFound';
import ModelSyncApp from './pages/ModelSync/ModelSyncApp';

const RoutesComponent = () => {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<ModelSyncApp />} />
      </Route>
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
};

export default RoutesComponent;
