'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { IconChevronLeft } from '@tabler/icons-react';
import { ROBOT_BRIDGE_URL } from '@/client/config';
import { useRobotBridge } from './hooks/useRobotBridge';
import { RobotViewer, type RobotModelState } from './RobotViewer';
import { MonitorPanel, monitorPanelClass } from './MonitorPanel';
import type { MonitorOverlayOptions } from './monitorOverlay';
import { Badge, card, type Tone } from './statusUi';
import { MonitorLevel } from '@/client/types/robotBridge';

const DEFAULT_OVERLAYS: MonitorOverlayOptions = {
  collisionLines: true,
  workspaceLine: true,
  workspaceBox: true,
  tint: true,
  hulls: false,
  ellipsoids: false,
};

/** A small sample of how each overlay looks, on its toggle button. */
const overlaySwatch: Record<keyof MonitorOverlayOptions, string> = {
  collisionLines: 'w-4 border-t-2 border-emerald-500',
  workspaceLine: 'w-4 border-t-2 border-dashed border-sky-500',
  workspaceBox: 'w-3 h-3 rounded-sm bg-sky-500/20 border border-sky-500/50',
  tint: 'w-3 h-3 rounded-full bg-amber-500/70',
  hulls: 'w-3 h-3 rounded-sm bg-cyan-400/40',
  ellipsoids: 'w-4 h-2.5 rounded-full bg-indigo-500/70',
};

