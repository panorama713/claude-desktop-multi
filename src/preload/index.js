'use strict';

const { contextBridge, ipcRenderer } = require('electron');

/**
 * 렌더러에 노출하는 유일한 표면.
 * contextIsolation을 켠 채로 필요한 채널만 화이트리스트로 연다.
 */
const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('api', {
  appInfo: () => invoke('app:info'),

  listProfiles: () => invoke('profiles:list'),
  launch: (id) => invoke('profiles:launch', id),
  stop: (id) => invoke('profiles:stop', id),
  focus: (id) => invoke('profiles:focus', id),
  openFolder: (id) => invoke('profiles:openFolder', id),

  create: (opts) => invoke('profiles:create', opts),
  rename: (id, name) => invoke('profiles:rename', id, name),
  remove: (id) => invoke('profiles:delete', id),

  deepLinkStatus: () => invoke('deeplink:status'),
  deepLinkRegister: () => invoke('deeplink:register'),
  deepLinkUnregister: () => invoke('deeplink:unregister'),
  deepLinkOpenSettings: () => invoke('deeplink:openSettings'),

  size: (id) => invoke('profiles:size', id),
  setSharing: (id, enabled) => invoke('profiles:sharing', id, enabled),
  sharingStatus: (id) => invoke('profiles:sharingStatus', id),
  createShortcut: (id) => invoke('profiles:createShortcut', id),

  handoffTarget: () => invoke('handoff:target'),
  handoffSetTarget: (target) => invoke('handoff:setTarget', target),
  handoffSetup: () => invoke('handoff:setup'),
  handoffList: (source) => invoke('handoff:list', source),
  handoffPreview: (source, path) => invoke('handoff:preview', source, path),
  handoffStart: (opts) => invoke('handoff:start', opts),
  handoffCopy: (message) => invoke('handoff:copy', message),
});
