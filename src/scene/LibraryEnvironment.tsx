import React, { useRef, useEffect, useLayoutEffect, useMemo } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { SavedBook } from '../db';
import {
  SHELF_HEIGHT_GAP,
  SHELF_DEPTH,
  SHELF_THICKNESS,
  SHELF_WIDTH,
  BOOK_GAP,
  computeAdaptiveShelfFraming,
  getBookDimensions
} from '../books/bookUtils';
import {
  getLibraryPMREMEnvironment,
  getSharedBokehTexture,
  getSharedFloorAssets,
  getSharedLightPoolTexture,
  getSharedWoodAssets
} from './pbrAssets';
import { audioManager } from '../audio/SoundSystem';
import { BronzeChristmasTreeBookend } from './FestiveHolidaySkin';
import type { QualityProfile } from './devicePerformance';

export type LampMood = 'warm' | 'bright' | 'candle';

// Warm obsidian / espresso dark palette (zero blue hues!) & warm oatmeal/limestone light palette (less stark white!)
const DARK_BG = new THREE.Color('#0e0b09');
const LIGHT_BG = new THREE.Color('#e3d8c7');
const SCRATCH_COLOR = new THREE.Color();

const DARK_CURTAIN = new THREE.Color('#0e0b09');
const LIGHT_CURTAIN = new THREE.Color('#dcd0be');

const DARK_BRASS = new THREE.Color('#a68b6b');
const LIGHT_BRASS = new THREE.Color('#9e8260');

const DARK_AMB = new THREE.Color('#b09c86');
const LIGHT_AMB = new THREE.Color('#f7ebd9');

const DARK_DIR = new THREE.Color('#fff8ed');
const LIGHT_DIR = new THREE.Color('#fff1da');

const CANDLE_DIR = new THREE.Color('#ffcf8c');

const INSP_DARK = new THREE.Color('#fffaf0');
const INSP_LIGHT = new THREE.Color('#fff6ec');

// Lighter, richer medium-roasted walnut in dark mode; warm natural honey-oak (not white!) in light mode
const DARK_WOOD_TINT = new THREE.Color('#6e5039');
const LIGHT_WOOD_TINT = new THREE.Color('#c2a07d');

const DARK_BACK_TINT = new THREE.Color('#4a3525');
const LIGHT_BACK_TINT = new THREE.Color('#ad8b68');

const DARK_TRIM_ACCENT = new THREE.Color('#8c6b4d');
const LIGHT_TRIM_ACCENT = new THREE.Color('#9a7958');

const DARK_FLOOR_TINT = new THREE.Color('#423022');
const LIGHT_FLOOR_TINT = new THREE.Color('#ccb396');

const LAMP_OFF_COLOR = new THREE.Color('#473d34');
const PUCK_OFF_COLOR = new THREE.Color('#2c241d');
const PUCK_ON_COLOR = new THREE.Color('#fff7df');

const VEC_ZERO = new THREE.Vector3(0, 0, 0);
const SCRATCH_VEC_A = new THREE.Vector3();
const SCRATCH_VEC_B = new THREE.Vector3();
const SCRATCH_VEC_C = new THREE.Vector3();
const SCRATCH_VEC_D = new THREE.Vector3();

export function SceneThemeController({
  theme,
  themeProgressRef,
  shadowActivityKey,
  shadowsEnabled = true
}: {
  theme: 'dark' | 'light';
  themeProgressRef: React.MutableRefObject<number>;
  shadowActivityKey?: string;
  shadowsEnabled?: boolean;
}) {
  const { gl } = useThree();
  const envTex = useMemo(() => getLibraryPMREMEnvironment(gl), [gl]);
  const shadowWarmFramesRef = useRef(8);
  const prevActivityKeyRef = useRef<string | undefined>(undefined);
  const prevShadowsEnabledRef = useRef<boolean | undefined>(undefined);

  useFrame((state, delta) => {
    if (state.scene.environment !== envTex) {
      state.scene.environment = envTex;
    }
    if (prevShadowsEnabledRef.current !== shadowsEnabled) {
      prevShadowsEnabledRef.current = shadowsEnabled;
      state.gl.shadowMap.enabled = shadowsEnabled;
      if (shadowsEnabled) {
        shadowWarmFramesRef.current = Math.max(shadowWarmFramesRef.current, 3);
      }
    }
    if (state.gl.shadowMap.autoUpdate) {
      state.gl.shadowMap.autoUpdate = false;
      state.gl.shadowMap.type = THREE.PCFSoftShadowMap;
      if (shadowsEnabled) state.gl.shadowMap.needsUpdate = true;
    }
    if (prevActivityKeyRef.current !== shadowActivityKey) {
      prevActivityKeyRef.current = shadowActivityKey;
      // 2-frame static shadow refresh on real shelf layout edits (zero 24-frame stalls on hover/scroll!)
      shadowWarmFramesRef.current = shadowsEnabled ? 2 : 0;
    }

    const target = theme === 'light' ? 1.0 : 0.0;
    const dt = Math.min(delta, 0.05);
    const prevThemeP = themeProgressRef.current;
    themeProgressRef.current = THREE.MathUtils.damp(themeProgressRef.current, target, 4.5, dt);

    if (shadowsEnabled && Math.abs(themeProgressRef.current - prevThemeP) > 0.004) {
      shadowWarmFramesRef.current = Math.max(shadowWarmFramesRef.current, 2);
    }

    if (shadowsEnabled && shadowWarmFramesRef.current > 0) {
      shadowWarmFramesRef.current -= 1;
      state.gl.shadowMap.needsUpdate = true;
    }

    SCRATCH_COLOR.lerpColors(DARK_BG, LIGHT_BG, themeProgressRef.current);
    state.gl.setClearColor(SCRATCH_COLOR);
    state.scene.environmentIntensity = THREE.MathUtils.lerp(0.76, 0.78, themeProgressRef.current);
  });

  return null;
}

const DEFINITIVE_SCROLLER_SCALE = 0.9;

