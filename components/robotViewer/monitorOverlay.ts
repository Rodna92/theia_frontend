import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import type { URDFRobot } from 'urdf-loader';
import {
  MONITOR_CHECKS,
  MonitorLevel,
  type BridgeMonitorConfigMessage,
  type MonitorCheck,
  type MonitorLevelValue,
  type MonitorPoint,
  type MonitorSample,
} from '@/client/types/robotBridge';
import { MONITOR_STALE_MS } from './hooks/useRobotBridge';

export interface MonitorOverlayOptions {
  /** One line per collision check. */
  collisionLines: boolean;
  /** Line from the tool to the closest face of the workspace box. */
  workspaceLine: boolean;
  workspaceBox: boolean;
  tint: boolean;
  hulls: boolean;
  /** Velocity ellipsoids in the bottom-left corner, drawn by EllipsoidInset. */
  ellipsoids: boolean;
}

const COLOR_IDLE = 0x94a3b8; // slate-400
const LEVEL_COLOR: Record<MonitorLevelValue, number> = {
  [MonitorLevel.unknown]: COLOR_IDLE,
  [MonitorLevel.ok]: 0x10b981, // emerald-500
  [MonitorLevel.warn]: 0xf59e0b, // amber-500
  [MonitorLevel.critical]: 0xef4444, // red-500
};
const COLOR_HULL = 0x22d3ee; // cyan-400
// Workspace box and line while not flagged: blue, so they read apart from the green collision lines.
const COLOR_WORKSPACE = 0x0ea5e9; // sky-500
const WORKSPACE_FILL_OPACITY = 0.07;
const WORKSPACE_EDGE_OPACITY = 0.35;
const FACE_LABELS = ['-x', '+x', '-y', '+y', '-z', '+z'];

const MARKER_RADIUS = 0.008; // [m]
// The ground plane of the simulation is a 5 m square: as a translucent slab it would only hide the robot.
const MAX_DRAWN_BOX_SIZE = 3; // [m]
// Drawn on top of the robot: a closest point is usually hidden behind a link.
const ON_TOP_RENDER_ORDER = 10;

// Distance labels keep their size on screen: height of a label as seen 1 m from the camera [m]. With the 45 deg field of
// view of the viewer, about 4 % of the view height.
const LABEL_SIZE = 0.034;
const LABEL_CANVAS = { width: 512, height: 64 };
const LABEL_FONT = 'ui-sans-serif, system-ui, sans-serif';
// A distance label shows only while the cursor is within this distance of its line, on screen [px].
const HOVER_DISTANCE_PX = 10;

/** Cursor position over the 3D view, in CSS pixels from its top-left corner, with the view's size. */
export interface ViewPointer {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Text on a dark pill with a level-coloured dot, always facing the camera, its left end at the sprite position. */
class DistanceLabel {
  readonly sprite: THREE.Sprite;
  private readonly canvas = document.createElement('canvas');
  private readonly texture: THREE.CanvasTexture;
  private text = '';
  private color = -1;

  constructor() {
    this.canvas.width = LABEL_CANVAS.width;
    this.canvas.height = LABEL_CANVAS.height;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.sprite = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: this.texture, depthTest: false, sizeAttenuation: false, transparent: true })
    );
    this.sprite.center.set(0, 0.5);
    this.sprite.scale.set((LABEL_SIZE * LABEL_CANVAS.width) / LABEL_CANVAS.height, LABEL_SIZE, 1);
    this.sprite.renderOrder = ON_TOP_RENDER_ORDER + 1;
  }

  set(text: string, color: number) {
    if (text === this.text && color === this.color) return;
    this.text = text;
    this.color = color;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    const { width, height } = LABEL_CANVAS;
    const left = 10; // gap between the line and the label
    const dot = 16;
    const pad = 14;
    let fontSize = 32;
    ctx.font = `600 ${fontSize}px ${LABEL_FONT}`;
    while (ctx.measureText(text).width > width - left - dot - 3 * pad && fontSize > 16) {
      fontSize -= 2;
      ctx.font = `600 ${fontSize}px ${LABEL_FONT}`;
    }
    const pillWidth = Math.min(ctx.measureText(text).width + dot + 3 * pad, width - left);
    const top = 6;
    const pillHeight = height - 2 * top;
    const r = pillHeight / 2;

    ctx.clearRect(0, 0, width, height);
    ctx.beginPath();
    ctx.moveTo(left + r, top);
    ctx.arcTo(left + pillWidth, top, left + pillWidth, top + pillHeight, r);
    ctx.arcTo(left + pillWidth, top + pillHeight, left, top + pillHeight, r);
    ctx.arcTo(left, top + pillHeight, left, top, r);
    ctx.arcTo(left, top, left + pillWidth, top, r);
    ctx.closePath();
    ctx.fillStyle = 'rgba(15, 23, 42, 0.85)'; // slate-900
    ctx.fill();

    ctx.beginPath();
    ctx.arc(left + pad + dot / 2, height / 2, dot / 2, 0, 2 * Math.PI);
    ctx.fillStyle = `#${color.toString(16).padStart(6, '0')}`;
    ctx.fill();

    ctx.fillStyle = '#f8fafc'; // slate-50
    ctx.textBaseline = 'middle';
    ctx.fillText(text, left + 2 * pad + dot, height / 2 + 1);
    this.texture.needsUpdate = true;
  }
}

