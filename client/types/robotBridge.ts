// Messages sent by the ROS node `ft_web_bridge` over its WebSocket (ws://<host>:9091/ws).
// Contract: Unipi_FT_Obsidian_Vault/03_robot_3d_viewer_design.md, section 5.
// Every message has a `type`; unknown types must be ignored (forward compatibility).

export interface BridgeHelloMessage {
  type: 'hello';
  protocol: number;
  /** 0 = the bridge has not received a robot description yet. */
  descriptionRev: number;
  rateHz: number;
}

export interface BridgeJointsMessage {
  type: 'joints';
  /** ROS time of the sample [s] (simulation time in Gazebo). */
  t: number;
  names: string[];
  /** Same order as `names`. [rad] for revolute joints, [m] for prismatic. null = not a number. */
  positions: (number | null)[];
}

export interface BridgeDescriptionChangedMessage {
  type: 'description_changed';
  descriptionRev: number;
}

/** Numbers the bridge sends as null when they are not finite (e.g. +inf = "not approaching", NaN = not configured). */
export type MaybeNumber = number | null;
export type MonitorPoint = [MaybeNumber, MaybeNumber, MaybeNumber];

/** Same values as ft_motion_monitor/MotionMonitorStatus.LEVEL_*. */
export const MonitorLevel = { unknown: 0, ok: 1, warn: 2, critical: 3 } as const;
export type MonitorLevelValue = (typeof MonitorLevel)[keyof typeof MonitorLevel];

/** Bits of warnCauses / criticalCauses, same values as MotionMonitorStatus.CAUSE_*. */
export const MonitorCause = {
  collision: 1,
  workspace: 2,
  singularity: 4,
  jointLimit: 8,
  speed: 16,
  robotState: 32,
} as const;

/**
 * The collision checks: only their pairs are computed. The order is MotionMonitorConfig.CHECK_*, the values of
 * `pairCheck` in the config message.
 */
export const MONITOR_CHECKS = ['toolArm', 'stand', 'arm'] as const;
export type MonitorCheck = (typeof MONITOR_CHECKS)[number];

/** Closest pair of a check. `pointA` lies on `a`: the tool link, or the moving link in the stand check. */
export interface MonitorPair {
  a: string;
  b: string;
  distance: MaybeNumber;
  closingSpeed: MaybeNumber;
  timeToCollision: MaybeNumber;
  stoppingMargin: MaybeNumber;
  pointA: MonitorPoint;
  pointB: MonitorPoint;
}

/**
 * Latest evaluation of the motion monitor, advisory only.
 * With level = unknown (no fresh joint states) every value is meaningless, even where it is not null.
 */
export interface BridgeMonitorMessage {
  type: 'monitor';
  t: number;
  seq: number;
  level: MonitorLevelValue;
  warnCauses: number;
  criticalCauses: number;
  levels: {
    collision: MonitorLevelValue;
    workspace: MonitorLevelValue;
    singularity: MonitorLevelValue;
    jointLimit: MonitorLevelValue;
    speed: MonitorLevelValue;
    robotState: MonitorLevelValue;
  };
  collision: {
    /** Over the pairs of every check. */
    minDistance: MaybeNumber;
    minStoppingMargin: MaybeNumber;
    /** Indexed like pairA / pairB of the config message. */
    pairDistances: MaybeNumber[];
    /** Closest pair of each check; null when the robot has no pair for it. */
    checks: Record<MonitorCheck, MonitorPair | null>;
    rollout: { horizon: MaybeNumber; minDistance: MaybeNumber; time: MaybeNumber; a: string; b: string };
  };
  workspace: {
    tcp: MonitorPoint;
    tcpSpeed: MaybeNumber;
    /** Distance of the TCP from the faces -x, +x, -y, +y, -z, +z. */
    tcpFaceMargins: MaybeNumber[];
    margin: MaybeNumber;
    stoppingMargin: MaybeNumber;
    closingSpeed: MaybeNumber;
    /** The tool link closest to the box: only the tool is checked against it. */
    worstLink: string;
    worstFace: number;
    /** Closest vertex of the tool to the box, and its projection on worstFace. */
    worstPoint: MonitorPoint;
    facePoint: MonitorPoint;
  };
  singularity: {
    /** sigma_min / sigma_max, 1 = equal in every direction, 0 = singular. Display only. */
    inverseCondition: MaybeNumber;
    inverseConditionPosition: MaybeNumber;
    inverseConditionOrientation: MaybeNumber;
    /**
     * Velocity manipulability ellipsoids at the end-effector, in the URDF root frame: semi-axis lengths along the x, y, z
     * axes of the quaternion [x, y, z, w].
     */
    ellipsoids: Record<'position' | 'orientation', { axes: MonitorPoint; quaternion: number[] }>;
    sigmaMin: MaybeNumber;
    wrist: MaybeNumber;
    elbow: MaybeNumber;
    shoulder: MaybeNumber;
  };
  joints: {
    positions: MaybeNumber[];
    velocities: MaybeNumber[];
    positionMargins: MaybeNumber[];
    speedRatios: MaybeNumber[];
    maxSpeed: MaybeNumber;
    velocitiesAvailable: boolean;
  };
  /** -1 = not available (e.g. Gazebo). Values as in ur_dashboard_msgs/SafetyMode and RobotMode. */
  ur: { safetyMode: number; robotMode: number };
  health: {
    computeMs: MaybeNumber;
    computeMsMax: MaybeNumber;
    jointStateAgeMs: MaybeNumber;
    deadlineMisses: number;
  };
}