export function CameraController({
  isSelected,
  isDeleting = false,
  isPickingPosition,
  isBrowseMode,
  isIdle,
  books,
  bookShelfPositions,
  totalShelves,
  browsedTargetPos,
  isUserInteracting,
  isMobile,
  isFestive = false,
  controlsRef
}: {
  isSelected: boolean;
  isDeleting?: boolean;
  isPickingPosition: boolean;
  isBrowseMode: boolean;
  isIdle: boolean;
  books: SavedBook[];
  bookShelfPositions: Map<number, { x: number; row: number }>;
  totalShelves: number;
  browsedTargetPos: { x: number; y: number; height?: number } | null;
  isUserInteracting: React.MutableRefObject<boolean>;
  isMobile: boolean;
  isFestive?: boolean;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  controlsRef: React.RefObject<any>;
}) {
  // Must be a Camera instance (isCamera === true) so .lookAt() aims -Z at target instead of +Z (180° backwards)!
  const dummy = useMemo(() => new THREE.PerspectiveCamera(), []);
  const dummyRef = useRef(dummy);
  const wasSelected = useRef(false);
  const wasDeleting = useRef(false);
  const wasBrowseMode = useRef(false);
  const wasIdle = useRef(false);
  const returningToNeutral = useRef(false);

  const idleElapsed = useRef(0);
  const initialIdleCamPos = useRef(new THREE.Vector3());
  const initialIdleLookAt = useRef(new THREE.Vector3());

  // Exact bounding cluster of ONLY the placed books so idle camera adapts tightly to actual book count & span
  const idleBounds = useMemo(() => {
    if (books.length === 0) {
      return {
        count: 0,
        centerX: 0,
        centerY: 0,
        panAmplitudeX: 0.22,
        panAmplitudeY: 0.06,
        camZ: 11.8
      };
    }

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let matched = 0;

    for (const b of books) {
      if (b.id !== undefined) {
        const p = bookShelfPositions.get(b.id);
        if (p) {
          const dim = getBookDimensions(b);
          const sTopY = (p.row - (totalShelves - 1) / 2) * SHELF_HEIGHT_GAP - 1.25 + SHELF_THICKNESS / 2;
          const bCenterY = sTopY + dim.height / 2;
          minX = Math.min(minX, p.x - dim.thickness / 2);
          maxX = Math.max(maxX, p.x + dim.thickness / 2);
          minY = Math.min(minY, bCenterY - dim.height * 0.35);
          maxY = Math.max(maxY, bCenterY + dim.height * 0.35);
          matched++;
        }
      }
    }

    if (matched === 0) {
      return {
        count: 0,
        centerX: 0,
        centerY: 0,
        panAmplitudeX: 0.22,
        panAmplitudeY: 0.06,
        camZ: 11.8
      };
    }

    const spanX = Math.max(0, maxX - minX);
    const spanY = Math.max(0, maxY - minY);
    const centerX = (minX + maxX) / 2;
    const centerY = (minY + maxY) / 2;

    if (matched === 1) {
      return {
        count: 1,
        centerX,
        centerY,
        panAmplitudeX: 0.24,
        panAmplitudeY: 0.04,
        camZ: isMobile ? 4.8 : 4.3
      };
    }

    const panAmplitudeX = Math.min(Math.max(0.28, spanX * 0.44), 4.6);
    const panAmplitudeY = spanY > 1.8 ? Math.min(spanY * 0.32, 1.65) : 0.05;
    const camZ = THREE.MathUtils.clamp(
      (isMobile ? 4.5 : 3.9) + spanY * 0.44 + Math.min(spanX * 0.09, 1.2),
      4.0,
      8.6
    );

    return {
      count: matched,
      centerX,
      centerY,
      panAmplitudeX,
      panAmplitudeY,
      camZ
    };
  }, [books, bookShelfPositions, totalShelves, isMobile]);

  const { size } = useThree();
  const viewportAspect = size.width / Math.max(1, size.height);

  const adaptiveNeutral = useMemo(
    () =>
      computeAdaptiveShelfFraming(
        books,
        bookShelfPositions,
        totalShelves,
        viewportAspect,
        isFestive ? 0.64 : 0.36
      ),
    [books, bookShelfPositions, totalShelves, viewportAspect, isFestive]
  );

  const wasPickingPosition = useRef(false);
  const lastNeutralSignature = useRef<string>('');

  useEffect(() => {
    const sig = `${books.length}:${totalShelves}:${Math.round(adaptiveNeutral.camZ * 10)}`;
    if (lastNeutralSignature.current !== sig) {
      lastNeutralSignature.current = sig;
      if (!isSelected && !isPickingPosition && !isBrowseMode && !isIdle && !isDeleting) {
        returningToNeutral.current = true;
      }
    }
  }, [
    books.length,
    totalShelves,
    adaptiveNeutral.camZ,
    isSelected,
    isPickingPosition,
    isBrowseMode,
    isIdle,
    isDeleting
  ]);

  useEffect(() => {
    if (wasPickingPosition.current && !isPickingPosition) {
      returningToNeutral.current = true;
    }
    wasPickingPosition.current = isPickingPosition;
  }, [isPickingPosition]);

  useEffect(() => {
    if (wasBrowseMode.current && !isBrowseMode) {
      returningToNeutral.current = true;
    }
    wasBrowseMode.current = isBrowseMode;
  }, [isBrowseMode]);

  useEffect(() => {
    if (wasIdle.current && !isIdle) {
      returningToNeutral.current = true;
      idleElapsed.current = 0;
    }
    wasIdle.current = isIdle;
  }, [isIdle]);

  useFrame(({ camera }, delta) => {
    const dt = Math.min(delta, 0.05);
    const perspCam = camera as THREE.PerspectiveCamera;
    if (Math.abs(perspCam.fov - 45) > 0.04) {
      perspCam.fov = 45;
      perspCam.updateProjectionMatrix();
    }

    const targetNeutralX = adaptiveNeutral.camX;
    const targetNeutralY = adaptiveNeutral.camY;
    const targetNeutralZ = adaptiveNeutral.camZ;

    if (isDeleting) {
      wasDeleting.current = true;
      wasSelected.current = false;
      returningToNeutral.current = false;
      return;
    }

    if (wasDeleting.current) {
      wasDeleting.current = false;
      returningToNeutral.current = true;
    }

    if (isPickingPosition) {
      camera.position.x = THREE.MathUtils.lerp(camera.position.x, 0, dt * 4);
      camera.position.y = THREE.MathUtils.lerp(camera.position.y, 0.1, dt * 4);
      camera.position.z = THREE.MathUtils.lerp(camera.position.z, 13.6, dt * 4);
      if (controlsRef.current) {
        controlsRef.current.target.lerp(VEC_ZERO, dt * 4);
        controlsRef.current.update();
      }
    } else if (isSelected) {
      // Stable optical axis at (0, 0.45, 9.0) -> BookMesh projects exact safe-area viewport center & auto-scale!
      wasSelected.current = true;
      const camX = 0;
      const camY = 0.45;
      const camZ = 9.0;

      camera.position.x = THREE.MathUtils.lerp(camera.position.x, camX, dt * 5.0);
      camera.position.y = THREE.MathUtils.lerp(camera.position.y, camY, dt * 5.0);
      camera.position.z = THREE.MathUtils.lerp(camera.position.z, camZ, dt * 5.0);

      SCRATCH_VEC_A.set(0, camY, 0);
      dummyRef.current.position.copy(camera.position);
      dummyRef.current.lookAt(SCRATCH_VEC_A);
      camera.quaternion.slerp(dummyRef.current.quaternion, dt * 5.0);

      if (controlsRef.current) {
        controlsRef.current.target.lerp(SCRATCH_VEC_A, dt * 5.0);
      }
    } else if (wasSelected.current) {
      camera.position.x = THREE.MathUtils.lerp(camera.position.x, targetNeutralX, dt * 3.8);
      camera.position.y = THREE.MathUtils.lerp(camera.position.y, targetNeutralY, dt * 3.8);
      camera.position.z = THREE.MathUtils.lerp(camera.position.z, targetNeutralZ, dt * 3.8);

      SCRATCH_VEC_A.set(adaptiveNeutral.lookX, adaptiveNeutral.lookY, 0);
      if (controlsRef.current) {
        controlsRef.current.target.lerp(SCRATCH_VEC_A, dt * 3.8);
        controlsRef.current.update();
      }

      if (
        Math.abs(camera.position.z - targetNeutralZ) < 0.08 &&
        Math.abs(camera.position.x - targetNeutralX) < 0.08
      ) {
        wasSelected.current = false;
      }
    } else if (isBrowseMode && browsedTargetPos) {
      // Definitive 0.90x book scroller perspective distance, centered cleanly in the safe zone
      // between the top title pill and the bottom scrollable slider bar (with gentle pullback for tall 800+ page volumes!)
      const bookH = browsedTargetPos.height ?? 2.15;
      const tallScale = 1 + Math.max(0, (bookH - 2.12) * 0.25);
      const scrollerScale = DEFINITIVE_SCROLLER_SCALE * tallScale;
      const lookY = browsedTargetPos.y - (isMobile ? 0.08 : 0.04);
      SCRATCH_VEC_A.set(browsedTargetPos.x, lookY, 1.45);
      const camDistX = (isMobile ? 5.4 : 4.9) * scrollerScale;
      const camDistY =
        (isMobile ? 0.30 : 0.34) * THREE.MathUtils.lerp(1, scrollerScale, 0.6);
      const camDistZ = (isMobile ? 4.35 : 4.05) * scrollerScale;
      SCRATCH_VEC_B.set(browsedTargetPos.x + camDistX, lookY + camDistY, 1.45 + camDistZ);

      if (!isUserInteracting.current) {
        camera.position.lerp(SCRATCH_VEC_B, dt * 4.5);
        if (controlsRef.current) {
          controlsRef.current.target.lerp(SCRATCH_VEC_A, dt * 4.8);
          controlsRef.current.update();
        }
      }
    } else if (isIdle) {
      if (idleElapsed.current === 0) {
        initialIdleCamPos.current.copy(camera.position);
        if (controlsRef.current) {
          initialIdleLookAt.current.copy(controlsRef.current.target);
        } else {
          initialIdleLookAt.current.set(0, 0, 0);
        }
      }

      idleElapsed.current += dt;
      const t = idleElapsed.current;

      // Ultra-calm, glacial idle drift strictly confined to placed books
      const panSpeed = 0.022;
      const rawPanX = Math.sin(t * panSpeed);
      const rawPanY = Math.sin(t * panSpeed * 0.63);
      const panOffsetX = rawPanX * idleBounds.panAmplitudeX;
      const panOffsetY = rawPanY * idleBounds.panAmplitudeY;

      const targetCamX = idleBounds.centerX + panOffsetX;
      const targetLookX = idleBounds.centerX + panOffsetX * 0.88;
      const targetY = idleBounds.centerY + panOffsetY;

      SCRATCH_VEC_A.set(targetCamX + rawPanX * 0.32, targetY + 0.06, idleBounds.camZ);
      SCRATCH_VEC_B.set(targetLookX, targetY, 0.45);

      const zoomFrac = Math.min(t / 14.0, 1.0);
      const easeZoom = 0.5 - 0.5 * Math.cos(zoomFrac * Math.PI);

      SCRATCH_VEC_C.lerpVectors(initialIdleCamPos.current, SCRATCH_VEC_A, easeZoom);
      SCRATCH_VEC_D.lerpVectors(initialIdleLookAt.current, SCRATCH_VEC_B, easeZoom);

      camera.position.lerp(SCRATCH_VEC_C, dt * 1.1);
      if (controlsRef.current) {
        controlsRef.current.target.lerp(SCRATCH_VEC_D, dt * 1.1);
        controlsRef.current.update();
      }
    } else if (returningToNeutral.current) {
      if (isUserInteracting.current) {
        returningToNeutral.current = false;
        return;
      }
      camera.position.x = THREE.MathUtils.lerp(camera.position.x, targetNeutralX, dt * 5.0);
      camera.position.y = THREE.MathUtils.lerp(camera.position.y, targetNeutralY, dt * 5.0);
      camera.position.z = THREE.MathUtils.lerp(camera.position.z, targetNeutralZ, dt * 5.0);

      SCRATCH_VEC_A.set(adaptiveNeutral.lookX, adaptiveNeutral.lookY, 0);
      if (controlsRef.current) {
        controlsRef.current.target.lerp(SCRATCH_VEC_A, dt * 5.0);
        controlsRef.current.update();
      }

      if (
        Math.abs(camera.position.z - targetNeutralZ) < 0.05 &&
        Math.abs(camera.position.x - targetNeutralX) < 0.05 &&
        Math.abs(camera.position.y - targetNeutralY) < 0.05
      ) {
        returningToNeutral.current = false;
      }
    }
  });

  return null;
}