/** A distance line: two closest points, the segment between them and a label shown on hover. */
interface LineMarker {
  line: THREE.Line;
  a: THREE.Mesh;
  b: THREE.Mesh;
  label: DistanceLabel;
  material: THREE.LineBasicMaterial | THREE.LineDashedMaterial;
  markerMaterial: THREE.MeshBasicMaterial;
  /** Its toggle group: a hidden group's lines are not hoverable. */
  group: THREE.Group;
}

/** The distance lines: one per collision check, and the tool to the workspace box. */
type LineKey = MonitorCheck | 'workspace';
const LINE_KEYS: readonly LineKey[] = [...MONITOR_CHECKS, 'workspace'];

/** Names on the distance labels, in the page language. */
export type CheckLabels = Record<LineKey, string>;

interface Hull {
  mesh: THREE.Mesh;
  link: string;
  /** Pose relative to the link frame, scale included. */
  linkFromHull: THREE.Matrix4;
}

const cmText = (v: number | null | undefined) =>
  v === null || v === undefined || !Number.isFinite(v) ? '—' : `${(v * 100).toFixed(1)} cm`;

function setPoint(target: THREE.Vector3, p: MonitorPoint): boolean {
  if (p[0] === null || p[1] === null || p[2] === null) return false;
  target.set(p[0], p[1], p[2]);
  return true;
}

/**
 * Everything the 3D view draws from the motion monitor: workspace box, one distance line per collision check, link tints and collision
 * model. Coordinates are plain ROS coordinates in the URDF root frame, since the group lives under `rosRoot`.
 * It survives a robot reload: it holds no objects inside the robot tree, only tinted material clones.
 */