export function RobotViewerPage() {
  const t = useTranslations('robotViewer');
  const locale = useLocale();
  const bridge = useRobotBridge(ROBOT_BRIDGE_URL);
  const [model, setModel] = useState<RobotModelState>({ kind: 'idle' });
  const [tab, setTab] = useState<'joints' | 'monitor'>('joints');
  const [overlays, setOverlays] = useState<MonitorOverlayOptions>(DEFAULT_OVERLAYS);

  const connected = bridge.status === 'connected';
  const live = connected && bridge.jointsLive;

  const connectionTone: Tone = connected ? 'ok' : bridge.status === 'connecting' ? 'warn' : 'error';
  const modelTone: Tone =
    model.kind === 'ready' ? (model.meshErrors > 0 ? 'warn' : 'ok')
      : model.kind === 'loading' ? 'warn'
      : model.kind === 'error' ? 'error'
      : 'idle';
  const jointsTone: Tone = !connected ? 'idle' : bridge.jointsLive ? 'ok' : 'warn';

  const modelText =
    model.kind === 'ready'
      ? model.meshErrors > 0 ? t('model.readyWithErrors', { count: model.meshErrors }) : t('model.ready')
      : model.kind === 'loading' ? t('model.loading')
      : model.kind === 'error' ? t('model.error')
      : t('model.waiting');

  const table = bridge.jointTable;

  const monitorLevel = bridge.monitorLive && connected ? bridge.monitorStatus?.level ?? MonitorLevel.unknown : MonitorLevel.unknown;
  const monitorTone: Tone =
    monitorLevel === MonitorLevel.critical ? 'error'
      : monitorLevel === MonitorLevel.warn ? 'warn'
      : monitorLevel === MonitorLevel.ok ? 'ok'
      : 'idle';
  const monitorText = !connected || !bridge.monitorLive
    ? t('monitor.notRunning')
    : monitorLevel === MonitorLevel.critical ? t('monitor.level.critical')
      : monitorLevel === MonitorLevel.warn ? t('monitor.level.warn')
      : monitorLevel === MonitorLevel.ok ? t('monitor.level.ok')
      : t('monitor.level.unknown');

  const overlayToggles: { key: keyof MonitorOverlayOptions; label: string }[] = [
    { key: 'collisionLines', label: t('monitor.overlays.collisionLines') },
    { key: 'workspaceLine', label: t('monitor.overlays.workspaceLine') },
    { key: 'workspaceBox', label: t('monitor.overlays.workspaceBox') },
    { key: 'tint', label: t('monitor.overlays.tint') },
    { key: 'hulls', label: t('monitor.overlays.hulls') },
    { key: 'ellipsoids', label: t('monitor.overlays.ellipsoids') },
  ];
  const tabClass = (active: boolean) =>
    `px-3 py-1.5 text-xs rounded-md transition-colors ${
      active
        ? 'bg-slate-200/70 dark:bg-slate-700/70 text-slate-900 dark:text-slate-100 font-medium'
        : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
    }`;

  return (
    <div>
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <div className="flex items-center gap-4 mb-4">
          <Link
            href={`/${locale}/process`}
            className="p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            aria-label={t('back')}
          >
            <IconChevronLeft size={20} className="text-slate-600 dark:text-slate-400" />
          </Link>
          <div>
            <h1 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{t('title')}</h1>
            <p className="text-xs text-slate-500">{t('subtitle')}</p>
          </div>
        </div>

        <div className="flex flex-wrap gap-2 mb-4">
          <Badge tone={connectionTone} label={t('badges.bridge')} value={t(`connection.${bridge.status}`)} />
          <Badge tone={modelTone} label={t('badges.model')} value={modelText} />
          <Badge
            tone={jointsTone}
            label={t('badges.joints')}
            value={!connected ? '—' : bridge.jointsLive ? t('joints.live') : t('joints.none')}
          />
          <Badge tone={monitorTone} label={t('badges.monitor')} value={monitorText} />
        </div>

        {bridge.protocolMismatch !== null && (
          <div className={`mb-4 p-3 text-sm ${card} text-amber-700 dark:text-amber-300`}>
            {t('protocolMismatch', { version: bridge.protocolMismatch })}
          </div>
        )}
        {model.kind === 'error' && (
          <div className={`mb-4 p-3 text-sm ${card} text-red-700 dark:text-red-300`}>
            {t('model.errorDetail')}: <code>{model.message}</code>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
          {/* The 3D view stays mounted whatever the tab: unmounting it would destroy the WebGL scene. */}
          <div className={tab === 'monitor' ? 'lg:col-span-2' : 'lg:col-span-3'}>
            <div className={`relative h-[70vh] overflow-hidden ${card}`}>
              <RobotViewer
                bridgeUrl={ROBOT_BRIDGE_URL}
                descriptionRev={bridge.descriptionRev}
                jointsRef={bridge.jointsRef}
                live={live}
                onModelState={setModel}
                monitorRef={bridge.monitorRef}
                monitorConfig={bridge.monitorConfig}
                overlayOptions={overlays}
              />
              {bridge.status === 'disconnected' && (
                <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                  <div className="max-w-md m-4 p-4 rounded-lg bg-white/90 dark:bg-slate-900/90 border border-slate-200/50 dark:border-white/10 text-sm text-slate-700 dark:text-slate-300 pointer-events-auto">
                    <p className="font-medium mb-2">{t('help.title', { url: ROBOT_BRIDGE_URL })}</p>
                    <p className="mb-1">{t('help.step')}</p>
                    <code className="block p-2 rounded bg-slate-100 dark:bg-slate-800 text-xs select-all">
                      ros2 launch ft_web_bridge ft_web_bridge.launch.py
                    </code>
                  </div>
                </div>
              )}
            </div>
            <p className="mt-2 text-xs text-slate-500">{t('controls')}</p>
            {bridge.monitorConfig && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {overlayToggles.map(({ key, label }) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={overlays[key]}
                    onClick={() => setOverlays((prev) => ({ ...prev, [key]: !prev[key] }))}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-xs transition-colors ${
                      overlays[key]
                        ? 'bg-slate-200/70 dark:bg-slate-700/70 border-slate-300 dark:border-slate-600 text-slate-900 dark:text-slate-100'
                        : 'border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <span className={`inline-block ${overlaySwatch[key]} ${overlays[key] ? '' : 'opacity-40'}`} />
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className={tab === 'monitor' ? `${monitorPanelClass} lg:col-span-2` : `p-4 ${card}`}>
            <div className="flex items-center gap-1 mb-3" role="tablist">
              <button role="tab" aria-selected={tab === 'joints'} className={tabClass(tab === 'joints')} onClick={() => setTab('joints')}>
                {t('table.title')}
              </button>
              <button role="tab" aria-selected={tab === 'monitor'} className={tabClass(tab === 'monitor')} onClick={() => setTab('monitor')}>
                {t('monitor.tab')}
              </button>
            </div>
            {tab === 'monitor' ? (
              <MonitorPanel
                live={connected && bridge.monitorLive}
                status={bridge.monitorStatus}
                config={bridge.monitorConfig}
                historyRef={bridge.monitorHistoryRef}
              />
            ) : table ? (
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-slate-500 text-left">
                    <th className="pb-2 font-medium">{t('table.joint')}</th>
                    <th className="pb-2 font-medium text-right">{t('table.deg')}</th>
                    <th className="pb-2 font-medium text-right">{t('table.rad')}</th>
                  </tr>
                </thead>
                <tbody className={live ? 'text-slate-800 dark:text-slate-200' : 'text-slate-400'}>
                  {table.names.map((name, i) => {
                    const v = table.positions[i];
                    return (
                      <tr key={name} className="border-t border-slate-200/50 dark:border-white/5">
                        <td className="py-1.5 pr-2 font-mono break-all">{name.replace(/_joint$/, '')}</td>
                        <td className="py-1.5 text-right font-mono tabular-nums">
                          {v === null || v === undefined ? '—' : ((v * 180) / Math.PI).toFixed(1)}
                        </td>
                        <td className="py-1.5 text-right font-mono tabular-nums">
                          {v === null || v === undefined ? '—' : v.toFixed(3)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : (
              <p className="text-xs text-slate-500">{t('table.empty')}</p>
            )}
            <p className="mt-4 text-[11px] text-slate-500 break-all">
              {t('table.source')}: <code>{ROBOT_BRIDGE_URL}</code>
            </p>
          </div>
        </div>
      </main>
    </div>
  );
}
