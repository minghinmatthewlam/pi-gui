import * as THREE from "three";
import { GameLoop, type FrameCallback } from "./GameLoop";
import { GameState } from "./GameState";

const PALETTE = {
  background: 0x0e161b,
  floor: 0x1b2a33,
  gridMajor: 0x2a9d8f,
  gridMinor: 0x1b2a33,
  amber: 0xe9c46a,
  teal: 0x2a9d8f,
  cream: 0xf2ead9,
} as const;

const TARGET_POSITIONS: ReadonlyArray<readonly [number, number, number]> = [
  [0, 1, 0],
  [-2.1, 1, 0],
  [2.1, 1, 0],
];

const PILLARS: ReadonlyArray<readonly [number, number]> = [
  [-4.2, -2.2],
  [4.2, -2.2],
  [-4.2, 2.2],
  [4.2, 2.2],
];

function requireElement<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Missing required element: ${selector}`);
  return element;
}

export class GameApp {
  readonly #canvas: HTMLCanvasElement;
  readonly #scoreLabel: HTMLElement;
  readonly #statusLabel: HTMLElement;
  readonly #state = new GameState();
  readonly #renderer: THREE.WebGLRenderer;
  readonly #scene = new THREE.Scene();
  readonly #camera = new THREE.PerspectiveCamera(50, 1, 0.1, 60);
  readonly #target: THREE.Mesh;
  readonly #raycaster = new THREE.Raycaster();
  readonly #pointer = new THREE.Vector2();
  readonly #loop: GameLoop;
  readonly #resizeObserver: ResizeObserver;
  #lastStatus = "";
  #disposed = false;

  constructor(canvas: HTMLCanvasElement) {
    this.#canvas = canvas;
    this.#scoreLabel = requireElement<HTMLElement>("#score-label");
    this.#statusLabel = requireElement<HTMLElement>("#status-label");

    this.#renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: "high-performance",
    });
    this.#renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.#renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.#renderer.toneMappingExposure = 1.05;
    this.#renderer.shadowMap.enabled = true;
    this.#renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.#scene.background = new THREE.Color(PALETTE.background);
    this.#camera.position.set(0, 2.7, 6.2);
    this.#camera.lookAt(0, 0.85, 0);

    const hemi = new THREE.HemisphereLight(PALETTE.cream, PALETTE.floor, 1.5);
    this.#scene.add(hemi);

    const sun = new THREE.DirectionalLight(PALETTE.cream, 2.2);
    sun.position.set(4.5, 7, 3.5);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.camera.near = 1;
    sun.shadow.camera.far = 24;
    this.#scene.add(sun);

    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(18, 18),
      new THREE.MeshStandardMaterial({ color: PALETTE.floor, roughness: 0.92 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    this.#scene.add(floor);

    const grid = new THREE.GridHelper(18, 18, PALETTE.gridMajor, PALETTE.gridMinor);
    grid.position.y = 0.01;
    this.#scene.add(grid);

    const pillarGeometry = new THREE.BoxGeometry(0.38, 2.4, 0.38);
    const pillarMaterial = new THREE.MeshStandardMaterial({
      color: PALETTE.teal,
      roughness: 0.5,
      metalness: 0.15,
    });
    for (const [x, z] of PILLARS) {
      const pillar = new THREE.Mesh(pillarGeometry, pillarMaterial);
      pillar.position.set(x, 1.2, z);
      pillar.castShadow = true;
      pillar.receiveShadow = true;
      this.#scene.add(pillar);
    }

    this.#target = new THREE.Mesh(
      new THREE.BoxGeometry(1.3, 1.3, 1.3),
      new THREE.MeshStandardMaterial({
        color: PALETTE.amber,
        emissive: PALETTE.amber,
        emissiveIntensity: 0.22,
        roughness: 0.38,
        metalness: 0.15,
      }),
    );
    this.#target.castShadow = true;
    this.#scene.add(this.#target);
    this.#placeTarget();

    this.#loop = new GameLoop(this.#frame);
    this.#resizeObserver = new ResizeObserver(this.#resize);
    this.#resizeObserver.observe(this.#canvas);

    canvas.addEventListener("pointerdown", this.#onPointerDown);
    window.addEventListener("keydown", this.#onKeyDown);
    document.addEventListener("visibilitychange", this.#onVisibilityChange);

    this.#resize();
    this.#syncHud();
    document.body.dataset.ready = "false";
    this.#syncDiagnostics();
  }

  start(): void {
    if (this.#disposed) return;
    this.#renderer.render(this.#scene, this.#camera);
    this.#loop.start();
    document.body.dataset.ready = "true";
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#loop.stop();
    this.#resizeObserver.disconnect();
    this.#canvas.removeEventListener("pointerdown", this.#onPointerDown);
    window.removeEventListener("keydown", this.#onKeyDown);
    document.removeEventListener("visibilitychange", this.#onVisibilityChange);
    this.#scene.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      object.geometry.dispose();
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of materials) material.dispose();
    });
    this.#renderer.dispose();
    delete document.body.dataset.ready;
  }

  readonly #frame: FrameCallback = (delta, elapsed) => {
    this.#target.rotation.y += delta * 0.9;
    this.#target.rotation.x = Math.sin(elapsed * 0.7) * 0.08;
    this.#target.position.y = 1 + Math.sin(elapsed * 2.3) * 0.1;
    this.#renderer.render(this.#scene, this.#camera);
  };

  readonly #onPointerDown = (event: PointerEvent): void => {
    if (this.#state.outcome !== "playing") return;
    const rect = this.#canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    this.#pointer.set(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.#camera.updateMatrixWorld();
    this.#raycaster.setFromCamera(this.#pointer, this.#camera);
    const hits = this.#raycaster.intersectObject(this.#target, false);
    if (hits.length > 0 && this.#state.collect()) {
      this.#placeTarget();
      this.#syncHud();
    }
  };

  readonly #onKeyDown = (event: KeyboardEvent): void => {
    if (event.code !== "KeyR") return;
    this.#state.reset();
    this.#placeTarget();
    this.#syncHud();
  };

  readonly #onVisibilityChange = (): void => {
    if (this.#disposed) return;
    if (document.hidden) this.#loop.stop();
    else this.#loop.start();
  };

  readonly #resize = (): void => {
    const width = Math.max(1, this.#canvas.clientWidth);
    const height = Math.max(1, this.#canvas.clientHeight);
    this.#renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.#renderer.setSize(width, height, false);
    this.#camera.aspect = width / height;
    this.#camera.updateProjectionMatrix();
  };

  #placeTarget(): void {
    const raw = TARGET_POSITIONS[this.#state.score];
    const position: readonly [number, number, number] = raw ?? [0, 1, 0];
    this.#target.position.set(position[0], position[1], position[2]);
  }

  #syncHud(): void {
    document.body.dataset.phase = this.#state.outcome === "won" ? "victory" : "playing";
    const score = this.#state.score;
    this.#scoreLabel.textContent = `${score} / ${this.#state.target}`;
    this.#scoreLabel.dataset.score = String(score);
    this.#canvas.dataset.score = String(score);
    const status = this.#state.outcome === "won" ? "WON · PRESS R" : "CLICK THE LUMEN CUBE";
    if (status !== this.#lastStatus) {
      this.#statusLabel.textContent = status;
      this.#lastStatus = status;
    }
  }

  #syncDiagnostics(): void {
    const target = window as unknown as {
      __gameDiagnostics?: { snapshot: () => Record<string, number | string> };
    };
    target.__gameDiagnostics = {
      snapshot: () => {
        const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } })
          .memory;
        return {
          phase: document.body.dataset.phase ?? "playing",
          drawCalls: Math.max(1, this.#renderer.info.render.calls),
          triangles: Math.max(1, this.#renderer.info.render.triangles),
          heapMB: memory ? Math.max(0.01, memory.usedJSHeapSize / (1024 * 1024)) : 0.01,
        };
      },
    };
  }
}