export interface MonitorGeometry {
  name: string;
  link: string;
  isObstacle: boolean;
  /** Empty for a box primitive. */
  meshUri: string;
  scale: number[];
  boxSize: number[];
  /** Pose relative to the link frame. */
  position: number[];
  quaternion: number[];
}

/** What the monitor checks and against which limits. Thresholds are [warn, critical]. */
export interface BridgeMonitorConfigMessage {
  type: 'monitor_config';
  frame: string;
  eeFrame: string;
  jointNames: string[];
  jointLower: number[];
  jointUpper: number[];
  jointVelocityLimits: number[];
  pairA: string[];
  pairB: string[];
  /** Index into MONITOR_CHECKS, per pair. */
  pairCheck: number[];
  /** Everything rigidly attached to the flange. */
  toolLinks: string[];
  /** Checked against the tool links: the arm from the base up to the forearm. */
  toolCheckLinks: string[];
  standLink: string;
  /** Checked against the stand, besides the tool links. */
  standCheckLinks: string[];
  armLinks: string[];
  workspace: {
    enabled: boolean;
    frame: string;
    /** Pose of the workspace frame in the URDF root frame; min and max are in the workspace frame. */
    position: number[];
    quaternion: number[];
    min: number[];
    max: number[];
  };
  geometries: MonitorGeometry[];
  thresholds: {
    collision: number[];
    workspace: number[];
    wrist: number[];
    elbow: number[];
    shoulder: number[];
    sigmaMin: number[];
    jointMargin: number[];
    /** Joint speed / URDF limit: here higher is worse. */
    speedRatio: number[];
  };
  stopModel: { reactionTimeS: number; cartesianDecel: number; jointDecel: number };
}

export type BridgeMessage =
  | BridgeHelloMessage
  | BridgeJointsMessage
  | BridgeDescriptionChangedMessage
  | BridgeMonitorMessage
  | BridgeMonitorConfigMessage;

/** Bridge protocol version this frontend understands. */
export const ROBOT_BRIDGE_PROTOCOL = 1;

/** Latest joint sample, kept in a ref (not React state) and read by the 3D render loop. */
export interface JointSample {
  /** Increments on every received sample, so the render loop can tell new data from old. */
  seq: number;
  t: number;
  names: string[];
  positions: (number | null)[];
}

/** Latest monitor status, kept in a ref and read by the 3D render loop. */
export interface MonitorSample {
  /** Increments on every received status. */
  localSeq: number;
  /** Date.now() at reception: tells the render loop when the monitor went silent. */
  receivedAt: number;
  status: BridgeMonitorMessage;
}

/** One point of the short minimum-distance history shown on the page. */
export interface MonitorHistoryPoint {
  at: number;
  /** null = no valid data at that moment: the trace shows a gap, not a zero. */
  minDistance: number | null;
}

export type BridgeConnectionStatus = 'connecting' | 'connected' | 'disconnected';