const GAUSS_PASS_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const GAUSS_HORIZ_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D uInputTex;
  uniform float uStepX;
  uniform int uTapCount;
  varying vec2 vUv;

  vec3 softCompressHDR(vec3 c) {
    float peak = max(c.r, max(c.g, c.b));
    return c / (1.0 + max(0.0, peak - 1.05) * 0.65);
  }

  void main() {
    vec3 acc = softCompressHDR(texture2D(uInputTex, vUv).rgb) * 1.0;
    float wSum = 1.0;
    float tf = float(max(uTapCount, 2));
    float sigma2 = max(3.2, tf * tf * 0.25);

    // Adjacent taps stay <= 1.48 texels apart so GPU bilinear filtering blends 100% gap-free with zero grid ringing!
    for (int i = 1; i <= 8; i++) {
      if (i > uTapCount) break;
      float fi = float(i);
      float off = (fi * 1.48 - 0.34) * uStepX;
      float w = exp(-(fi * fi) / sigma2) * 2.0;
      acc += softCompressHDR(texture2D(uInputTex, vec2(clamp(vUv.x + off, 0.002, 0.998), vUv.y)).rgb) * w;
      acc += softCompressHDR(texture2D(uInputTex, vec2(clamp(vUv.x - off, 0.002, 0.998), vUv.y)).rgb) * w;
      wSum += w * 2.0;
    }

    gl_FragColor = vec4(acc / wSum, 1.0);
  }
