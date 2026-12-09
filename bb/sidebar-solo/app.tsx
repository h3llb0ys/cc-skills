import { definePluginApp } from '@get-bb/plugin-sdk/app';
import { SoloOverlay, SoloSettings, mountSoloContentScript } from './components/solo-ui';
import './app.css';

export default definePluginApp(app => {
  app.contentScripts.register({
    id: 'sidebar-solo',
    mount: mountSoloContentScript,
  });
  app.slots.experimental_appOverlay({
    id: 'sidebar-solo-sync',
    component: SoloOverlay,
  });
  app.slots.settingsSection({
    id: 'sidebar-solo-groups',
    title: 'Solo-режим сайдбара',
    description: 'Выбор секций и проектов для фокуса.',
    component: SoloSettings,
  });
});
