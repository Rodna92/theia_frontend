'use client';

import { useMemo, useRef, useState, type MutableRefObject, type PointerEvent, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { IconAlertOctagon, IconAlertTriangle, IconCircleCheck, IconHelpCircle } from '@tabler/icons-react';
import {
  MONITOR_CHECKS,
  MonitorCause,
  MonitorLevel,
  type BridgeMonitorConfigMessage,
  type BridgeMonitorMessage,
  type MaybeNumber,
  type MonitorHistoryPoint,
  type MonitorLevelValue,
} from '@/client/types/robotBridge';
import { card, dotClass, toneClass, type Tone } from './statusUi';

const levelTone: Record<MonitorLevelValue, Tone> = {
  [MonitorLevel.unknown]: 'idle',
  [MonitorLevel.ok]: 'ok',
  [MonitorLevel.warn]: 'warn',
  [MonitorLevel.critical]: 'error',
};

const levelKey: Record<MonitorLevelValue, 'unknown' | 'ok' | 'warn' | 'critical'> = {
  [MonitorLevel.unknown]: 'unknown',
  [MonitorLevel.ok]: 'ok',
  [MonitorLevel.warn]: 'warn',
  [MonitorLevel.critical]: 'critical',
};

const levelIcon: Record<MonitorLevelValue, typeof IconCircleCheck> = {
  [MonitorLevel.unknown]: IconHelpCircle,
  [MonitorLevel.ok]: IconCircleCheck,
  [MonitorLevel.warn]: IconAlertTriangle,
  [MonitorLevel.critical]: IconAlertOctagon,
};

// Values of ur_dashboard_msgs/SafetyMode and RobotMode. Shown as they appear on the teach pendant and in the logs.
const UR_SAFETY_MODES: Record<number, string> = {
  1: 'NORMAL',
  2: 'REDUCED',
  3: 'PROTECTIVE_STOP',
  4: 'RECOVERY',
  5: 'SAFEGUARD_STOP',
  6: 'SYSTEM_EMERGENCY_STOP',
  7: 'ROBOT_EMERGENCY_STOP',
  8: 'VIOLATION',
  9: 'FAULT',
  10: 'VALIDATE_JOINT_ID',
  11: 'UNDEFINED_SAFETY_MODE',
  12: 'AUTOMATIC_MODE_SAFEGUARD_STOP',
  13: 'SYSTEM_THREE_POSITION_ENABLING_STOP',
};
const UR_ROBOT_MODES: Record<number, string> = {
  0: 'DISCONNECTED',
  1: 'CONFIRM_SAFETY',
  2: 'BOOTING',
  3: 'POWER_OFF',
  4: 'POWER_ON',
  5: 'IDLE',
  6: 'BACKDRIVE',
  7: 'RUNNING',
  8: 'UPDATING_FIRMWARE',
};

const FACE_LABELS = ['-x', '+x', '-y', '+y', '-z', '+z'];
const DASH = '—';

function fixed(v: MaybeNumber | undefined, decimals: number, scale = 1): string {
  return v === null || v === undefined || !Number.isFinite(v) ? DASH : (v * scale).toFixed(decimals);
}

const cm = (v: MaybeNumber | undefined) => fixed(v, 1, 100);
const shortLink = (name: string) => name.replace(/_link$/, '').replace(/^obstacle_/, '');
const shortJoint = (name: string) => name.replace(/_joint$/, '');

/** Level of a margin against [warn, critical]. Display only: the monitor's own flags have hysteresis on top. */
function marginLevel(v: MaybeNumber | undefined, thresholds: number[] | undefined): MonitorLevelValue {
  if (v === null || v === undefined || !thresholds) return MonitorLevel.unknown;
  if (v < thresholds[1]) return MonitorLevel.critical;
  if (v < thresholds[0]) return MonitorLevel.warn;
  return MonitorLevel.ok;
}

function LevelChip({ level, label }: { level: MonitorLevelValue; label: string }) {
  const Icon = levelIcon[level];
  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px] ${toneClass[levelTone[level]]}`}>
      <Icon size={13} />
      {label}
    </span>
  );
}

function Section({
  title,
  level,
  children,
}: {
  title: string;
  level?: MonitorLevelValue;
  children: ReactNode;
}) {
  const t = useTranslations('robotViewer.monitor');
  return (
    <section className="border-t border-slate-200/50 dark:border-white/5 pt-3 mt-3">
      <div className="flex items-center justify-between gap-2 mb-2">
        <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">{title}</h3>
        {level !== undefined && <LevelChip level={level} label={t(`level.${levelKey[level]}`)} />}
      </div>
      {children}
    </section>
  );
}

function Stat({ label, value, unit }: { label: string; value: string; unit?: string }) {
  return (
    <div>
      <div className="text-[11px] text-slate-500">{label}</div>
      <div className="text-sm font-mono tabular-nums text-slate-800 dark:text-slate-200">
        {value}
        {unit && value !== DASH && <span className="text-[11px] text-slate-500 ml-1">{unit}</span>}
      </div>
    </div>
  );
}

/** A value on a thin bar, with the warn threshold marked: how much room is left, at a glance. */
function MarginBar({
  label,
  value,
  text,
  max,
  thresholds,
}: {
  label: string;
  value: MaybeNumber | undefined;
  text: string;
  max: number;
  thresholds: number[] | undefined;
}) {
  const level = marginLevel(value, thresholds);
  const fraction = value === null || value === undefined ? 0 : Math.min(Math.max(value / max, 0), 1);
  const warnAt = thresholds ? Math.min(thresholds[0] / max, 1) : null;
  return (
    <div className="mb-1.5">
      <div className="flex items-baseline justify-between text-[11px]">
        <span className="text-slate-600 dark:text-slate-400">{label}</span>
        <span className="font-mono tabular-nums text-slate-800 dark:text-slate-200">{text}</span>
      </div>
      <div className="relative h-1 rounded-full bg-slate-500/15 mt-0.5">
        <div
          className={`absolute inset-y-0 left-0 rounded-full ${dotClass[levelTone[level]]}`}
          style={{ width: `${fraction * 100}%` }}
        />
        {warnAt !== null && (
          <div className="absolute -top-0.5 -bottom-0.5 w-px bg-slate-500" style={{ left: `${warnAt * 100}%` }} />
        )}
      </div>
    </div>
  );
}

//------------------------------------------------------------------------------------------------------------------------
// Minimum-distance trace: one series, so no legend: the title names it. Gaps mean "no valid data", never zero.
//------------------------------------------------------------------------------------------------------------------------
const TRACE = { width: 360, height: 96, left: 30, right: 6, top: 6, bottom: 16 };
const TRACE_WINDOW_MS = 60000;

function MinDistanceTrace({
  historyRef,
  thresholds,
  tick,
}: {
  historyRef: MutableRefObject<MonitorHistoryPoint[]>;
  thresholds: number[] | undefined;
  /** Changes when there is new data, so the trace is redrawn with the rest of the panel. */
  tick: number;
}) {
  const t = useTranslations('robotViewer.monitor');
  const svgRef = useRef<SVGSVGElement>(null);
  const [hoverX, setHoverX] = useState<number | null>(null);

  const plotWidth = TRACE.width - TRACE.left - TRACE.right;
  const plotHeight = TRACE.height - TRACE.top - TRACE.bottom;

  const { points, path, yMax, now } = useMemo(() => {
    const history = historyRef.current;
    const latest = history.length > 0 ? history[history.length - 1].at : Date.now();
    let top = Math.max((thresholds?.[0] ?? 0.05) * 2, 0.05);
    history.forEach((p) => {
      if (p.minDistance !== null) top = Math.max(top, p.minDistance);
    });
    const yScale = (d: number) => TRACE.top + plotHeight * (1 - Math.min(Math.max(d, 0), top) / top);
    const xScale = (at: number) => TRACE.left + plotWidth * (1 - (latest - at) / TRACE_WINDOW_MS);
    let d = '';
    let pen = false;
    const mapped = history.map((p) => {
      const x = xScale(p.at);
      if (p.minDistance === null) {
        pen = false;
        return { x, y: null, value: null, at: p.at };
      }
      const y = yScale(p.minDistance);
      d += `${pen ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
      pen = true;
      return { x, y, value: p.minDistance, at: p.at };
    });
    return { points: mapped, path: d, yMax: top, now: latest };
    // historyRef is mutated in place: tick is what says it has new data.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick, thresholds, plotHeight, plotWidth]);

  const yOf = (d: number) => TRACE.top + plotHeight * (1 - Math.min(d, yMax) / yMax);

  const hovered = useMemo(() => {
    if (hoverX === null || points.length === 0) return null;
    return points.reduce((best, p) => (Math.abs(p.x - hoverX) < Math.abs(best.x - hoverX) ? p : best));
  }, [hoverX, points]);

  const onPointerMove = (e: PointerEvent<SVGSVGElement>) => {
    const svg = svgRef.current;
    if (!svg) return;
    const box = svg.getBoundingClientRect();
    setHoverX(((e.clientX - box.left) / box.width) * TRACE.width);
  };

  const levelLines: { value: number; color: string; label: string }[] = thresholds
    ? [
        { value: thresholds[0], color: 'stroke-amber-500', label: t('level.warn') },
        { value: thresholds[1], color: 'stroke-red-500', label: t('level.critical') },
      ]
    : [];

  return (
    <div className="relative mb-2">
      <div className="text-[11px] text-slate-600 dark:text-slate-400 mb-1">{t('collision.trace')}</div>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${TRACE.width} ${TRACE.height}`}
        className="w-full h-auto touch-none"
        role="img"
        aria-label={t('collision.trace')}
        onPointerMove={onPointerMove}
        onPointerLeave={() => setHoverX(null)}
      >
        <text x={TRACE.left - 4} y={TRACE.top + 8} textAnchor="end" className="fill-slate-500 text-[9px]">
          {cm(yMax)}
        </text>
        <text x={TRACE.left - 4} y={TRACE.top + plotHeight} textAnchor="end" className="fill-slate-500 text-[9px]">
          0
        </text>
        <text x={TRACE.left} y={TRACE.height - 4} className="fill-slate-500 text-[9px]">
          -60 s
        </text>
        <text x={TRACE.width - TRACE.right} y={TRACE.height - 4} textAnchor="end" className="fill-slate-500 text-[9px]">
          {t('collision.now')} · cm
        </text>
        <line
          x1={TRACE.left}
          x2={TRACE.width - TRACE.right}
          y1={TRACE.top + plotHeight}
          y2={TRACE.top + plotHeight}
          className="stroke-slate-500/30"
        />
        {levelLines.map(({ value, color, label }) => (
          <g key={label}>
            <line
              x1={TRACE.left}
              x2={TRACE.width - TRACE.right}
              y1={yOf(value)}
              y2={yOf(value)}
              strokeDasharray="3 3"
              className={color}
            />
            <title>{`${label}: ${cm(value)} cm`}</title>
          </g>
        ))}
        <path d={path} fill="none" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" className="stroke-cyan-600" />
        {hovered && (
          <g>
            <line x1={hovered.x} x2={hovered.x} y1={TRACE.top} y2={TRACE.top + plotHeight} className="stroke-slate-500/60" />
            {hovered.y !== null && (
              <circle cx={hovered.x} cy={hovered.y} r={4} strokeWidth={2} className="fill-cyan-600 stroke-white dark:stroke-slate-900" />
            )}
          </g>
        )}
      </svg>
      {hovered && (
        <div
          className="absolute top-5 pointer-events-none px-2 py-1 rounded bg-slate-900 text-white text-[11px] font-mono tabular-nums whitespace-nowrap"
          style={
            hovered.x > TRACE.width / 2
              ? { right: `${(1 - hovered.x / TRACE.width) * 100 + 2}%` }
              : { left: `${(hovered.x / TRACE.width) * 100 + 2}%` }
          }
        >
          {hovered.value === null ? t('noValue') : `${cm(hovered.value)} cm`} · -{((now - hovered.at) / 1000).toFixed(0)} s
        </div>
      )}
    </div>
  );
}

//------------------------------------------------------------------------------------------------------------------------
// Panel
//------------------------------------------------------------------------------------------------------------------------
interface MonitorPanelProps {
  live: boolean;
  status: BridgeMonitorMessage | null;
  config: BridgeMonitorConfigMessage | null;
  historyRef: MutableRefObject<MonitorHistoryPoint[]>;
}

export function MonitorPanel({ live, status, config, historyRef }: MonitorPanelProps) {
  const t = useTranslations('robotViewer.monitor');

  if (!live || !status) {
    return (
      <div className="text-sm text-slate-700 dark:text-slate-300">
        <p className="font-medium mb-2">{t(status ? 'stale' : 'noData')}</p>
        <p className="text-xs text-slate-500 mb-1">{t('startHint')}</p>
        <code className="block p-2 rounded bg-slate-100 dark:bg-slate-800 text-xs select-all break-all">
          ros2 launch ft_motion_monitor motion_monitor.launch.py
        </code>
      </div>
    );
  }

  const valid = status.level !== MonitorLevel.unknown;
  const causes = (Object.keys(MonitorCause) as (keyof typeof MonitorCause)[]).filter(
    (key) => ((status.warnCauses | status.criticalCauses) & MonitorCause[key]) !== 0
  );
  const thresholds = config?.thresholds;

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <LevelChip level={status.level} label={t(`level.${levelKey[status.level]}`)} />
        {causes.map((cause) => (
          <span key={cause} className="text-xs text-slate-700 dark:text-slate-300">
            {t(`cause.${cause}`)}
          </span>
        ))}
      </div>
      <p className="mt-2 text-[11px] text-slate-500">{t('advisory')}</p>

      {!valid ? (
        <p className="mt-3 text-sm text-slate-700 dark:text-slate-300">{t('noJointStates')}</p>
      ) : (
        <>
          <Section title={t('collision.title')} level={status.levels.collision}>
            <MinDistanceTrace historyRef={historyRef} thresholds={thresholds?.collision} tick={status.seq} />
            <div className="overflow-x-auto mb-2">
              <table className="w-full text-[11px]">
                <thead>
                  <tr className="text-slate-500 text-left">
                    <th className="pb-1 font-medium">{t('collision.check')}</th>
                    <th className="pb-1 font-medium">{t('collision.pair')}</th>
                    <th className="pb-1 font-medium text-right">cm</th>
                    <th className="pb-1 font-medium text-right" title={t('collision.closingHint')}>m/s</th>
                    <th className="pb-1 font-medium text-right" title={t('collision.ttcHint')}>TTC s</th>
                  </tr>
                </thead>
                <tbody className="text-slate-800 dark:text-slate-200">
                  {MONITOR_CHECKS.map((check) => {
                    const pair = status.collision.checks[check];
                    return (
                      <tr key={check} className="border-t border-slate-200/50 dark:border-white/5">
                        <td className="py-1 pr-2">
                          <span
                            className={`inline-block w-1.5 h-1.5 rounded-full mr-1.5 ${dotClass[levelTone[marginLevel(pair?.distance, thresholds?.collision)]]}`}
                          />
                          {t(`checks.${check}`)}
                        </td>
                        <td className="py-1 pr-2 font-mono text-slate-600 dark:text-slate-400">
                          {pair ? `${shortLink(pair.a)} · ${shortLink(pair.b)}` : t('collision.noPair')}
                        </td>
                        <td className="py-1 text-right font-mono tabular-nums text-sm font-semibold">{cm(pair?.distance)}</td>
                        <td className="py-1 text-right font-mono tabular-nums">{fixed(pair?.closingSpeed, 2)}</td>
                        <td className="py-1 text-right font-mono tabular-nums">{fixed(pair?.timeToCollision, 1)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <Stat label={t('collision.min')} value={cm(status.collision.minDistance)} unit="cm" />
              <Stat label={t('collision.stopping')} value={cm(status.collision.minStoppingMargin)} unit="cm" />
              <Stat label={t('collision.predicted')} value={cm(status.collision.rollout.minDistance)} unit="cm" />
            </div>
          </Section>

          <Section title={t('workspace.title')} level={status.levels.workspace}>
            {config && !config.workspace.enabled ? (
              <p className="text-xs text-slate-500">{t('workspace.disabled')}</p>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-2 mb-2">
                  <Stat label={t('workspace.margin')} value={cm(status.workspace.margin)} unit="cm" />
                  <Stat label={t('workspace.tcpSpeed')} value={fixed(status.workspace.tcpSpeed, 3)} unit="m/s" />
                </div>
                <p className="text-[11px] text-slate-500 mb-2">
                  {t('workspace.worst', {
                    link: shortLink(status.workspace.worstLink) || DASH,
                    face: FACE_LABELS[status.workspace.worstFace] ?? DASH,
                  })}
                </p>
                <div className="text-[11px] text-slate-600 dark:text-slate-400 mb-1">{t('workspace.tcpFaces')}</div>
                <div className="grid grid-cols-6 gap-1 text-center">
                  {FACE_LABELS.map((face, i) => (
                    <div key={face} className="rounded bg-slate-500/10 py-1">
                      <div className="text-[10px] text-slate-500">{face}</div>
                      <div className="text-[11px] font-mono tabular-nums text-slate-800 dark:text-slate-200">
                        {cm(status.workspace.tcpFaceMargins[i])}
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </Section>

          <Section title={t('singularity.title')} level={status.levels.singularity}>
            <MarginBar
              label={t('singularity.wrist')}
              value={status.singularity.wrist}
              text={fixed(status.singularity.wrist, 3)}
              max={1}
              thresholds={thresholds?.wrist}
            />
            <MarginBar
              label={t('singularity.elbow')}
              value={status.singularity.elbow}
              text={fixed(status.singularity.elbow, 3)}
              max={1}
              thresholds={thresholds?.elbow}
            />
            <MarginBar
              label={t('singularity.shoulder')}
              value={status.singularity.shoulder}
              text={`${fixed(status.singularity.shoulder, 3)} m`}
              max={1}
              thresholds={thresholds?.shoulder}
            />
            <MarginBar
              label={t('singularity.sigmaMin')}
              value={status.singularity.sigmaMin}
              text={fixed(status.singularity.sigmaMin, 3)}
              max={1}
              thresholds={thresholds?.sigmaMin}
            />
            <div className="text-[11px] text-slate-600 dark:text-slate-400 mt-2 mb-1" title={t('singularity.inverseConditionHint')}>
              {t('singularity.inverseCondition')}
            </div>
            {(
              [
                ['full', status.singularity.inverseCondition],
                ['position', status.singularity.inverseConditionPosition],
                ['orientation', status.singularity.inverseConditionOrientation],
              ] as const
            ).map(([key, value]) => (
              <MarginBar key={key} label={t(`singularity.inverse.${key}`)} value={value} text={fixed(value, 3)} max={1} thresholds={undefined} />
            ))}
            <p className="text-[11px] text-slate-500 mt-1">{t('singularity.hint')}</p>
          </Section>

          <Section title={t('joints.title')} level={Math.max(status.levels.jointLimit, status.levels.speed) as MonitorLevelValue}>
            {!status.joints.velocitiesAvailable && (
              <p className="text-[11px] text-amber-700 dark:text-amber-300 mb-1">{t('joints.noVelocities')}</p>
            )}
            <div className="overflow-x-auto">
              <table className="w-full text-[11px]">
                <thead>
                  <tr className="text-slate-500 text-left">
                    <th className="pb-1 font-medium">{t('joints.joint')}</th>
                    <th className="pb-1 font-medium text-right">{t('joints.margin')}</th>
                    <th className="pb-1 font-medium text-right">rad/s</th>
                    <th className="pb-1 font-medium text-right">{t('joints.speedRatio')}</th>
                  </tr>
                </thead>
                <tbody className="text-slate-800 dark:text-slate-200">
                  {config?.jointNames.map((name, i) => (
                    <tr key={name} className="border-t border-slate-200/50 dark:border-white/5">
                      <td className="py-1 pr-2 font-mono">{shortJoint(name)}</td>
                      <td className="py-1 text-right font-mono tabular-nums">
                        {fixed(status.joints.positionMargins[i], 0, 180 / Math.PI)}°
                      </td>
                      <td className="py-1 text-right font-mono tabular-nums">{fixed(status.joints.velocities[i], 3)}</td>
                      <td className="py-1 text-right font-mono tabular-nums">{fixed(status.joints.speedRatios[i], 0, 100)}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>
        </>
      )}

      <Section title={t('robot.title')} level={status.levels.robotState}>
        <div className="grid grid-cols-2 gap-2">
          <Stat
            label={t('robot.safetyMode')}
            value={status.ur.safetyMode < 0 ? t('robot.unavailable') : UR_SAFETY_MODES[status.ur.safetyMode] ?? String(status.ur.safetyMode)}
          />
          <Stat
            label={t('robot.robotMode')}
            value={status.ur.robotMode < 0 ? t('robot.unavailable') : UR_ROBOT_MODES[status.ur.robotMode] ?? String(status.ur.robotMode)}
          />
        </div>
      </Section>

      <Section title={t('health.title')}>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <Stat label={t('health.compute')} value={fixed(status.health.computeMs, 2)} unit="ms" />
          <Stat label={t('health.computeMax')} value={fixed(status.health.computeMsMax, 2)} unit="ms" />
          <Stat label={t('health.jointAge')} value={fixed(status.health.jointStateAgeMs, 0)} unit="ms" />
          <Stat label={t('health.misses')} value={String(status.health.deadlineMisses)} />
        </div>
      </Section>
    </div>
  );
}

/** Card shell of the panel: the same height as the 3D view, scrolling inside. */
export const monitorPanelClass = `p-4 ${card} lg:h-[70vh] lg:overflow-y-auto`;
