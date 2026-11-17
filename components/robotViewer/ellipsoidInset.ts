import * as THREE from 'three';
import { MonitorLevel, type MonitorSample } from '@/client/types/robotBridge';
import { MONITOR_STALE_MS } from './hooks/useRobotBridge';

type Kind = 'position' | 'orientation';
const KINDS: readonly Kind[] = ['position', 'orientation'];

/** Captions of the two panels, in the page language. */
export type EllipsoidLabels = Record<Kind, string>;

// Two square panels in the bottom-left corner of the 3D view [CSS px].
const PANEL = { maxSize: 170, heightFraction: 0.3, margin: 12, gap: 8 };
const BACKGROUND = { color: 0x0f172a, alpha: 0.55 }; // slate-900
const COLORS: Record<Kind, number> = { position: 0x6366f1, orientation: 0xec4899 }; // indigo-500, pink-500
// The largest semi-axis seen so far is drawn with this radius: the panel camera sees about +-1.07 at its distance.
const DISPLAY_RADIUS = 0.85;
const CAMERA_DISTANCE = 4;

interface Panel {
  group: THREE.Group;
  ellipsoid: THREE.Mesh;
  /** The newest status had a valid ellipsoid for this panel. */
  valid: boolean;
  /** Largest semi-axis seen since the panel was created: the fixed scale, so a collapsing ellipsoid shows as such. */
  reference: number;
  box: HTMLDivElement;
  caption: HTMLDivElement;
}

/**
 * The velocity manipulability ellipsoids of the end-effector, position and orientation, each in its own small panel in
 * the bottom-left corner. The panels look from the same direction as the main camera, so the axes read the same way as
 * in the main view. Rendered into the main renderer with scissor viewports, after the main scene.
 */
export class EllipsoidInset {
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(30, 1, 0.1, 20);
  private readonly panels = {} as Record<Kind, Panel>;
  private readonly overlay = document.createElement('div');
  private readonly tmpDirection = new THREE.Vector3();
  private readonly tmpSize = new THREE.Vector2();
  private readonly tmpColor = new THREE.Color();
  private labels: EllipsoidLabels = { position: 'Position', orientation: 'Orientation' };
  private visible = false;
  private appliedSeq = -1;
  private wasFresh = false;
  private layoutKey = '';

