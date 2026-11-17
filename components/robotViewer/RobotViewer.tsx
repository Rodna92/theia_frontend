'use client';

import { useEffect, useRef, type MutableRefObject } from 'react';
import { useTranslations } from 'next-intl';
import { IconFocusCentered } from '@tabler/icons-react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { ColladaLoader } from 'three/examples/jsm/loaders/ColladaLoader.js';
import URDFLoader, { type URDFRobot } from 'urdf-loader';
import type { BridgeMonitorConfigMessage, JointSample, MonitorSample } from '@/client/types/robotBridge';
import { MonitorOverlay, type CheckLabels, type MonitorOverlayOptions } from './monitorOverlay';
import { EllipsoidInset, type EllipsoidLabels } from './ellipsoidInset';

export type RobotModelState =
  | { kind: 'idle' }                       // no description available yet
  | { kind: 'loading' }
  | { kind: 'ready'; meshErrors: number }
  | { kind: 'error'; message: string };

interface RobotViewerProps {
  /** HTTP base URL of ft_web_bridge, e.g. "http://localhost:9091". */
  bridgeUrl: string;
  /** Robot description revision announced by the bridge; the model (re)loads when it changes. 0 = none yet. */
  descriptionRev: number;
  /** Latest joint sample, written by useRobotBridge at full rate. */
  jointsRef: MutableRefObject<JointSample | null>;
  /** False when the data is stale (bridge disconnected / no joint states): the robot is drawn greyed out. */
  live: boolean;
  onModelState?: (state: RobotModelState) => void;
  /** Latest motion monitor status, written by useRobotBridge at full rate. */
  monitorRef: MutableRefObject<MonitorSample | null>;
  monitorConfig: BridgeMonitorConfigMessage | null;
  /** What to draw over the robot from the monitor data. */
  overlayOptions: MonitorOverlayOptions;
}

/** Frees GPU memory held by an object tree (geometries, materials, textures). */
function dispose(obj: THREE.Object3D) {
  obj.traverse((o) => {
    const mesh = o as THREE.Mesh;
    mesh.geometry?.dispose();
    const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
    (Array.isArray(mat) ? mat : mat ? [mat] : []).forEach((m) => {
      Object.values(m).forEach((v) => {
        if (v instanceof THREE.Texture) v.dispose();
      });
      m.dispose();
    });
  });
}

/**
 * Live 3D view of the robot described by ft_web_bridge.
 * Pure rendering: it does not open the WebSocket itself (that is useRobotBridge's job), so it can be embedded in
 * any page that has the bridge state.
 */