`;

const BOKEH_BLUR_VERTEX_SHADER = /* glsl */ `
  void main() {
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const BOKEH_BLUR_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D uSceneTex;
  uniform vec2 uDrawingSize;
  uniform float uStepY;
  uniform int uTapCount;
  uniform vec3 uTintColor;
  uniform float uDimStrength;
  uniform float uOpacity;

  void main() {
    vec2 uv = gl_FragCoord.xy / max(uDrawingSize, vec2(1.0));

    vec3 acc = texture2D(uSceneTex, uv).rgb * 1.0;
    float wSum = 1.0;
    float tf = float(max(uTapCount, 2));
    float sigma2 = max(3.2, tf * tf * 0.25);

    for (int i = 1; i <= 8; i++) {
      if (i > uTapCount) break;
      float fi = float(i);
      float off = (fi * 1.48 - 0.34) * uStepY;
      float w = exp(-(fi * fi) / sigma2) * 2.0;
      acc += texture2D(uSceneTex, vec2(uv.x, clamp(uv.y + off, 0.002, 0.998))).rgb * w;
      acc += texture2D(uSceneTex, vec2(uv.x, clamp(uv.y - off, 0.002, 0.998))).rgb * w;
      wSum += w * 2.0;
    }

    vec3 blurred = acc / wSum;
    vec3 tinted = mix(blurred, uTintColor, uDimStrength);
    gl_FragColor = vec4(tinted, uOpacity);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const CURTAIN_TINT_SCRATCH = new THREE.Color();
const CURTAIN_DRAW_SIZE = new THREE.Vector2();

export const DarkFocusCurtain = React.memo(function DarkFocusCurtain({
  active,
  fastDismiss = false,
  softDim = false,
  quality,
  themeProgressRef
}: {
  active: boolean;
  fastDismiss?: boolean;
  softDim?: boolean;
  quality?: QualityProfile;
  themeProgressRef: React.MutableRefObject<number>;
}) {
  const meshRef = useRef<THREE.Mesh>(null!);
  const bokehTexture = useMemo(() => getSharedBokehTexture(), []);

  // Crisp LOD-0 separable Gaussian HDR render targets (zero mipmap Mach bands, zero pixelation!)
  const horizPipeline = useMemo(() => {
    const rtOpts: THREE.RenderTargetOptions = {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      generateMipmaps: false,
      depthBuffer: true
    };
    const sceneRT = new THREE.WebGLRenderTarget(360, 640, rtOpts);
    const horizRT = new THREE.WebGLRenderTarget(360, 640, {
      ...rtOpts,
      depthBuffer: false
    });

    const hMat = new THREE.ShaderMaterial({
      vertexShader: GAUSS_PASS_VERTEX_SHADER,
      fragmentShader: GAUSS_HORIZ_FRAGMENT_SHADER,
      uniforms: {
        uInputTex: { value: sceneRT.texture },
        uStepX: { value: 1 / 360 },
        uTapCount: { value: 8 }
      },
      depthTest: false,
      depthWrite: false,
      toneMapped: false
    });

    const qGeom = new THREE.PlaneGeometry(2, 2);
    const pScene = new THREE.Scene();
    pScene.add(new THREE.Mesh(qGeom, hMat));
    const pCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    return {
      blurSceneRT: sceneRT,
      blurHorizRT: horizRT,
      horizPassScene: pScene,
      horizPassCam: pCam,
      horizBlurMat: hMat,
      horizQuadGeom: qGeom,
      dispose: () => {
        sceneRT.dispose();
        horizRT.dispose();
        hMat.dispose();
        qGeom.dispose();
      }
    };
  }, []);

  const horizPipelineRef = useRef(horizPipeline);

  const blurShaderMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: BOKEH_BLUR_VERTEX_SHADER,
        fragmentShader: BOKEH_BLUR_FRAGMENT_SHADER,
        uniforms: {
          uSceneTex: { value: horizPipeline.blurHorizRT.texture },
          uDrawingSize: { value: new THREE.Vector2(1024, 768) },
          uStepY: { value: 1 / 640 },
          uTapCount: { value: 8 },
          uTintColor: { value: DARK_CURTAIN.clone() },
          uDimStrength: { value: 0.28 },
          uOpacity: { value: 0.0 }
        },
        transparent: true,
        depthWrite: false,
        depthTest: true,
        toneMapped: true
      }),
    [horizPipeline]
  );

  const legacyBasicMat = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        map: bokehTexture,
        transparent: true,
        opacity: 0,
        depthWrite: false
      }),
    [bokehTexture]
  );

  useEffect(() => {
    horizPipelineRef.current = horizPipeline;
    return () => {
      horizPipeline.dispose();
      blurShaderMat.dispose();
      legacyBasicMat.dispose();
    };
  }, [horizPipeline, blurShaderMat, legacyBasicMat]);

  const opacityRef = useRef(0);
  const lastCapturedCamPos = useRef(new THREE.Vector3(999, 999, 999));
  const lastCapturedTheme = useRef(-1);
  const cachedBlurHiddenTargetsRef = useRef<THREE.Object3D[]>([]);
  const wasActiveRef = useRef(false);

  useFrame((state, delta) => {
    if (!meshRef.current) return;
    const dt = Math.min(delta, 0.05);
    const tp = themeProgressRef.current;

    if (!active) {
      wasActiveRef.current = false;
    } else if (!wasActiveRef.current) {
      wasActiveRef.current = true;
      // Collect exclusion targets ONCE when Spotlight opens instead of traversing 200+ scene nodes at 60fps!
      const targets: THREE.Object3D[] = [];
      state.scene.traverse((obj) => {
        if (obj.userData?.isSelectedBook || obj.userData?.isFallingSnow) {
          targets.push(obj);
        }
      });
      cachedBlurHiddenTargetsRef.current = targets;
    }

    if (!softDim) {
      const mat = meshRef.current.material as THREE.MeshBasicMaterial;
      CURTAIN_TINT_SCRATCH.lerpColors(DARK_CURTAIN, LIGHT_CURTAIN, tp);
      mat.color.copy(CURTAIN_TINT_SCRATCH);
      const targetOpacity = active ? 0.94 : 0.0;
      const fadeSpeed = !active && fastDismiss ? 18.0 : 5.5;
      mat.opacity = THREE.MathUtils.lerp(mat.opacity, targetOpacity, dt * fadeSpeed);
      meshRef.current.visible = mat.opacity > 0.004;
      return;
    }

    const shaderMat = meshRef.current.material as THREE.ShaderMaterial;
    const targetOpacity = active ? 1.0 : 0.0;
    const fadeSpeed = !active && fastDismiss ? 18.0 : 6.2;
    opacityRef.current = THREE.MathUtils.lerp(opacityRef.current, targetOpacity, dt * fadeSpeed);

    if (opacityRef.current <= 0.005) {
      meshRef.current.visible = false;
      lastCapturedCamPos.current.set(999, 999, 999);
      return;
    }

    state.gl.getDrawingBufferSize(CURTAIN_DRAW_SIZE);
    const pipe = horizPipelineRef.current;

    // Refresh background snapshot ONLY while actively entering/holding Spotlight (never during fastDismiss!)
    // and in 1:1 60fps lockstep while camera glides, then lock completely rock-steady (zero jitter!)
    if (active && !fastDismiss) {
      const camMoved =
        state.camera.position.distanceToSquared(lastCapturedCamPos.current) > 0.000025;
      const themeMoved = Math.abs(tp - lastCapturedTheme.current) > 0.004;

      if (camMoved || themeMoved || lastCapturedTheme.current < 0) {
        const taps = quality?.dofTapsPerSide ?? 8;
        const maxDim = quality?.spotlightMaxDim ?? 760;
        const minEdge = Math.max(1, Math.min(CURTAIN_DRAW_SIZE.x, CURTAIN_DRAW_SIZE.y));
        const isHighTier = !quality || quality.tier === 'high';
        const rtScale = isHighTier
          ? THREE.MathUtils.clamp(350 / minEdge, 0.25, 0.55)
          : THREE.MathUtils.clamp((28 * taps + 36) / minEdge, 0.16, 0.48);
        const targetW = THREE.MathUtils.clamp(
          Math.round(CURTAIN_DRAW_SIZE.x * rtScale),
          isHighTier ? 260 : 140,
          isHighTier ? 680 : maxDim
        );
        const targetH = THREE.MathUtils.clamp(
          Math.round(CURTAIN_DRAW_SIZE.y * rtScale),
          isHighTier ? 260 : 140,
          maxDim
        );
        if (
          Math.abs(pipe.blurSceneRT.width - targetW) > 8 ||
          Math.abs(pipe.blurSceneRT.height - targetH) > 8
        ) {
          pipe.blurSceneRT.setSize(targetW, targetH);
          pipe.blurHorizRT.setSize(targetW, targetH);
        }

        // Hide curtain, selected foreground book, and falling snowflakes in O(1) using cached target refs!
        const candidates = cachedBlurHiddenTargetsRef.current;
        const hiddenForBlur: THREE.Object3D[] = [];
        for (let i = 0; i < candidates.length; i++) {
          const obj = candidates[i];
          if (obj.visible) {
            obj.visible = false;
            hiddenForBlur.push(obj);
          }
        }
        meshRef.current.visible = false;

        const prevRT = state.gl.getRenderTarget();
        const prevAutoClear = state.gl.autoClear;
        state.gl.autoClear = true;

        // Pass 1: Render crisp background bookshelf into blurSceneRT
        state.gl.setRenderTarget(pipe.blurSceneRT);
        state.gl.clear();
        state.gl.render(state.scene, state.camera);

        // Pass 2: Adaptive Horizontal Gaussian blur into blurHorizRT
        pipe.horizBlurMat.uniforms.uStepX.value = 1 / pipe.blurSceneRT.width;
        pipe.horizBlurMat.uniforms.uTapCount.value = taps;
        shaderMat.uniforms.uTapCount.value = taps;
        state.gl.setRenderTarget(pipe.blurHorizRT);
        state.gl.clear();
        state.gl.render(pipe.horizPassScene, pipe.horizPassCam);

        state.gl.setRenderTarget(prevRT);
        state.gl.autoClear = prevAutoClear;

        for (let i = 0; i < hiddenForBlur.length; i++) {
          hiddenForBlur[i].visible = true;
        }

        lastCapturedCamPos.current.copy(state.camera.position);
        lastCapturedTheme.current = tp;
      }
    }

    shaderMat.uniforms.uDrawingSize.value.copy(CURTAIN_DRAW_SIZE);
    shaderMat.uniforms.uStepY.value = 1 / pipe.blurHorizRT.height;
    CURTAIN_TINT_SCRATCH.lerpColors(DARK_CURTAIN, LIGHT_CURTAIN, tp);
    shaderMat.uniforms.uTintColor.value.copy(CURTAIN_TINT_SCRATCH);
    shaderMat.uniforms.uDimStrength.value = THREE.MathUtils.lerp(0.30, 0.16, tp);
    shaderMat.uniforms.uOpacity.value = opacityRef.current;
    meshRef.current.visible = true;
  });

  return (
    <mesh
      ref={meshRef}
      position={[0, 0, 2.2]}
      visible={false}
      material={softDim ? blurShaderMat : legacyBasicMat}
    >
      <planeGeometry args={[65, 40]} />
    </mesh>
  );
});

// Interactive Clickable Brass Bookcase Lamp with Pull-Chain (automatically turns off in Light Theme!)
const BookcaseLamp = React.memo(function BookcaseLamp({
  position,
  brassMaterial,
  bulbMaterial,
  onToggleLamp
}: {
  position: [number, number, number];
  brassMaterial: THREE.MeshStandardMaterial;
  bulbMaterial: THREE.MeshBasicMaterial;
  onToggleLamp: () => void;
}) {
  const pullRef = useRef<THREE.Group>(null!);
  const pullImpulse = useRef(0);

  useFrame((_, delta) => {
    if (!pullRef.current) return;
    const dt = Math.min(delta, 0.05);
    pullImpulse.current = THREE.MathUtils.lerp(pullImpulse.current, 0, dt * 9);
    pullRef.current.position.y = -0.14 - pullImpulse.current * 0.09;
  });

  return (
    <group
      position={position}
      onPointerOver={(e) => {
        e.stopPropagation();
        document.body.style.cursor = 'pointer';
      }}
      onPointerOut={() => {
        document.body.style.cursor = 'default';
      }}
      onPointerDown={(e) => {
        e.stopPropagation();
        pullImpulse.current = 1.0;
        audioManager.playLampSwitch();
        onToggleLamp();
      }}
    >
      {/* Invisible generous hit-box so tapping the lamp on phone/desktop is effortless */}
      <mesh position={[0, 0.25, 0.15]} visible={false}>
        <boxGeometry args={[1.15, 0.85, 1.2]} />
        <meshBasicMaterial />
      </mesh>
      <mesh position={[0, 0, -0.45]} material={brassMaterial}>
        <boxGeometry args={[0.2, 0.26, 0.12]} />
      </mesh>
      <mesh position={[0, 0.18, -0.2]} material={brassMaterial}>
        <cylinderGeometry args={[0.022, 0.022, 0.6, 12]} />
      </mesh>
      <mesh position={[0, 0.35, 0.16]} rotation={[Math.PI / 3.4, 0, 0]} material={brassMaterial}>
        <cylinderGeometry args={[0.022, 0.022, 0.5, 12]} />
      </mesh>
      <mesh position={[0, 0.44, 0.45]} rotation={[0, 0, Math.PI / 2]} material={brassMaterial}>
        <cylinderGeometry args={[0.105, 0.105, 0.95, 16, 1, false, 0, Math.PI]} />
      </mesh>
      <mesh position={[0, 0.38, 0.45]} material={bulbMaterial}>
        <boxGeometry args={[0.8, 0.04, 0.04]} />
      </mesh>
      {/* Tactile Brass Pull-Chain Acorn */}
      <group ref={pullRef} position={[0.32, -0.14, 0.25]}>
        <mesh position={[0, 0.18, 0]} material={brassMaterial}>
          <cylinderGeometry args={[0.005, 0.005, 0.34, 8]} />
        </mesh>
        <mesh position={[0, 0, 0]} material={brassMaterial}>
          <sphereGeometry args={[0.026, 12, 12]} />
        </mesh>
      </group>
    </group>
  );
});