  constructor(container: HTMLElement) {
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x334155, 1.8));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(2, 4, 3);
    this.scene.add(sun);

    // Captions are HTML above the canvas; the panels' background is cleared into the canvas itself.
    this.overlay.style.cssText = 'position:absolute;inset:0;pointer-events:none;display:none;';
    container.appendChild(this.overlay);

    KINDS.forEach((kind) => {
      // ROS is Z-up, three.js Y-up: the same rotation as the main view's rosRoot.
      const group = new THREE.Group();
      group.rotation.x = -Math.PI / 2;
      const ellipsoid = new THREE.Mesh(
        new THREE.SphereGeometry(1, 40, 20),
        new THREE.MeshPhongMaterial({ color: COLORS[kind], transparent: true, opacity: 0.75, shininess: 40 })
      );
      // World axes for reference: X red, Y green, Z blue, as in the main view.
      group.add(ellipsoid, new THREE.AxesHelper(DISPLAY_RADIUS * 1.15));
      group.visible = false;
      this.scene.add(group);

      const box = document.createElement('div');
      box.style.cssText = 'position:absolute;border-radius:6px;border:1px solid rgba(148,163,184,0.35);';
      const caption = document.createElement('div');
      caption.style.cssText =
        'position:absolute;left:6px;top:4px;right:6px;font:600 11px ui-sans-serif,system-ui,sans-serif;' +
        'color:#f8fafc;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
      box.appendChild(caption);
      this.overlay.appendChild(box);
      this.panels[kind] = { group, ellipsoid, valid: false, reference: 0, box, caption };
    });
  }

  setVisible(visible: boolean) {
    this.visible = visible;
    this.overlay.style.display = visible ? 'block' : 'none';
  }

  setLabels(labels: EllipsoidLabels) {
    this.labels = labels;
    this.appliedSeq = -1;
  }

  /** Call once per rendered frame: takes the newest status, if any. */
  update(sample: MonitorSample | null) {
    const fresh =
      sample !== null &&
      Date.now() - sample.receivedAt < MONITOR_STALE_MS &&
      sample.status.level !== MonitorLevel.unknown;
    if (fresh === this.wasFresh && (!fresh || sample?.localSeq === this.appliedSeq)) return;
    this.wasFresh = fresh;
    this.appliedSeq = sample?.localSeq ?? -1;

    const singularity = sample?.status.singularity;
    KINDS.forEach((kind) => {
      const panel = this.panels[kind];
      const data = singularity?.ellipsoids[kind];
      const inverse =
        kind === 'position' ? singularity?.inverseConditionPosition : singularity?.inverseConditionOrientation;
      const axes = data?.axes;
      const valid =
        fresh && axes !== undefined && axes.every((a) => a !== null) && data?.quaternion.length === 4;
      panel.valid = valid;
      const value = valid && inverse !== null && inverse !== undefined ? inverse.toFixed(2) : '—';
      panel.caption.textContent = `${this.labels[kind]} · 1/κ ${value}`;
      if (!valid || !axes || !data) return;

      const [ax, ay, az] = axes as number[];
      panel.reference = Math.max(panel.reference, ax, ay, az);
      const scale = panel.reference > 0 ? DISPLAY_RADIUS / panel.reference : 0;
      // A flat axis would make a degenerate mesh: keep a sliver so the shape still reads.
      const sliver = 0.01;
      panel.ellipsoid.scale.set(
        Math.max(ax * scale, sliver),
        Math.max(ay * scale, sliver),
        Math.max(az * scale, sliver)
      );
      const [qx, qy, qz, qw] = data.quaternion;
      panel.ellipsoid.quaternion.set(qx, qy, qz, qw);
    });
  }

  /** Draws the panels on top of what the renderer already holds. The main camera sets the viewing direction. */
  render(renderer: THREE.WebGLRenderer, mainCamera: THREE.Camera, target: THREE.Vector3) {
    if (!this.visible) return;
    renderer.getSize(this.tmpSize);
    const { x: width, y: height } = this.tmpSize;
    const size = Math.max(60, Math.round(Math.min(PANEL.maxSize, height * PANEL.heightFraction)));
    this.layout(size);

    // Look from where the main camera looks, at a fixed distance.
    this.tmpDirection.copy(mainCamera.position).sub(target);
    if (this.tmpDirection.lengthSq() < 1e-12) this.tmpDirection.set(0, 0, 1);
    this.camera.position.copy(this.tmpDirection.normalize().multiplyScalar(CAMERA_DISTANCE));
    this.camera.up.copy(mainCamera.up);
    this.camera.lookAt(0, 0, 0);

    const autoClear = renderer.autoClear;
    renderer.getClearColor(this.tmpColor);
    const clearAlpha = renderer.getClearAlpha();
    renderer.autoClear = false;
    renderer.setScissorTest(true);
    renderer.setClearColor(BACKGROUND.color, BACKGROUND.alpha);

    KINDS.forEach((kind, i) => {
      const x = PANEL.margin + i * (size + PANEL.gap);
      // Viewport and scissor count from the bottom-left corner.
      renderer.setViewport(x, PANEL.margin, size, size);
      renderer.setScissor(x, PANEL.margin, size, size);
      renderer.clear();
      if (!this.panels[kind].valid) return;
      // Only this panel's ellipsoid in this viewport.
      KINDS.forEach((k) => {
        this.panels[k].group.visible = k === kind;
      });
      renderer.render(this.scene, this.camera);
    });

    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, width, height);
    renderer.setClearColor(this.tmpColor, clearAlpha);
    renderer.autoClear = autoClear;
  }

  dispose() {
    this.overlay.remove();
    KINDS.forEach((kind) => {
      const { ellipsoid } = this.panels[kind];
      ellipsoid.geometry.dispose();
      (ellipsoid.material as THREE.Material).dispose();
    });
  }

  /** Places the HTML caption boxes over the panels, only when their size changes. */
  private layout(size: number) {
    const key = String(size);
    if (key === this.layoutKey) return;
    this.layoutKey = key;
    KINDS.forEach((kind, i) => {
      const { box } = this.panels[kind];
      box.style.left = `${PANEL.margin + i * (size + PANEL.gap)}px`;
      box.style.bottom = `${PANEL.margin}px`;
      box.style.width = `${size}px`;
      box.style.height = `${size}px`;
    });
  }
}