export class MonitorOverlay {
  private readonly group = new THREE.Group();
  private readonly workspaceGroup = new THREE.Group();
  private readonly hullGroup = new THREE.Group();
  private readonly pairGroup = new THREE.Group();
  private readonly workspaceLineGroup = new THREE.Group();
  private readonly boxFillMaterial = new THREE.MeshBasicMaterial({
    color: COLOR_WORKSPACE,
    transparent: true,
    opacity: WORKSPACE_FILL_OPACITY,
    depthWrite: false,
    // Only the far walls: from outside, the near walls would wash over the robot.
    side: THREE.BackSide,
  });
  private readonly boxEdgeMaterial = new THREE.LineBasicMaterial({
    color: COLOR_WORKSPACE,
    transparent: true,
    opacity: WORKSPACE_EDGE_OPACITY,
  });
  private readonly hullMaterial = new THREE.MeshBasicMaterial({
    color: COLOR_HULL,
    transparent: true,
    opacity: 0.25,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  private readonly markers = {} as Record<LineKey, LineMarker>;
  private readonly markerGeometry = new THREE.SphereGeometry(MARKER_RADIUS, 12, 8);
  private readonly tmpA = new THREE.Vector3();
  private readonly tmpB = new THREE.Vector3();
  private readonly rootInverse = new THREE.Matrix4();
  private readonly tmpScreenA = new THREE.Vector3();
  private readonly tmpScreenB = new THREE.Vector3();
  private checkLabels: CheckLabels = { toolArm: 'Tool–arm', stand: 'Stand', arm: 'Arm', workspace: 'Workspace' };
  private pointer: ViewPointer | null = null;

  private config: BridgeMonitorConfigMessage | null = null;
  private robot: URDFRobot | null = null;
  private options: MonitorOverlayOptions = {
    collisionLines: true,
    workspaceLine: true,
    workspaceBox: true,
    tint: true,
    hulls: false,
    ellipsoids: false,
  };
  private hulls: Hull[] = [];
  private hullsBuilt = false;
  private hullGeneration = 0;

  private appliedSeq = -1;
  private wasFresh = false;
  /** Materials cloned for tinting, per link, created the first time a link is tinted. */
  private tintMaterials = new Map<string, THREE.MeshPhongMaterial[]>();
  private tintedLevels = new Map<string, MonitorLevelValue>();

  constructor(
    private readonly rosRoot: THREE.Group,
    private readonly bridgeUrl: string
  ) {
    LINE_KEYS.forEach((key) => {
      const isWorkspace = key === 'workspace';
      // The workspace line is dashed, so it reads apart from the collision lines whatever the levels.
      const material = isWorkspace
        ? new THREE.LineDashedMaterial({ color: COLOR_WORKSPACE, depthTest: false, dashSize: 0.025, gapSize: 0.015 })
        : new THREE.LineBasicMaterial({ color: COLOR_IDLE, depthTest: false });
      const markerMaterial = new THREE.MeshBasicMaterial({ color: COLOR_IDLE, depthTest: false });
      const geometry = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
      const marker: LineMarker = {
        line: new THREE.Line(geometry, material),
        a: new THREE.Mesh(this.markerGeometry, markerMaterial),
        b: new THREE.Mesh(this.markerGeometry, markerMaterial),
        label: new DistanceLabel(),
        material,
        markerMaterial,
        group: isWorkspace ? this.workspaceLineGroup : this.pairGroup,
      };
      // The line moves every frame: the bounding sphere computed for two zero points would cull it.
      marker.line.frustumCulled = false;
      marker.label.sprite.frustumCulled = false;
      marker.label.sprite.visible = false; // shown on hover only
      [marker.line, marker.a, marker.b].forEach((o) => {
        o.renderOrder = ON_TOP_RENDER_ORDER;
      });
      marker.group.add(marker.line, marker.a, marker.b, marker.label.sprite);
      this.markers[key] = marker;
    });

    this.group.add(this.workspaceGroup, this.hullGroup, this.pairGroup, this.workspaceLineGroup);
    this.pairGroup.visible = false;
    this.workspaceLineGroup.visible = false;
    this.hullGroup.visible = false;
    rosRoot.add(this.group);
  }

  setOptions(options: MonitorOverlayOptions) {
    this.options = options;
    this.workspaceGroup.visible = options.workspaceBox && (this.config?.workspace.enabled ?? false);
    this.hullGroup.visible = options.hulls;
    if (options.hulls) this.buildHulls();
    this.appliedSeq = -1; // re-evaluate what is drawn on the next frame
  }

  /** Where the cursor is over the 3D view; null when it left it. */
  setPointer(pointer: ViewPointer | null) {
    this.pointer = pointer;
  }

  /**
   * Shows the distance label of the line under the cursor, next to the cursor, and hides the others. Call once per
   * rendered frame, after update(): lines and camera move without new data. Returns whether a line is under the cursor.
   */
  updateHover(camera: THREE.Camera): boolean {
    let best: { key: LineKey; px: number; t: number } | null = null;
    const pointer = this.pointer;
    if (pointer) {
      // Both line groups sit directly under the overlay group, with no transform of their own.
      this.group.updateWorldMatrix(true, false);
      const toScreen = (target: THREE.Vector3, local: THREE.Vector3) => {
        target.copy(local).applyMatrix4(this.group.matrixWorld).project(camera);
        // Behind the camera: z > 1 after projection.
        if (target.z > 1) return false;
        target.set(((target.x + 1) / 2) * pointer.width, ((1 - target.y) / 2) * pointer.height, 0);
        return true;
      };
      LINE_KEYS.forEach((key) => {
        const marker = this.markers[key];
        if (!marker.group.visible || !marker.line.visible) return;
        if (!toScreen(this.tmpScreenA, marker.a.position) || !toScreen(this.tmpScreenB, marker.b.position)) return;
        // Distance from the cursor to the segment on screen, and where along it the nearest point is.
        const dx = this.tmpScreenB.x - this.tmpScreenA.x;
        const dy = this.tmpScreenB.y - this.tmpScreenA.y;
        const lengthSq = dx * dx + dy * dy;
        const t = lengthSq > 0
          ? Math.min(Math.max(((pointer.x - this.tmpScreenA.x) * dx + (pointer.y - this.tmpScreenA.y) * dy) / lengthSq, 0), 1)
          : 0;
        const px = Math.hypot(this.tmpScreenA.x + t * dx - pointer.x, this.tmpScreenA.y + t * dy - pointer.y);
        if (px <= HOVER_DISTANCE_PX && (!best || px < best.px)) best = { key, px, t };
      });
    }
    const hovered = best as { key: LineKey; px: number; t: number } | null;
    LINE_KEYS.forEach((key) => {
      const marker = this.markers[key];
      const show = hovered?.key === key;
      marker.label.sprite.visible = show;
      if (show && hovered) marker.label.sprite.position.lerpVectors(marker.a.position, marker.b.position, hovered.t);
    });
    return hovered !== null;
  }

  /** Names shown on the distance labels, in the page language. */
  setCheckLabels(labels: CheckLabels) {
    this.checkLabels = labels;
    this.appliedSeq = -1;
  }

  setRobot(robot: URDFRobot | null) {
    this.robot = robot;
    this.tintMaterials.clear();
    this.tintedLevels.clear();
    this.appliedSeq = -1;
  }

  setConfig(config: BridgeMonitorConfigMessage | null) {
    this.config = config;
    this.clearGroup(this.workspaceGroup);
    this.clearHulls();
    if (config) {
      this.buildWorkspace(config);
      if (this.options.hulls) this.buildHulls();
    }
    this.workspaceGroup.visible = this.options.workspaceBox && (config?.workspace.enabled ?? false);
    this.appliedSeq = -1;
  }

  /** Call once per rendered frame. */
  update(sample: MonitorSample | null) {
    this.syncHulls();

    const fresh =
      sample !== null &&
      Date.now() - sample.receivedAt < MONITOR_STALE_MS &&
      sample.status.level !== MonitorLevel.unknown;
    if (fresh === this.wasFresh && (!fresh || sample?.localSeq === this.appliedSeq)) return;
    this.wasFresh = fresh;
    this.appliedSeq = sample?.localSeq ?? -1;

    if (!fresh || !sample) {
      // No valid data: stale values must not look like live ones.
      this.pairGroup.visible = false;
      this.workspaceLineGroup.visible = false;
      this.setBoxColor(COLOR_IDLE);
      this.applyTints(new Map());
      return;
    }
    this.applyStatus(sample);
  }

  private applyStatus(sample: MonitorSample) {
    const { status } = sample;
    const thresholds = this.config?.thresholds.collision;
    const levelOf = (distance: number | null): MonitorLevelValue => {
      if (distance === null || !thresholds) return MonitorLevel.unknown;
      if (distance < thresholds[1]) return MonitorLevel.critical;
      if (distance < thresholds[0]) return MonitorLevel.warn;
      return MonitorLevel.ok;
    };

    // One line per collision check, between the closest points of its closest pair. Its label (distance in cm) shows on hover.
    this.pairGroup.visible = this.options.collisionLines;
    MONITOR_CHECKS.forEach((check) => {
      const pair = status.collision.checks[check];
      const valid = pair !== null && setPoint(this.tmpA, pair.pointA) && setPoint(this.tmpB, pair.pointB);
      const color = LEVEL_COLOR[levelOf(pair?.distance ?? null)];
      this.placeLine(this.markers[check], valid, color, `${this.checkLabels[check]}  ${cmText(pair?.distance)}`);
    });

    // Workspace: the tool against the box. Blue unless flagged, so it never reads as a collision line.
    const workspaceLevel = status.levels.workspace;
    const flagged = workspaceLevel === MonitorLevel.warn || workspaceLevel === MonitorLevel.critical;
    const workspaceColor = flagged ? LEVEL_COLOR[workspaceLevel] : COLOR_WORKSPACE;
    this.setBoxColor(workspaceColor);
    const enabled = this.config?.workspace.enabled ?? false;
    this.workspaceLineGroup.visible = this.options.workspaceLine && enabled;
    const { worstPoint, facePoint, margin, worstFace } = status.workspace;
    const validWorkspace = enabled && setPoint(this.tmpA, worstPoint) && setPoint(this.tmpB, facePoint);
    const face = FACE_LABELS[worstFace] ?? '';
    this.placeLine(
      this.markers.workspace,
      validWorkspace,
      workspaceColor,
      `${this.checkLabels.workspace}  ${cmText(margin)}  ${face}`
    );

    // Link tints: only what is flagged, the worst level per link.
    // The end-effector is one group: a flagged tool link tints every tool link. This matters for more than looks: only
    // pluvio_attach_link has a visual (its dae also draws the camera support and the D405), so tinting just
    // attach_camera_link or camera_depth_optical_frame would show nothing.
    const tints = new Map<string, MonitorLevelValue>();
    if (this.options.tint) {
      const toolLinks = this.config?.toolLinks ?? [];
      const raiseOne = (link: string, level: MonitorLevelValue) => {
        if (level >= MonitorLevel.warn && level > (tints.get(link) ?? 0)) tints.set(link, level);
      };
      const raise = (link: string, level: MonitorLevelValue) => {
        if (toolLinks.includes(link)) toolLinks.forEach((tool) => raiseOne(tool, level));
        else raiseOne(link, level);
      };
      MONITOR_CHECKS.forEach((check) => {
        const pair = status.collision.checks[check];
        if (!pair) return;
        const level = levelOf(pair.distance);
        raise(pair.a, level);
        raise(pair.b, level);
      });
      if (status.workspace.worstLink) raise(status.workspace.worstLink, workspaceLevel);
    }
    this.applyTints(tints);
  }

  /** Moves a distance line to tmpA - tmpB, or hides it when `valid` is false. */
  private placeLine(marker: LineMarker, valid: boolean, color: number, label: string) {
    [marker.line, marker.a, marker.b].forEach((o) => {
      o.visible = valid;
    });
    if (!valid) return;
    const positions = marker.line.geometry.getAttribute('position') as THREE.BufferAttribute;
    positions.setXYZ(0, this.tmpA.x, this.tmpA.y, this.tmpA.z);
    positions.setXYZ(1, this.tmpB.x, this.tmpB.y, this.tmpB.z);
    positions.needsUpdate = true;
    // Dashes follow the line length.
    if (marker.material instanceof THREE.LineDashedMaterial) marker.line.computeLineDistances();
    marker.a.position.copy(this.tmpA);
    marker.b.position.copy(this.tmpB);
    marker.material.color.setHex(color);
    marker.markerMaterial.color.setHex(color);
    marker.label.set(label, color);
  }

  private setBoxColor(color: number) {
    this.boxFillMaterial.color.setHex(color);
    this.boxEdgeMaterial.color.setHex(color);
  }

  private applyTints(tints: Map<string, MonitorLevelValue>) {
    const robot = this.robot;
    if (!robot) return;
    this.tintedLevels.forEach((_, link) => {
      if (!tints.has(link)) {
        this.linkMaterials(link).forEach((m) => m.emissive?.setHex(0x000000));
        this.tintedLevels.delete(link);
      }
    });
    tints.forEach((level, link) => {
      if (this.tintedLevels.get(link) === level) return;
      this.linkMaterials(link).forEach((m) => m.emissive?.setHex(LEVEL_COLOR[level]));
      this.tintedLevels.set(link, level);
    });
  }

  /**
   * The link's own materials, cloned on first use: named URDF materials are shared between links.
   * Only the link's visuals are walked: child links are nested below it, and traversing the link would tint the rest of
   * the arm as well.
   */
  private linkMaterials(linkName: string): THREE.MeshPhongMaterial[] {
    const cached = this.tintMaterials.get(linkName);
    if (cached) return cached;
    const materials: THREE.MeshPhongMaterial[] = [];
    const link = this.robot?.links[linkName];
    link?.children
      .filter((child) => (child as THREE.Object3D & { isURDFVisual?: boolean }).isURDFVisual)
      .forEach((visual) => {
        visual.traverse((o) => {
          const mesh = o as THREE.Mesh;
          if (!mesh.isMesh) return;
          const clone = (m: THREE.Material) => {
            const copy = m.clone() as THREE.MeshPhongMaterial;
            materials.push(copy);
            return copy;
          };
          mesh.material = Array.isArray(mesh.material) ? mesh.material.map(clone) : clone(mesh.material);
        });
      });
    this.tintMaterials.set(linkName, materials);
    return materials;
  }

  private buildWorkspace(config: BridgeMonitorConfigMessage) {
    const { workspace } = config;
    const [px, py, pz] = workspace.position;
    const [qx, qy, qz, qw] = workspace.quaternion;
    this.workspaceGroup.position.set(px, py, pz);
    this.workspaceGroup.quaternion.set(qx, qy, qz, qw);

    const size = new THREE.Vector3().fromArray(workspace.max).sub(new THREE.Vector3().fromArray(workspace.min));
    const center = new THREE.Vector3().fromArray(workspace.min).addScaledVector(size, 0.5);
    // A translucent volume with faint edges. Drawn before the lines and without depth writes, so it never hides them.
    const box = new THREE.BoxGeometry(size.x, size.y, size.z);
    const fill = new THREE.Mesh(box, this.boxFillMaterial);
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(box), this.boxEdgeMaterial);
    fill.position.copy(center);
    edges.position.copy(center);
    this.workspaceGroup.add(fill, edges);
  }

  /** Loaded only when first asked for: nobody needs these downloads just to see the robot. */
  private buildHulls() {
    const config = this.config;
    if (this.hullsBuilt || !config) return;
    this.hullsBuilt = true;
    const generation = this.hullGeneration;

    config.geometries.forEach((geometry) => {
      const linkFromHull = new THREE.Matrix4().compose(
        new THREE.Vector3().fromArray(geometry.position),
        new THREE.Quaternion().fromArray(geometry.quaternion),
        new THREE.Vector3().fromArray(geometry.scale)
      );
      const add = (shape: THREE.BufferGeometry) => {
        // The config changed while this was downloading.
        if (generation !== this.hullGeneration) {
          shape.dispose();
          return;
        }
        const mesh = new THREE.Mesh(shape, this.hullMaterial);
        mesh.matrixAutoUpdate = false;
        this.hullGroup.add(mesh);
        this.hulls.push({ mesh, link: geometry.link, linkFromHull });
      };

      if (geometry.meshUri) {
        new STLLoader().load(
          `${this.bridgeUrl}/mesh?uri=${encodeURIComponent(geometry.meshUri)}`,
          add,
          undefined,
          (err) => console.warn(`MonitorOverlay: cannot load hull ${geometry.meshUri}`, err)
        );
      } else if (Math.max(...geometry.boxSize) <= MAX_DRAWN_BOX_SIZE) {
        // Box primitives have scale 1 and their size in the geometry.
        add(new THREE.BoxGeometry(geometry.boxSize[0], geometry.boxSize[1], geometry.boxSize[2]));
      }
    });
  }

  /** Hull poses follow the links. They are not children of the links, or "fit robot in view" would measure them. */
  private syncHulls() {
    if (!this.options.hulls || !this.robot || this.hulls.length === 0) return;
    this.rosRoot.updateWorldMatrix(true, false);
    this.robot.updateMatrixWorld(true);
    this.rootInverse.copy(this.rosRoot.matrixWorld).invert();
    this.hulls.forEach(({ mesh, link, linkFromHull }) => {
      const parent = this.robot?.links[link];
      if (!parent) {
        mesh.matrix.copy(linkFromHull);
      } else {
        mesh.matrix.multiplyMatrices(this.rootInverse, parent.matrixWorld).multiply(linkFromHull);
      }
      mesh.matrixWorldNeedsUpdate = true;
    });
  }

  private clearHulls() {
    this.hullGeneration++;
    this.hullsBuilt = false;
    this.hulls = [];
    this.clearGroup(this.hullGroup);
  }

  private clearGroup(group: THREE.Group) {
    [...group.children].forEach((child) => {
      group.remove(child);
      (child as THREE.Mesh).geometry?.dispose();
    });
  }
}