const UnderShelfPuckVisual = React.memo(function UnderShelfPuckVisual({
  x,
  y,
  z,
  ringMat,
  lensMat,
  glowMat
}: {
  x: number;
  y: number;
  z: number;
  ringMat: THREE.MeshStandardMaterial;
  lensMat: THREE.MeshBasicMaterial;
  glowMat: THREE.MeshBasicMaterial;
}) {
  return (
    <group position={[x, y, z]}>
      <mesh rotation={[Math.PI / 2, 0, 0]} material={ringMat}>
        <ringGeometry args={[0.05, 0.082, 20]} />
      </mesh>
      <mesh position={[0, -0.002, 0]} rotation={[Math.PI / 2, 0, 0]} material={lensMat}>
        <circleGeometry args={[0.05, 20]} />
      </mesh>
      <mesh position={[0, -0.012, 0.08]} rotation={[Math.PI / 2, 0, 0]} material={glowMat}>
        <planeGeometry args={[2.5, 1.9]} />
      </mesh>
    </group>
  );
});

// Interactive Sculpted Brass Bookend on populated shelves (click to toggle relaxed book lean vs upright!)
export const ShelfBookend = React.memo(function ShelfBookend({
  x,
  shelfRow,
  totalShelves,
  isRelaxedLean,
  isFestive = false,
  interactive = true,
  quality,
  onToggleLean
}: {
  x: number;
  shelfRow: number;
  totalShelves: number;
  isRelaxedLean: boolean;
  isFestive?: boolean;
  interactive?: boolean;
  quality?: QualityProfile;
  onToggleLean: (row: number) => void;
}) {
  const groupRef = useRef<THREE.Group>(null!);
  const nudgeRef = useRef(0);
  const useClearcoat = quality?.usePhysicalClearcoat ?? false;
  const shadowsEnabled = quality?.shadowsEnabled ?? true;

  const brassMat = useMemo(
    () =>
      useClearcoat
        ? new THREE.MeshPhysicalMaterial({
            color: '#b4946c',
            metalness: 0.86,
            roughness: 0.26,
            clearcoat: 0.22
          })
        : new THREE.MeshStandardMaterial({
            color: '#b4946c',
            metalness: 0.86,
            roughness: 0.24
          }),
    [useClearcoat]
  );

  const baseMat = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        color: '#1e1915',
        roughness: 0.55,
        metalness: 0.12
      }),
    []
  );

  useEffect(() => {
    return () => {
      brassMat.dispose();
      baseMat.dispose();
    };
  }, [brassMat, baseMat]);

  const shelfTopY = (shelfRow - (totalShelves - 1) / 2) * SHELF_HEIGHT_GAP - 1.25 + SHELF_THICKNESS / 2;

  useFrame((_, delta) => {
    if (!groupRef.current) return;
    const dt = Math.min(delta, 0.05);
    nudgeRef.current = THREE.MathUtils.lerp(nudgeRef.current, 0, dt * 10);
    const targetX = x + (isRelaxedLean ? 0.13 : 0.05) + nudgeRef.current * 0.06;
    groupRef.current.position.x = THREE.MathUtils.lerp(groupRef.current.position.x, targetX, dt * 9);
    groupRef.current.position.y = shelfTopY;
  });

  return (
    <group
      ref={groupRef}
      position={[x + 0.05, shelfTopY, 0.04]}
      onPointerOver={(e) => {
        if (!interactive) return;
        e.stopPropagation();
        document.body.style.cursor = 'pointer';
      }}
      onPointerOut={() => {
        if (!interactive) return;
        document.body.style.cursor = 'default';
      }}
      onPointerDown={(e) => {
        if (!interactive) return;
        e.stopPropagation();
        nudgeRef.current = 1.0;
        audioManager.playSpineTick();
        onToggleLean(shelfRow);
      }}
    >
      {isFestive ? (
        <BronzeChristmasTreeBookend
          baseMat={baseMat}
          useClearcoat={useClearcoat}
          shadowsEnabled={shadowsEnabled}
        />
      ) : (
        <>
          {/* Stone Base Plinth */}
          <mesh position={[0.14, 0.035, 0]} material={baseMat} castShadow={shadowsEnabled} receiveShadow={shadowsEnabled}>
            <boxGeometry args={[0.32, 0.07, 1.15]} />
          </mesh>
          {/* Vertical Brass Fin */}
          <mesh position={[0.015, 0.48, 0]} material={brassMat} castShadow={shadowsEnabled} receiveShadow={shadowsEnabled}>
            <boxGeometry args={[0.042, 0.92, 0.95]} />
          </mesh>
          {/* Decorative Brass Arch Sphere */}
          <mesh position={[0.17, 0.23, 0]} material={brassMat} castShadow={shadowsEnabled}>
            <sphereGeometry args={[0.16, 16, 16]} />
          </mesh>
        </>
      )}
    </group>
  );
});

