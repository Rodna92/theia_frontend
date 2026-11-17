'use client';

import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import {
  ROBOT_BRIDGE_PROTOCOL,
  type BridgeConnectionStatus,
  type BridgeMessage,
  type BridgeMonitorConfigMessage,
  type BridgeMonitorMessage,
  type JointSample,
  MonitorLevel,
  type MonitorHistoryPoint,
  type MonitorSample,
} from '@/client/types/robotBridge';

const RECONNECT_DELAY_MS = 2000;
// The bridge sends a keep-alive at least every 1 s while /joint_states is alive.
const JOINTS_STALE_MS = 2500;
// The joint table is text for humans: 5 updates/s is plenty (the 3D view uses the ref at full rate).
const TABLE_UPDATE_MS = 200;
// The monitor streams at about 20 Hz, also when it has no valid data: a long silence means it is not running.
export const MONITOR_STALE_MS = 1000;
const MONITOR_HISTORY_MS = 60000;

export interface RobotBridgeState {
  status: BridgeConnectionStatus;
  /** 0 = no robot description available on the bridge yet. */
  descriptionRev: number;
  /** True while joint samples keep arriving. */
  jointsLive: boolean;
  /** Throttled copy of the latest sample, for display only. */
  jointTable: JointSample | null;
  /** Latest sample at full rate. Read it in a render loop; writing it never re-renders React. */
  jointsRef: MutableRefObject<JointSample | null>;
  /** Set when the bridge speaks a different protocol version. */
  protocolMismatch: number | null;
  /** True while the motion monitor keeps publishing through the bridge. */
  monitorLive: boolean;
  /** Throttled copy of the latest monitor status, for display only. May be stale: check monitorLive. */
  monitorStatus: BridgeMonitorMessage | null;
  /** What the monitor checks. null until the monitor has run at least once since connecting. */
  monitorConfig: BridgeMonitorConfigMessage | null;
  /** Latest monitor status at full rate, for the 3D overlay. */
  monitorRef: MutableRefObject<MonitorSample | null>;
  /** The last minute of the minimum distance, oldest first. */
  monitorHistoryRef: MutableRefObject<MonitorHistoryPoint[]>;
}

/**
 * Keeps a WebSocket open to ft_web_bridge (reconnecting forever) and exposes what it receives.
 * @param baseUrl HTTP base URL of the bridge, e.g. "http://localhost:9091" (the WebSocket is <base>/ws).
 */
export function useRobotBridge(baseUrl: string): RobotBridgeState {
  const [status, setStatus] = useState<BridgeConnectionStatus>('connecting');
  const [descriptionRev, setDescriptionRev] = useState(0);
  const [jointsLive, setJointsLive] = useState(false);
  const [jointTable, setJointTable] = useState<JointSample | null>(null);
  const [protocolMismatch, setProtocolMismatch] = useState<number | null>(null);
  const jointsRef = useRef<JointSample | null>(null);
  const [monitorLive, setMonitorLive] = useState(false);
  const [monitorStatus, setMonitorStatus] = useState<BridgeMonitorMessage | null>(null);
  const [monitorConfig, setMonitorConfig] = useState<BridgeMonitorConfigMessage | null>(null);
  const monitorRef = useRef<MonitorSample | null>(null);
  const monitorHistoryRef = useRef<MonitorHistoryPoint[]>([]);

  useEffect(() => {
    // http://host:port -> ws://host:port/ws   (https -> wss automatically)
    const wsUrl = `${baseUrl.replace(/^http/, 'ws')}/ws`;
    let ws: WebSocket | null = null;
    let disposed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let seq = 0;
    let lastJointsAt = 0;
    let monitorSeq = 0;

    const connect = () => {
      if (disposed) return;
      setStatus('connecting');
      ws = new WebSocket(wsUrl);

      ws.onopen = () => setStatus('connected');

      ws.onmessage = (event) => {
        let msg: BridgeMessage;
        try {
          msg = JSON.parse(event.data as string) as BridgeMessage;
        } catch {
          return;
        }
        switch (msg.type) {
          case 'hello':
            setProtocolMismatch(msg.protocol === ROBOT_BRIDGE_PROTOCOL ? null : msg.protocol);
            setDescriptionRev(msg.descriptionRev);
            break;
          case 'description_changed':
            setDescriptionRev(msg.descriptionRev);
            break;
          case 'joints':
            jointsRef.current = { seq: ++seq, t: msg.t, names: msg.names, positions: msg.positions };
            lastJointsAt = Date.now();
            break;
          case 'monitor':
            monitorRef.current = { localSeq: ++monitorSeq, receivedAt: Date.now(), status: msg };
            break;
          case 'monitor_config':
            setMonitorConfig(msg);
            break;
          default:
            break; // unknown message types are ignored on purpose
        }
      };

      ws.onclose = () => {
        ws = null;
        if (disposed) return;
        setStatus('disconnected');
        reconnectTimer = setTimeout(connect, RECONNECT_DELAY_MS);
      };
      // onerror is always followed by onclose, which handles the reconnect.
      ws.onerror = () => undefined;
    };

    // Low-rate UI refresh: joint table + "is data still arriving?"
    const uiTimer = setInterval(() => {
      setJointsLive(lastJointsAt > 0 && Date.now() - lastJointsAt < JOINTS_STALE_MS);
      const sample = jointsRef.current;
      setJointTable((prev) => (prev?.seq === sample?.seq ? prev : sample));

      const now = Date.now();
      const monitor = monitorRef.current;
      const monitorFresh = monitor !== null && now - monitor.receivedAt < MONITOR_STALE_MS;
      setMonitorLive(monitorFresh);
      setMonitorStatus((prev) => (prev === (monitor?.status ?? null) ? prev : monitor?.status ?? null));

      const valid = monitorFresh && monitor.status.level !== MonitorLevel.unknown;
      const history = monitorHistoryRef.current;
      history.push({ at: now, minDistance: valid ? monitor.status.collision.minDistance : null });
      while (history.length > 0 && now - history[0].at > MONITOR_HISTORY_MS) history.shift();
    }, TABLE_UPDATE_MS);

    connect();

    // Cleanup: runs when the page is left (and twice in React dev mode, on purpose).
    return () => {
      disposed = true;
      clearInterval(uiTimer);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      ws?.close();
      jointsRef.current = null;
      monitorRef.current = null;
      monitorHistoryRef.current = [];
    };
  }, [baseUrl]);

  return {
    status,
    descriptionRev,
    jointsLive,
    jointTable,
    jointsRef,
    protocolMismatch,
    monitorLive,
    monitorStatus,
    monitorConfig,
    monitorRef,
    monitorHistoryRef,
  };
}