export function RobotViewer({
  bridgeUrl,
  descriptionRev,
  jointsRef,
  live,
  onModelState,
  monitorRef,
  monitorConfig,
  overlayOptions,
}: RobotViewerProps) {
  const t = useTranslations('robotViewer');
  const mountRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<{
    rosRoot: THREE.Group;
    camera: THREE.PerspectiveCamera;
    controls: OrbitControls;
  } | null>(null);
  const robotRef = useRef<URDFRobot | null>(null);
  const overlayRef = useRef<MonitorOverlay | null>(null);
  const appliedSeqRef = useRef(-1);
  const onModelStateRef = useRef(onModelState);
  onModelStateRef.current = onModelState;
  // Names on the distance lines, in the page language. Also in a ref, so a new scene picks them up.
  const checkLabels: CheckLabels = {
    toolArm: t('monitor.checks.toolArm'),
    stand: t('monitor.checks.stand'),
    arm: t('monitor.checks.arm'),
    workspace: t('monitor.workspace.lineLabel'),
  };
  const checkLabelsRef = useRef(checkLabels);
  checkLabelsRef.current = checkLabels;
  const ellipsoidLabels: EllipsoidLabels = {
    position: t('monitor.ellipsoids.position'),
    orientation: t('monitor.ellipsoids.orientation'),
  };
  const ellipsoidLabelsRef = useRef(ellipsoidLabels);
  ellipsoidLabelsRef.current = ellipsoidLabels;
  const insetRef = useRef<EllipsoidInset | null>(null);
  // Read when the scene is (re)built, so a new inset starts with the current toggle.
  const overlayOptionsRef = useRef(overlayOptions);
  overlayOptionsRef.current = overlayOptions;

  // ---- Scene setup: once per mount -------------------------------------------------------------------------------
  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 100);
    camera.position.set(2.2, 1.6, 2.2);
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(window.devicePixelRatio);
    mount.appendChild(renderer.domElement);

    scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 2.0);
    sun.position.set(3, 6, 4);
    scene.add(sun);
    const fill = new THREE.DirectionalLight(0xffffff, 0.6);
    fill.position.set(-4, 2, -3);
    scene.add(fill);

    // Ground grid: three.js GridHelper lies in its XZ plane = the ROS XY plane (floor). 1 cell = 10 cm.
    scene.add(new THREE.GridHelper(4, 40, 0x64748b, 0x334155));

    // ROS is Z-up, three.js is Y-up: everything ROS goes inside this group, rotated -90 deg about X.
    // Inside it, coordinates are plain ROS coordinates (metres, X forward, Y left, Z up).
    const rosRoot = new THREE.Group();
    rosRoot.rotation.x = -Math.PI / 2;
    rosRoot.add(new THREE.AxesHelper(0.3)); // world frame: X red, Y green, Z blue
    scene.add(rosRoot);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 0.6, 0);
    controls.enableDamping = true;
    sceneRef.current = { rosRoot, camera, controls };
    const overlay = new MonitorOverlay(rosRoot, bridgeUrl);
    overlay.setCheckLabels(checkLabelsRef.current);
    overlayRef.current = overlay;
    const inset = new EllipsoidInset(mount);
    inset.setLabels(ellipsoidLabelsRef.current);
    inset.setVisible(overlayOptionsRef.current.ellipsoids);
    insetRef.current = inset;

    const resize = () => {
      const { clientWidth: w, clientHeight: h } = mount;
      renderer.setSize(w, h);
      camera.aspect = w / Math.max(h, 1);
      camera.updateProjectionMatrix();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(mount);
    resize();

    // The cursor, for the distance labels shown on hover.
    const canvas = renderer.domElement;
    const onPointerMove = (e: PointerEvent) => {
      const box = canvas.getBoundingClientRect();
      overlay.setPointer({ x: e.clientX - box.left, y: e.clientY - box.top, width: box.width, height: box.height });
    };
    const onPointerLeave = () => overlay.setPointer(null);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerleave', onPointerLeave);
    let hovering = false;

    // Render loop: once per screen refresh. Applies the newest joint sample if there is one.
    let raf = 0;
    const loop = () => {
      const robot = robotRef.current;
      const sample = jointsRef.current;
      if (robot && sample && sample.seq !== appliedSeqRef.current) {
        sample.names.forEach((name, i) => {
          const value = sample.positions[i];
          if (value !== null && value !== undefined) robot.setJointValue(name, value);
        });
        appliedSeqRef.current = sample.seq;
      }
      overlay.update(monitorRef.current);
      const hoverNow = overlay.updateHover(camera);
      if (hoverNow !== hovering) {
        hovering = hoverNow;
        canvas.style.cursor = hovering ? 'pointer' : '';
      }
      controls.update();
      renderer.render(scene, camera);
      inset.update(monitorRef.current);
      inset.render(renderer, camera, controls.target);
      raf = requestAnimationFrame(loop);
    };
    loop();

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      controls.dispose();
      inset.dispose();
      insetRef.current = null;
      dispose(scene);
      renderer.dispose();
      renderer.domElement.remove();
      sceneRef.current = null;
      robotRef.current = null;
      overlayRef.current = null;
    };
  }, [jointsRef, monitorRef, bridgeUrl]);

  // ---- Monitor overlay: what is checked and what to draw -------------------------------------------------------
  useEffect(() => {
    overlayRef.current?.setConfig(monitorConfig);
  }, [monitorConfig]);

  useEffect(() => {
    overlayRef.current?.setOptions(overlayOptions);
    insetRef.current?.setVisible(overlayOptions.ellipsoids);
  }, [overlayOptions]);

  const { position: positionLabel, orientation: orientationLabel } = ellipsoidLabels;
  useEffect(() => {
    insetRef.current?.setLabels({ position: positionLabel, orientation: orientationLabel });
  }, [positionLabel, orientationLabel]);

  const { toolArm, stand, arm, workspace } = checkLabels;
  useEffect(() => {
    overlayRef.current?.setCheckLabels({ toolArm, stand, arm, workspace });
  }, [toolArm, stand, arm, workspace]);

  // ---- Robot model: (re)load whenever the description revision changes -----------------------------------------
  useEffect(() => {
    const s = sceneRef.current;
    if (!s) return;
    if (descriptionRev <= 0) {
      onModelStateRef.current?.({ kind: 'idle' });
      return;
    }
    let cancelled = false;
    onModelStateRef.current?.({ kind: 'loading' });

    const meshUrl = (uri: string) => `${bridgeUrl}/mesh?uri=${encodeURIComponent(uri)}`;

    fetch(`${bridgeUrl}/robot_description`, { cache: 'no-store' })
      .then(async (res) => {
        if (!res.ok) throw new Error(`${res.status} ${(await res.text()).trim()}`);
        return res.text();
      })
      .then((urdf) => {
        if (cancelled) return;
        let pending = 0;
        let meshErrors = 0;
        let parsed = false;
        const maybeReady = () => {
          if (!cancelled && parsed && pending === 0) {
            onModelStateRef.current?.({ kind: 'ready', meshErrors });
            appliedSeqRef.current = -1; // re-apply the current pose to the new model
            overlayRef.current?.setRobot(robotRef.current); // its meshes exist only now
            fitView();
          }
        };

        const loader = new URDFLoader();
        // Keep mesh URIs exactly as written in the URDF (package://... or file://...): the bridge resolves both.
        loader.packages = (pkg: string) => `package://${pkg}`;
        loader.loadMeshCb = (uri, manager, material, done) => {
          pending++;
          const finish = (obj: THREE.Object3D | null, err?: unknown) => {
            if (err || !obj) {
              meshErrors++;
              console.warn(`RobotViewer: cannot load mesh ${uri}`, err);
            }
            if (!cancelled && obj) done(obj);
            pending--;
            maybeReady();
          };
          const url = meshUrl(uri);
          if (/\.stl$/i.test(uri)) {
            new STLLoader(manager).load(
              url,
              (geom) => finish(new THREE.Mesh(geom, material ?? new THREE.MeshStandardMaterial({ color: 0x9ca3af }))),
              undefined,
              (err) => finish(null, err)
            );
          } else if (/\.dae$/i.test(uri)) {
            new ColladaLoader(manager).load(
              url,
              (dae) => finish(dae ? dae.scene : null),
              undefined,
              (err) => finish(null, err)
            );
          } else {
            finish(null, new Error('unsupported mesh format'));
          }
        };

        const robot = loader.parse(urdf);
        if (robotRef.current) {
          overlayRef.current?.setRobot(null);
          s.rosRoot.remove(robotRef.current);
          dispose(robotRef.current);
        }
        robotRef.current = robot;
        s.rosRoot.add(robot);
        parsed = true;
        maybeReady();
      })
      .catch((err: unknown) => {
        if (!cancelled) onModelStateRef.current?.({ kind: 'error', message: String(err instanceof Error ? err.message : err) });
      });

    return () => {
      cancelled = true;
    };
    // fitView only reads refs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridgeUrl, descriptionRev]);

  // Centre the robot and zoom so it fills the view.
  const fitView = () => {
    const s = sceneRef.current;
    const robot = robotRef.current;
    if (!s || !robot) return;
    const box = new THREE.Box3().setFromObject(robot);
    if (box.isEmpty()) return;
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const { camera, controls } = s;
    const vFov = THREE.MathUtils.degToRad(camera.fov);
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * camera.aspect);
    const dist = (Math.max(sphere.radius, 0.1) / Math.sin(Math.min(vFov, hFov) / 2)) * 1.1;
    const dir = camera.position.clone().sub(controls.target).normalize();
    controls.target.copy(sphere.center);
    camera.position.copy(sphere.center).addScaledVector(dir, dist);
    controls.update();
  };

  return (
    <div className="relative w-full h-full">
      <div
        ref={mountRef}
        className={`relative w-full h-full transition-[filter] duration-300 ${live ? '' : 'grayscale opacity-60'}`}
      />
      <button
        onClick={fitView}
        className="absolute top-3 right-3 p-2 rounded-lg border border-slate-200/50 dark:border-white/10 bg-white/70 dark:bg-slate-900/70 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300"
        title={t('fitView')}
        aria-label={t('fitView')}
      >
        <IconFocusCentered size={18} />
      </button>
    </div>
  );
}