export const NeutralLibraryLightingRig = React.memo(function NeutralLibraryLightingRig({
  totalShelves,
  isSelected,
  isMobile,
  lampMood,
  quality,
  onToggleLampMood,
  themeProgressRef
}: {
  totalShelves: number;
  isSelected: boolean;
  isMobile: boolean;
  lampMood: LampMood;
  quality?: QualityProfile;
  onToggleLampMood: () => void;
  themeProgressRef: React.MutableRefObject<number>;
}) {
  const shadowsEnabled = quality?.shadowsEnabled ?? true;
  const shadowMapSize = quality?.shadowMapSize ?? (isMobile ? 1024 : 1536);
  const topCrownY = ((totalShelves - 1) / 2) * SHELF_HEIGHT_GAP + 1.65;
  const inspectionSpotRef = useRef<THREE.SpotLight>(null!);
  const ambientRef = useRef<THREE.AmbientLight>(null!);
  const hemiRef = useRef<THREE.HemisphereLight>(null!);
  const dirLightRef = useRef<THREE.DirectionalLight>(null!);
  const warmFillRef = useRef<THREE.DirectionalLight>(null!);

  const brassMaterial = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        color: '#9c8468',
        metalness: 0.86,
        roughness: 0.26
      }),
    []
  );

  const puckRingMaterial = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        color: '#18130e',
        roughness: 0.45,
        metalness: 0.88,
        side: THREE.DoubleSide
      }),
    []
  );

  const puckGlowMaterial = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        map: getSharedLightPoolTexture(),
        transparent: true,
        opacity: 0.34,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide
      }),
    []
  );

  const puckLensMaterial = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        color: '#fff7df'
      }),
    []
  );

  const lampBulbMaterial = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        color: '#fff6e3'
      }),
    []
  );

  const brassMatRef = useRef(brassMaterial);
  const puckGlowMatRef = useRef(puckGlowMaterial);
  const puckLensMatRef = useRef(puckLensMaterial);
  const lampBulbMatRef = useRef(lampBulbMaterial);

  useEffect(() => {
    brassMatRef.current = brassMaterial;
    puckGlowMatRef.current = puckGlowMaterial;
    puckLensMatRef.current = puckLensMaterial;
    lampBulbMatRef.current = lampBulbMaterial;
    return () => {
      brassMaterial.dispose();
      puckRingMaterial.dispose();
      puckGlowMaterial.dispose();
      puckLensMaterial.dispose();
      lampBulbMaterial.dispose();
    };
  }, [brassMaterial, puckRingMaterial, puckGlowMaterial, puckLensMaterial, lampBulbMaterial]);

  const inspectionTarget = useMemo(() => {
    const obj = new THREE.Object3D();
    obj.position.set(0, 0.45, 5.0);
    return obj;
  }, []);
  const inspectionTargetRef = useRef(inspectionTarget);

  useFrame(({ camera }, delta) => {
    const dt = Math.min(delta, 0.05);
    const p = themeProgressRef.current;

    brassMatRef.current.color.lerpColors(DARK_BRASS, LIGHT_BRASS, p);

    // Turn ALL top shelf lamps & under-shelf puck lights completely OFF in Light Theme (p -> 1)!
    const darkOnFactor = Math.max(0, 1 - p * 1.35);
    const moodGlowMult = lampMood === 'candle' ? 1.35 : lampMood === 'bright' ? 0.55 : 1.0;
    const targetGlowOpacity = (isSelected ? 0.12 : 0.38 * moodGlowMult) * darkOnFactor;
    puckGlowMatRef.current.opacity = THREE.MathUtils.lerp(
      puckGlowMatRef.current.opacity,
      targetGlowOpacity,
      dt * 6.0
    );
    puckGlowMatRef.current.visible = puckGlowMatRef.current.opacity > 0.004;

    puckLensMatRef.current.color.lerpColors(PUCK_OFF_COLOR, PUCK_ON_COLOR, darkOnFactor);

    SCRATCH_COLOR.set(
      lampMood === 'candle' ? '#ffcf87' : lampMood === 'bright' ? '#ffffff' : '#fff6e3'
    );
    lampBulbMatRef.current.color.lerpColors(LAMP_OFF_COLOR, SCRATCH_COLOR, darkOnFactor);

    const moodAmbMult = lampMood === 'bright' ? 1.32 : lampMood === 'candle' ? 0.78 : 1.0;
    if (ambientRef.current) {
      ambientRef.current.color.lerpColors(DARK_AMB, LIGHT_AMB, p);
      const darkAmbInt = (isSelected ? 0.86 : 1.42) * moodAmbMult;
      const lightAmbInt = isSelected ? 1.15 : 1.24;
      const targetAmb = THREE.MathUtils.lerp(darkAmbInt, lightAmbInt, p);
      ambientRef.current.intensity = THREE.MathUtils.lerp(ambientRef.current.intensity, targetAmb, dt * 6.0);
    }

    if (hemiRef.current) {
      const targetHemi = THREE.MathUtils.lerp(
        (isSelected ? 0.56 : 1.05) * moodAmbMult,
        isSelected ? 0.58 : 0.78,
        p
      );
      hemiRef.current.intensity = THREE.MathUtils.lerp(hemiRef.current.intensity, targetHemi, dt * 6.0);
    }

    if (dirLightRef.current) {
      const darkTargetColor = lampMood === 'candle' ? CANDLE_DIR : DARK_DIR;
      dirLightRef.current.color.lerpColors(darkTargetColor, LIGHT_DIR, p);
      const darkDirInt = isSelected
        ? 0.92
        : lampMood === 'bright'
        ? 2.85
        : lampMood === 'candle'
        ? 1.65
        : 2.35;
      const lightDirInt = isSelected ? 1.35 : 1.72;
      const targetDirInt = THREE.MathUtils.lerp(darkDirInt, lightDirInt, p);
      dirLightRef.current.intensity = THREE.MathUtils.lerp(dirLightRef.current.intensity, targetDirInt, dt * 6.0);
    }

    if (warmFillRef.current) {
      const fillMult = lampMood === 'candle' ? 1.45 : lampMood === 'bright' ? 1.15 : 1.0;
      const targetFill = (isSelected ? 0.45 : 1.35 * fillMult) * darkOnFactor;
      warmFillRef.current.intensity = THREE.MathUtils.lerp(warmFillRef.current.intensity, targetFill, dt * 6.0);
    }

    if (inspectionSpotRef.current) {
      // Off-axis 38° museum gallery angle + soft low intensity so zero specular glare washes out book cover titles!
      inspectionTargetRef.current.position.set(0, 0.45, 5.0);
      inspectionTargetRef.current.updateMatrixWorld();

      inspectionSpotRef.current.position.set(
        camera.position.x - 2.6,
        camera.position.y + 2.4,
        camera.position.z - 0.6
      );

      inspectionSpotRef.current.color.lerpColors(INSP_DARK, INSP_LIGHT, p);
      const targetInt = isSelected ? THREE.MathUtils.lerp(2.1, 1.25, p) : 0.0;
      inspectionSpotRef.current.intensity = THREE.MathUtils.lerp(
        inspectionSpotRef.current.intensity,
        targetInt,
        dt * 8.0
      );
      inspectionSpotRef.current.visible = inspectionSpotRef.current.intensity > 0.03;
    }
  });

  return (
    <>
      <primitive object={inspectionTarget} />

      <ambientLight ref={ambientRef} intensity={1.15} color="#b09c86" />
      <hemisphereLight ref={hemiRef} args={['#fff4dc', '#332217', 0.95]} />

      <BookcaseLamp
        position={[-4.2, topCrownY + 0.1, 0.8]}
        brassMaterial={brassMaterial}
        bulbMaterial={lampBulbMaterial}
        onToggleLamp={onToggleLampMood}
      />
      <BookcaseLamp
        position={[0, topCrownY + 0.1, 0.8]}
        brassMaterial={brassMaterial}
        bulbMaterial={lampBulbMaterial}
        onToggleLamp={onToggleLampMood}
      />
      <BookcaseLamp
        position={[4.2, topCrownY + 0.1, 0.8]}
        brassMaterial={brassMaterial}
        bulbMaterial={lampBulbMaterial}
        onToggleLamp={onToggleLampMood}
      />

      <directionalLight
        ref={dirLightRef}
        position={[3.4, 6.8, 8.2]}
        intensity={2.25}
        color="#fff8ed"
        castShadow={shadowsEnabled}
        shadow-mapSize-width={shadowMapSize}
        shadow-mapSize-height={shadowMapSize}
        shadow-camera-near={1.0}
        shadow-camera-far={44}
        shadow-camera-left={-11.5}
        shadow-camera-right={11.5}
        shadow-camera-top={10.5}
        shadow-camera-bottom={-11.0}
        shadow-bias={-0.00025}
        shadow-normalBias={0.015}
      />

      <directionalLight
        ref={warmFillRef}
        position={[-2.8, 4.6, 5.4]}
        intensity={1.22}
        color="#ffe3ba"
      />

      {/* Subtle architectural bounce rim from below-front so wood mouldings & spine edges separate crisply */}
      <directionalLight position={[0, -3.5, 6.5]} intensity={0.34} color="#f5e1c8" />

      {Array.from({ length: totalShelves }).map((_, i) => {
        const sourceShelfY =
          i === totalShelves - 1
            ? topCrownY
            : (i + 1 - (totalShelves - 1) / 2) * SHELF_HEIGHT_GAP - 1.25;
        const lampY = sourceShelfY - SHELF_THICKNESS / 2;
        const lampZ = 0.05;

        return (
          <group key={`shelf-pucks-${i}`}>
            <UnderShelfPuckVisual x={-4.4} y={lampY} z={lampZ} ringMat={puckRingMaterial} lensMat={puckLensMaterial} glowMat={puckGlowMaterial} />
            <UnderShelfPuckVisual x={-1.5} y={lampY} z={lampZ} ringMat={puckRingMaterial} lensMat={puckLensMaterial} glowMat={puckGlowMaterial} />
            <UnderShelfPuckVisual x={1.5} y={lampY} z={lampZ} ringMat={puckRingMaterial} lensMat={puckLensMaterial} glowMat={puckGlowMaterial} />
            <UnderShelfPuckVisual x={4.4} y={lampY} z={lampZ} ringMat={puckRingMaterial} lensMat={puckLensMaterial} glowMat={puckGlowMaterial} />
          </group>
        );
      })}

      <spotLight
        ref={inspectionSpotRef}
        target={inspectionTarget}
        intensity={0}
        visible={false}
        angle={Math.PI / 2.4}
        penumbra={0.9}
        distance={20}
        decay={1.1}
        color="#fffaf0"
      />
    </>
  );
});

export const ArchitecturalBookcase = React.memo(function ArchitecturalBookcase({
  shelfCount,
  quality,
  themeProgressRef
}: {
  shelfCount: number;
  quality?: QualityProfile;
  themeProgressRef: React.MutableRefObject<number>;
}) {
  const assets = useMemo(() => getSharedWoodAssets(), []);
  const floorAssets = useMemo(() => getSharedFloorAssets(), []);
  const useClearcoat = quality?.usePhysicalClearcoat ?? false;
  const shadowsEnabled = quality?.shadowsEnabled ?? true;

  const woodMaterial = useMemo(() => {
    if (useClearcoat) {
      return new THREE.MeshPhysicalMaterial({
        color: DARK_WOOD_TINT.clone(),
        map: assets.woodMap,
        bumpMap: assets.woodBump,
        bumpScale: 0.028,
        roughnessMap: assets.woodRoughness,
        roughness: 0.39,
        metalness: 0.02,
        clearcoat: 0.16,
        clearcoatRoughness: 0.44
      });
    }
    return new THREE.MeshStandardMaterial({
      color: DARK_WOOD_TINT.clone(),
      map: assets.woodMap,
      bumpMap: assets.woodBump,
      bumpScale: 0.026,
      roughnessMap: assets.woodRoughness,
      roughness: 0.39,
      metalness: 0.03
    });
  }, [assets, useClearcoat]);

  const sideWoodMaterial = useMemo(() => {
    if (useClearcoat) {
      return new THREE.MeshPhysicalMaterial({
        color: DARK_WOOD_TINT.clone(),
        map: assets.sideWoodMap,
        bumpMap: assets.sideWoodBump,
        bumpScale: 0.028,
        roughnessMap: assets.sideWoodRoughness,
        roughness: 0.41,
        metalness: 0.02,
        clearcoat: 0.15,
        clearcoatRoughness: 0.45
      });
    }
    return new THREE.MeshStandardMaterial({
      color: DARK_WOOD_TINT.clone(),
      map: assets.sideWoodMap,
      bumpMap: assets.sideWoodBump,
      bumpScale: 0.026,
      roughnessMap: assets.sideWoodRoughness,
      roughness: 0.41,
      metalness: 0.03
    });
  }, [assets, useClearcoat]);

  const backMaterial = useMemo(() => {
    return new THREE.MeshStandardMaterial({
      color: DARK_BACK_TINT.clone(),
      map: assets.backMap,
      bumpMap: assets.backBump,
      bumpScale: 0.030,
      roughness: 0.64,
      metalness: 0.01
    });
  }, [assets]);

  const trimMaterial = useMemo(() => {
    if (useClearcoat) {
      return new THREE.MeshPhysicalMaterial({
        color: DARK_TRIM_ACCENT.clone(),
        map: assets.woodMap,
        bumpMap: assets.woodBump,
        bumpScale: 0.018,
        roughness: 0.32,
        metalness: 0.08,
        clearcoat: 0.22,
        clearcoatRoughness: 0.36
      });
    }
    return new THREE.MeshStandardMaterial({
      color: DARK_TRIM_ACCENT.clone(),
      map: assets.woodMap,
      bumpMap: assets.woodBump,
      bumpScale: 0.018,
      roughness: 0.30,
      metalness: 0.08
    });
  }, [assets, useClearcoat]);

  const bayAoMaterial = useMemo(() => {
    return new THREE.MeshBasicMaterial({
      map: assets.bayAoShadowMap,
      transparent: true,
      opacity: 0.68,
      depthWrite: false
    });
  }, [assets]);

  const floorMaterial = useMemo(() => {
    return new THREE.MeshStandardMaterial({
      map: floorAssets.floorMap,
      bumpMap: floorAssets.floorBump,
      bumpScale: 0.024,
      roughnessMap: floorAssets.floorRoughness,
      alphaMap: floorAssets.floorAlphaMask,
      transparent: true,
      roughness: 0.48,
      metalness: 0.02
    });
  }, [floorAssets]);

  const plinthShadowMaterial = useMemo(() => {
    return new THREE.MeshBasicMaterial({
      map: floorAssets.rectContactShadow,
      transparent: true,
      opacity: 0.58,
      depthWrite: false
    });
  }, [floorAssets]);

  const woodMatRef = useRef(woodMaterial);
  const sideWoodMatRef = useRef(sideWoodMaterial);
  const backMatRef = useRef(backMaterial);
  const trimMatRef = useRef(trimMaterial);
  const bayAoMatRef = useRef(bayAoMaterial);
  const floorMatRef = useRef(floorMaterial);
  const plinthShadowMatRef = useRef(plinthShadowMaterial);

  const lastAppliedThemeRef = useRef(-1);

  const syncWoodThemeColors = (p: number) => {
    lastAppliedThemeRef.current = p;
    woodMatRef.current.color.lerpColors(DARK_WOOD_TINT, LIGHT_WOOD_TINT, p);
    woodMatRef.current.roughness = THREE.MathUtils.lerp(0.39, 0.46, p);
    sideWoodMatRef.current.color.lerpColors(DARK_WOOD_TINT, LIGHT_WOOD_TINT, p);
    sideWoodMatRef.current.roughness = THREE.MathUtils.lerp(0.41, 0.48, p);
    backMatRef.current.color.lerpColors(DARK_BACK_TINT, LIGHT_BACK_TINT, p);
    trimMatRef.current.color.lerpColors(DARK_TRIM_ACCENT, LIGHT_TRIM_ACCENT, p);
    bayAoMatRef.current.opacity = THREE.MathUtils.lerp(0.74, 0.44, p);
    floorMatRef.current.color.lerpColors(DARK_FLOOR_TINT, LIGHT_FLOOR_TINT, p);
    plinthShadowMatRef.current.opacity = THREE.MathUtils.lerp(0.68, 0.34, p);
  };

  useLayoutEffect(() => {
    woodMatRef.current = woodMaterial;
    sideWoodMatRef.current = sideWoodMaterial;
    backMatRef.current = backMaterial;
    trimMatRef.current = trimMaterial;
    bayAoMatRef.current = bayAoMaterial;
    floorMatRef.current = floorMaterial;
    plinthShadowMatRef.current = plinthShadowMaterial;
    // Synchronously apply exact dark/light wood tint BEFORE the next WebGL frame renders whenever materials swap!
    syncWoodThemeColors(themeProgressRef.current);
    return () => {
      woodMaterial.dispose();
      sideWoodMaterial.dispose();
      backMaterial.dispose();
      trimMaterial.dispose();
      bayAoMaterial.dispose();
      floorMaterial.dispose();
      plinthShadowMaterial.dispose();
    };
  }, [
    woodMaterial,
    sideWoodMaterial,
    backMaterial,
    trimMaterial,
    bayAoMaterial,
    floorMaterial,
    plinthShadowMaterial,
    themeProgressRef
  ]);

  useFrame(() => {
    const p = themeProgressRef.current;
    if (Math.abs(p - lastAppliedThemeRef.current) < 0.0005) return;
    syncWoodThemeColors(p);
  });

  const topY = ((shelfCount - 1) / 2) * SHELF_HEIGHT_GAP + 1.65;
  const bottomY = -((shelfCount - 1) / 2) * SHELF_HEIGHT_GAP - 1.45;
  const midCaseY = (topY + bottomY) / 2;
  const exactCaseSpan = topY - bottomY;
  const floorY = bottomY - 0.22;

  return (
    <group>
      {/* Single Grounded Wide-Plank Hardwood Floor spanning Bookcase, Reading Table, and Far Study Wall */}
      <mesh
        userData={{ isLibraryFloor: true }}
        position={[0, floorY, 11.4]}
        rotation={[-Math.PI / 2, 0, 0]}
        material={floorMaterial}
        receiveShadow={shadowsEnabled}
      >
        <planeGeometry args={[64, 58]} />
      </mesh>

      {/* Soft Ambient-Occlusion Contact Shadow anchoring the bookcase base plinth onto the floor */}
      <mesh
        position={[0, floorY + 0.005, 0.12]}
        rotation={[-Math.PI / 2, 0, 0]}
        material={plinthShadowMaterial}
      >
        <planeGeometry args={[SHELF_WIDTH + 2.2, SHELF_DEPTH + 1.6]} />
      </mesh>

      {Array.from({ length: shelfCount }).map((_, i) => {
        const y = (i - (shelfCount - 1) / 2) * SHELF_HEIGHT_GAP - 1.25;
        const ceilingY =
          i === shelfCount - 1
            ? topY - (SHELF_THICKNESS + 0.08) / 2
            : (i + 1 - (shelfCount - 1) / 2) * SHELF_HEIGHT_GAP - 1.25 - SHELF_THICKNESS / 2;
        const floorBayY = y + SHELF_THICKNESS / 2;
        const bayH = Math.max(0.4, ceilingY - floorBayY);
        const bayMidY = (ceilingY + floorBayY) / 2;

        return (
          <React.Fragment key={i}>
            <group position={[0, y, 0]}>
              <mesh material={woodMaterial} receiveShadow castShadow>
                <boxGeometry args={[SHELF_WIDTH, SHELF_THICKNESS, SHELF_DEPTH]} />
              </mesh>
              <mesh
                position={[0, 0, SHELF_DEPTH / 2]}
                rotation={[0, 0, Math.PI / 2]}
                material={trimMaterial}
                castShadow
                receiveShadow
              >
                <cylinderGeometry args={[SHELF_THICKNESS / 2, SHELF_THICKNESS / 2, SHELF_WIDTH, 24]} />
              </mesh>
              <mesh
                position={[0, -SHELF_THICKNESS / 2 - 0.035, SHELF_DEPTH / 2 - 0.06]}
                material={trimMaterial}
                castShadow
                receiveShadow
              >
                <boxGeometry args={[SHELF_WIDTH, 0.07, 0.10]} />
              </mesh>
            </group>

            {/* Soft Recessed Ambient Occlusion inside each bookcase bay for natural cabinet depth */}
            <mesh
              position={[0, bayMidY, -SHELF_DEPTH / 2 + 0.145]}
              material={bayAoMaterial}
            >
              <planeGeometry args={[SHELF_WIDTH, bayH]} />
            </mesh>
          </React.Fragment>
        );
      })}

      <group position={[0, topY, 0]}>
        <mesh position={[0, 0, 0]} material={woodMaterial} castShadow receiveShadow>
          <boxGeometry args={[SHELF_WIDTH + 0.38, SHELF_THICKNESS + 0.08, SHELF_DEPTH + 0.14]} />
        </mesh>
        <mesh position={[0, 0.15, 0.04]} material={woodMaterial} castShadow receiveShadow>
          <boxGeometry args={[SHELF_WIDTH + 0.52, 0.12, SHELF_DEPTH + 0.22]} />
        </mesh>
        <mesh position={[0, 0.24, 0.07]} material={woodMaterial} castShadow receiveShadow>
          <boxGeometry args={[SHELF_WIDTH + 0.62, 0.08, SHELF_DEPTH + 0.28]} />
        </mesh>
      </group>

      <group position={[0, bottomY, 0]}>
        <mesh position={[0, 0, 0]} material={woodMaterial} receiveShadow castShadow>
          <boxGeometry args={[SHELF_WIDTH + 0.36, 0.28, SHELF_DEPTH + 0.12]} />
        </mesh>
        <mesh position={[0, -0.16, 0.04]} material={woodMaterial} receiveShadow castShadow>
          <boxGeometry args={[SHELF_WIDTH + 0.48, 0.12, SHELF_DEPTH + 0.2]} />
        </mesh>
      </group>

      {/* Self-contained left & right side walls with vertical wood grain trimmed cleanly between base plinth and top crown */}
      {[-1, 1].map((side) => {
        const xPos = side * (SHELF_WIDTH / 2 + SHELF_THICKNESS / 2);
        return (
          <group key={side} position={[xPos, midCaseY, 0]}>
            <mesh material={sideWoodMaterial} castShadow receiveShadow>
              <boxGeometry args={[SHELF_THICKNESS, exactCaseSpan + 0.14, SHELF_DEPTH]} />
            </mesh>
            <mesh position={[0, 0, SHELF_DEPTH / 2 + 0.03]} material={trimMaterial} castShadow receiveShadow>
              <boxGeometry args={[SHELF_THICKNESS + 0.08, exactCaseSpan + 0.16, 0.06]} />
            </mesh>
          </group>
        );
      })}

      {/* Interior backpanel covering ONLY the backside of the bookshelf (shaded smoothly via bayAoMaterial) */}
      <mesh position={[0, midCaseY, -SHELF_DEPTH / 2 + 0.07]} material={backMaterial} castShadow>
        <boxGeometry args={[SHELF_WIDTH + 0.16, exactCaseSpan, 0.14]} />
      </mesh>
    </group>
  );
});

export function GlidedPlacementPlane({
  totalShelves,
  books,
  editingBook,
  isMobile,
  hoveredPlacement,
  onHoverSlot,
  onConfirmPlacement,
  onStartDrag,
  onEndDrag
}: {
  totalShelves: number;
  books: SavedBook[];
  editingBook: SavedBook;
  isMobile: boolean;
  hoveredPlacement: { row: number; slot: number } | null;
  onHoverSlot: (slot: { row: number; slot: number }) => void;
  onConfirmPlacement: (row: number, slot: number) => void;
  onStartDrag: () => void;
  onEndDrag: () => void;
}) {
  const isPointerDown = useRef(false);

  const calculatePlacement = (point: THREE.Vector3) => {
    let closestRow = 0;
    let minRowDist = Infinity;
    for (let r = 0; r < totalShelves; r++) {
      const shelfTopY = (r - (totalShelves - 1) / 2) * SHELF_HEIGHT_GAP - 1.25 + SHELF_THICKNESS / 2;
      const dist = Math.abs(point.y - (shelfTopY + 1.15));
      if (dist < minRowDist) {
        minRowDist = dist;
        closestRow = r;
      }
    }

    const rowBooks = books
      .filter(b => (b.shelfRow ?? 0) === closestRow && b.id !== editingBook.id)
      .sort((a, b) => (a.shelfIndex ?? 0) - (b.shelfIndex ?? 0));

    const thicknesses = rowBooks.map(b => getBookDimensions(b).thickness);
    const N = rowBooks.length;

    if (N === 0) {
      return { row: closestRow, slot: 0 };
    }

    const existingTotalW = thicknesses.reduce((s, t) => s + t, 0) + Math.max(0, N - 1) * BOOK_GAP;
    let curX = -existingTotalW / 2;
    let slot = N;
    for (let i = 0; i < N; i++) {
      const bookCenter = curX + thicknesses[i] / 2;
      if (point.x < bookCenter) {
        slot = i;
        break;
      }
      curX += thicknesses[i] + BOOK_GAP;
    }

    return { row: closestRow, slot };
  };

  return (
    <mesh
      position={[0, 0, 1.55]}
      onPointerDown={(e) => {
        e.stopPropagation();
        isPointerDown.current = true;
        onStartDrag();
        if (e.point) {
          const res = calculatePlacement(e.point);
          onHoverSlot(res);
          if (!isMobile) {
            onConfirmPlacement(res.row, res.slot);
          }
        }
      }}
      onPointerMove={(e) => {
        if (e.point) {
          if (!isMobile || isPointerDown.current) {
            e.stopPropagation();
            const res = calculatePlacement(e.point);
            onHoverSlot(res);
          }
        }
      }}
      onPointerUp={(e) => {
        e.stopPropagation();
        if (isMobile && isPointerDown.current && hoveredPlacement) {
          onConfirmPlacement(hoveredPlacement.row, hoveredPlacement.slot);
        }
        isPointerDown.current = false;
        onEndDrag();
      }}
      onPointerCancel={() => {
        isPointerDown.current = false;
        onEndDrag();
      }}
    >
      <planeGeometry args={[SHELF_WIDTH + 4, totalShelves * SHELF_HEIGHT_GAP + 4]} />
      <meshBasicMaterial transparent opacity={0} depthWrite={false} />
    </mesh>
  );
}

export function GhostBookPreview({
  totalShelves,
  books,
  editingBook,
  hoveredPlacement
}: {
  totalShelves: number;
  books: SavedBook[];
  editingBook: SavedBook | null;
  hoveredPlacement: { row: number; slot: number } | null;
}) {
  const row = hoveredPlacement?.row ?? 0;
  const slot = hoveredPlacement?.slot ?? 0;

  const rowBooks = books
    .filter(b => (b.shelfRow ?? 0) === row && b.id !== editingBook?.id)
    .sort((a, b) => (a.shelfIndex ?? 0) - (b.shelfIndex ?? 0));

  const previewDim = editingBook
    ? getBookDimensions(editingBook)
    : { thickness: 0.35, height: 2.15, depth: 1.55 };

  const thicknesses = rowBooks.map(b => getBookDimensions(b).thickness);
  const totalW =
    thicknesses.reduce((sum, t) => sum + t, 0) +
    Math.max(0, rowBooks.length - 1) * BOOK_GAP +
    previewDim.thickness +
    (rowBooks.length > 0 ? BOOK_GAP : 0);

  let runX = -totalW / 2;
  let ghostX = 0;
  for (let i = 0; i <= rowBooks.length; i++) {
    if (i === slot) {
      ghostX = runX + previewDim.thickness / 2;
      break;
    }
    runX += thicknesses[i] + BOOK_GAP;
  }

  const shelfTopY = (row - (totalShelves - 1) / 2) * SHELF_HEIGHT_GAP - 1.25 + SHELF_THICKNESS / 2;
  const ghostY = shelfTopY + previewDim.height / 2;

  return (
    <group position={[ghostX, ghostY, 0]}>
      <mesh>
        <boxGeometry args={[previewDim.thickness, previewDim.height, previewDim.depth]} />
        <meshBasicMaterial color="#f5efe6" transparent opacity={0.48} />
      </mesh>
    </group>
  );
}
