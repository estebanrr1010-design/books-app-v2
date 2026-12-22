import React, { useState, useRef, useEffect, useLayoutEffect, useMemo } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { BookPageEntry, SavedBook } from '../db';
import {
  SHELF_HEIGHT_GAP,
  SHELF_THICKNESS,
  getBookDimensions,
  extractRichCoverColor,
  cacheBookCoverLocally,
  getInstantCoverSrc,
  isKnownInvalidCoverUrl,
  upgradeBookCoverUrl
} from '../books/bookUtils';
import {
  getSharedPageTextures,
  getSharedClothBumpTexture,
  getSharedLeatherBumpTexture,
  getSharedPaperGrainBumpTexture,
  getSharedNeutralCoverPlaceholder,
  createPublisherSpinePBR,
  createPublisherFrontCoverTexture,
  createPublisherBackCoverTexture,
  createOpenPageTexture,
  persistentCoverTexCache,
  persistentSpineTexCache
} from './pbrAssets';
import { getGlobalActiveQualityTier } from './devicePerformance';

const VEC_ONE = new THREE.Vector3(1, 1, 1);
const VEC_TINY = new THREE.Vector3(0.01, 0.01, 0.01);
const VEC_HOLD = new THREE.Vector3(-1.35, -0.75, 5.5);
const SCRATCH_TARGET = new THREE.Vector3();
const SCRATCH_SCALE = new THREE.Vector3();

function createPaperbackGeometry(thickness: number, height: number, depth: number) {
  const geom = new THREE.BoxGeometry(thickness, height, depth, 10, 1, 8);
  const pos = geom.attributes.position;
  const halfX = thickness / 2;
  const halfZ = depth / 2;
  const r = Math.min(thickness * 0.28, 0.048);

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);

    if (z > halfZ - r) {
      if (x > halfX - r) {
        const cx = halfX - r;
        const cz = halfZ - r;
        const dx = x - cx;
        const dz = z - cz;
        const len = Math.hypot(dx, dz);
        if (len > r) {
          pos.setX(i, cx + (dx / len) * r);
          pos.setZ(i, cz + (dz / len) * r);
        }
      } else if (x < -halfX + r) {
        const cx = -halfX + r;
        const cz = halfZ - r;
        const dx = x - cx;
        const dz = z - cz;
        const len = Math.hypot(dx, dz);
        if (len > r) {
          pos.setX(i, cx + (dx / len) * r);
          pos.setZ(i, cz + (dz / len) * r);
        }
      }
    }
  }

  geom.computeVertexNormals();
  return geom;
}

function createHardcoverSpineGeometry(thickness: number, jacketHeight: number, spineThick: number) {
  const geom = new THREE.BoxGeometry(thickness, jacketHeight, spineThick, 10, 1, 1);
  const pos = geom.attributes.position;
  const halfX = thickness / 2;

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const normX = x / halfX;
    const arch = (1 - normX * normX) * (thickness * 0.14 + 0.02);
    pos.setZ(i, pos.getZ(i) + arch);
  }

  geom.computeVertexNormals();
  return geom;
}

// Seamless curved reading page stemming directly from the EXACT central spine line (x = 0, z = 0)!
function createSeamlessOpenPageGeometry(side: 'left' | 'right', pageHeight: number, pageDepth: number) {
  const segsZ = 22;
  const geom = new THREE.PlaneGeometry(pageDepth, pageHeight, segsZ, 1);

  if (side === 'left') {
    geom.rotateY(-Math.PI / 2);
    geom.translate(0, 0, -pageDepth / 2);
  } else {
    geom.rotateY(Math.PI / 2);
    geom.translate(0, 0, -pageDepth / 2);
  }

  const pos = geom.attributes.position;
  const dir = side === 'left' ? -1 : 1;
  for (let i = 0; i < pos.count; i++) {
    const z = pos.getZ(i); // 0 at exact center gutter line, -pageDepth at outer fore-edge
    const u = Math.min(1, Math.max(0, -z / pageDepth));
    // At u = 0 (center binding crease), arch === 0 so left & right pages share the EXACT (0, y, 0) spine line with zero gap!
    const arch = Math.sin(Math.pow(u, 0.78) * Math.PI) * 0.072;
    pos.setX(i, dir * arch);
  }

  geom.computeVertexNormals();
  return geom;
}

// Tapered half-page-block wedge behind the curved reading page: pinches cleanly to x=0 at z=0 so zero gap or overlap at the gutter!
function createTaperedWingBlockGeometry(
  side: 'left' | 'right',
  wingThick: number,
  pageHeight: number,
  pageDepth: number
) {
  const segsZ = 22;
  const geom = new THREE.BoxGeometry(wingThick, pageHeight, pageDepth, 1, 1, segsZ);
  const dir = side === 'left' ? 1 : -1;
  // Place box so inner face is at x = 0, outer face at x = dir * wingThick, and Z runs from 0 to -pageDepth
  geom.translate((dir * wingThick) / 2, 0, -pageDepth / 2);

  const pos = geom.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const u = Math.min(1, Math.max(0, -z / pageDepth));
    // Taper thickness smoothly near the spine hinge (u < 0.16) so both halves pinch into a single tight binding line at (0, y, 0)
    const taper = Math.min(1, 0.08 + u * 5.2);
    // Follow the curved reading page contour so the reading page rests flush on top of the page block!
    const arch = -dir * Math.sin(Math.pow(u, 0.78) * Math.PI) * 0.070;
    pos.setX(i, x * taper + arch);
  }

  geom.computeVertexNormals();
  return geom;
}

export interface LiveBookPose {
  pos: [number, number, number];
  quat: [number, number, number, number];
  scale: number;
}

export interface BookMeshProps {
  book: SavedBook;
  shelfX: number;
  shelfRow: number;
  leanAngleZ: number;
  totalShelves: number;
  isSelected: boolean;
  isFlipped: boolean;
  isBookOpen: boolean;
  showDetailsSheet: boolean;
  activeLeftEntry?: BookPageEntry;
  activeRightEntry?: BookPageEntry;
  entryCount: number;
  pageTurnSignal: number; // increments (+1 / -1) to trigger 3D flipping sheet animation
  isDeleting: boolean;
  isHighlighted: boolean;
  isPlacing: boolean;
  isHovered: boolean;
  isNeighborHovered: boolean;
  isEditingOrAdding: boolean;
  isBrowseMode: boolean;
  isMobile: boolean;
  hasSelection: boolean;
  keepShelfVisibleOnSelect?: boolean;
  shadowsEnabled?: boolean;
  livePosesRef?: React.MutableRefObject<Map<number, LiveBookPose>>;
  placementMode: 'glide' | 'dpad';
  ghostNormPos: { x: number; y: number } | null;
  pointerPos: React.MutableRefObject<{ x: number; y: number }>;
  onHover: (id: number) => void;
  onUnhover: (id: number) => void;
  onSelect: (id: number) => void;
  onTurnOpenPage?: (delta: number) => void;
}

export const BookMesh = React.memo(function BookMesh({
  book,
  shelfX,
  shelfRow,
  leanAngleZ,
  totalShelves,
  isSelected,
  isFlipped,
  isBookOpen,
  showDetailsSheet,
  activeLeftEntry,
  activeRightEntry,
  entryCount,
  pageTurnSignal,
  isDeleting,
  isHighlighted,
  isPlacing,
  isHovered,
  isNeighborHovered,
  isEditingOrAdding,
  isBrowseMode,
  isMobile,
  hasSelection,
  keepShelfVisibleOnSelect = false,
  shadowsEnabled = true,
  livePosesRef,
  placementMode,
  ghostNormPos,
  pointerPos,
  onHover,
  onUnhover,
  onSelect,
  onTurnOpenPage
}: BookMeshProps) {
  const groupRef = useRef<THREE.Group>(null!);
  const closedBodyRef = useRef<THREE.Group>(null!);
  const openSpreadRef = useRef<THREE.Group>(null!);
  const leftWingRef = useRef<THREE.Group>(null!);
  const rightWingRef = useRef<THREE.Group>(null!);
  const flipSheetRef = useRef<THREE.Mesh>(null!);

  const [extractedColor, setExtractedColor] = useState<string>(
    book.extractedColor || book.color || '#3d3028'
  );

  const inspectRot = useRef({ x: 0, y: 0 });
  const isDraggingInspect = useRef(false);
  const pointerDownPos = useRef({ x: 0, y: 0 });
  const lastDragPos = useRef({ x: 0, y: 0 });
  const openProgress = useRef(0);

  // 3D Page-Flip Sheet Animation State
  const prevSignalRef = useRef(pageTurnSignal);
  const flipAnimRef = useRef<{ active: boolean; dir: 1 | -1; t: number }>({
    active: false,
    dir: 1,
    t: 1
  });

  useEffect(() => {
    if (pageTurnSignal !== prevSignalRef.current) {
      const dir = pageTurnSignal > prevSignalRef.current ? 1 : -1;
      prevSignalRef.current = pageTurnSignal;
      if (isSelected && isBookOpen) {
        flipAnimRef.current = { active: true, dir, t: 0 };
      }
    }
  }, [pageTurnSignal, isSelected, isBookOpen]);

  const { thickness, height, depth, pageHeight, isHardcover, overhangY } = useMemo(
    () => getBookDimensions(book),
    [book]
  );

  const defaultX = shelfX;
  const shelfTopY = (shelfRow - (totalShelves - 1) / 2) * SHELF_HEIGHT_GAP - 1.25 + SHELF_THICKNESS / 2;
  const defaultY = shelfTopY + (height / 2) * Math.cos(Math.abs(leanAngleZ));

  useLayoutEffect(() => {
    if (!groupRef.current) return;
    if (isPlacing) {
      groupRef.current.position.copy(VEC_HOLD);
    } else {
      groupRef.current.position.set(defaultX, defaultY, 0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (groupRef.current) {
      // Disable raycasting on ALL books while placing/moving, or on background books while one is selected!
      const blockRaycast = isPlacing || isEditingOrAdding || (hasSelection && !isSelected);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (groupRef.current as any).raycast = blockRaycast
        ? () => null
        : THREE.Mesh.prototype.raycast;
    }
  }, [isPlacing, isEditingOrAdding, hasSelection, isSelected]);

  useEffect(() => {
    if (!book.coverDataUrl && book.coverUrl) {
      cacheBookCoverLocally(book.coverUrl, book.id).catch(() => {});
    }
  }, [book.coverUrl, book.coverDataUrl, book.id]);

  useEffect(() => {
    if (book.extractedColor) {
      return;
    }
    const src = book.coverDataUrl || book.coverUrl;
    if (!src) return;
    let alive = true;
    extractRichCoverColor(src, book.color || '#3d3028', book.id).then((hex) => {
      if (alive) setExtractedColor(hex);
    });
    return () => {
      alive = false;
    };
  }, [book.coverUrl, book.coverDataUrl, book.extractedColor, book.color, book.id]);

  const activeBaseColor = book.extractedColor || extractedColor || book.color || '#3d3028';

  const effectiveFinish = useMemo(() => {
    if (book.bindingFinish && book.bindingFinish !== 'auto') return book.bindingFinish;
    return isHardcover ? 'cloth' : 'glossy';
  }, [book.bindingFinish, isHardcover]);

  const foilStyle = book.foilStyle || 'auto';

  const materialBundle = useMemo(() => {
    const ownedTextures: THREE.Texture[] = [];
    const sharedPages = getSharedPageTextures();
    const clothBump = getSharedClothBumpTexture();
    const leatherBump = getSharedLeatherBumpTexture();
    const paperBump = getSharedPaperGrainBumpTexture();

    const surfaceBump =
      effectiveFinish === 'cloth'
        ? clothBump
        : effectiveFinish === 'leather'
        ? leatherBump
        : paperBump;

    const surfaceBumpScale =
      effectiveFinish === 'cloth'
        ? 0.016
        : effectiveFinish === 'leather'
        ? 0.024
        : effectiveFinish === 'matte'
        ? 0.009
        : 0.003;

    const bindingRoughness =
      effectiveFinish === 'cloth'
        ? 0.72
        : effectiveFinish === 'leather'
        ? 0.40
        : effectiveFinish === 'matte'
        ? 0.66
        : 0.22;

    const topBottomPageMat = new THREE.MeshStandardMaterial({
      map: sharedPages.topBottomMap,
      bumpMap: sharedPages.topBottomBump,
      bumpScale: 0.028,
      roughness: 0.86,
      color: '#fcf7ec',
      transparent: false,
      depthWrite: true
    });

    const foreEdgePageMat = new THREE.MeshStandardMaterial({
      map: sharedPages.foreEdgeMap,
      bumpMap: sharedPages.foreEdgeBump,
      bumpScale: 0.028,
      roughness: 0.86,
      color: '#fcf7ec',
      transparent: false,
      depthWrite: true
    });

    let spineMat: THREE.MeshStandardMaterial;
    if (book.spineUrl) {
      const cachedSpineTex = persistentSpineTexCache.get(book.spineUrl) || null;
      // Bind cached spine texture immediately, or lightweight placeholder tinted to base color while loading (0 wasted 1536px canvases!)
      spineMat = new THREE.MeshStandardMaterial({
        map: cachedSpineTex || getSharedNeutralCoverPlaceholder(),
        color: cachedSpineTex ? '#ffffff' : activeBaseColor,
        bumpMap: surfaceBump,
        bumpScale: surfaceBumpScale * 0.6,
        metalness: 0.03,
        roughness: Math.max(0.42, bindingRoughness * 0.85),
        transparent: false,
        depthWrite: true
      });
    } else {
      const spinePBR = createPublisherSpinePBR(
        book.title,
        book.author,
        activeBaseColor,
        thickness,
        isHardcover,
        foilStyle
      );
      ownedTextures.push(spinePBR.map, spinePBR.metalnessMap, spinePBR.bumpMap);
      spineMat = new THREE.MeshStandardMaterial({
        map: spinePBR.map,
        metalnessMap: spinePBR.metalnessMap,
        bumpMap: spinePBR.bumpMap,
        bumpScale: 0.018,
        metalness: 0.85,
        roughness: Math.min(0.58, bindingRoughness),
        transparent: false,
        depthWrite: true
      });
    }

    // Back cover sits hidden against neighboring books on the shelf — defer 640x896 synopsis/barcode canvas until selected!
    const backCoverMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(activeBaseColor).multiplyScalar(0.84),
      bumpMap: surfaceBump,
      bumpScale: surfaceBumpScale,
      roughness: bindingRoughness,
      metalness: 0.03,
      transparent: false,
      depthWrite: true
    });

    const upgradedUrl = book.coverUrl ? upgradeBookCoverUrl(book.coverUrl) : '';
    const instantCoverSrc = getInstantCoverSrc({
      coverDataUrl: book.coverDataUrl,
      coverUrl: book.coverUrl
    });
    const cachedCoverTex =
      (upgradedUrl && persistentCoverTexCache.get(upgradedUrl)) ||
      (instantCoverSrc && persistentCoverTexCache.get(instantCoverSrc)) ||
      (book.coverDataUrl && persistentCoverTexCache.get(book.coverDataUrl)) ||
      (book.coverUrl && persistentCoverTexCache.get(book.coverUrl)) ||
      null;

    const hasValidCoverSource = Boolean(
      book.coverDataUrl || (book.coverUrl && !isKnownInvalidCoverUrl(book.coverUrl))
    );

    let initialFrontTex: THREE.Texture;
    let initialFrontColor = '#ffffff';
    if (cachedCoverTex) {
      initialFrontTex = cachedCoverTex;
    } else if (hasValidCoverSource) {
      // Lightweight 4x4 placeholder while async cover image decodes — avoids allocating an unused 640x920 canvas!
      initialFrontTex = getSharedNeutralCoverPlaceholder();
      initialFrontColor = activeBaseColor;
    } else {
      const fallbackFrontTex = createPublisherFrontCoverTexture(
        book.title,
        book.author,
        activeBaseColor,
        foilStyle
      );
      ownedTextures.push(fallbackFrontTex);
      initialFrontTex = fallbackFrontTex;
    }

    const frontMat = new THREE.MeshStandardMaterial({
      map: initialFrontTex,
      color: initialFrontColor,
      bumpMap: effectiveFinish === 'leather' ? leatherBump : paperBump,
      bumpScale: effectiveFinish === 'leather' ? 0.016 : 0.004,
      roughness: effectiveFinish === 'matte' ? 0.66 : 0.40,
      metalness: 0.01,
      transparent: false,
      depthWrite: true
    });

    const jacketTrimMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(activeBaseColor).multiplyScalar(0.76),
      bumpMap: surfaceBump,
      bumpScale: surfaceBumpScale,
      roughness: bindingRoughness,
      metalness: 0.04,
      side: THREE.DoubleSide,
      transparent: false,
      depthWrite: true
    });

    const endpaperMat = new THREE.MeshStandardMaterial({
      color: '#f5efe0',
      bumpMap: paperBump,
      bumpScale: 0.006,
      roughness: 0.88,
      side: THREE.DoubleSide,
      transparent: false,
      depthWrite: true
    });

    const headbandMat = new THREE.MeshStandardMaterial({
      color: '#c49d5e',
      roughness: 0.65,
      metalness: 0.15,
      transparent: false,
      depthWrite: true
    });

    const ribbonMat = new THREE.MeshStandardMaterial({
      color: book.readingStatus === 'finished' ? '#7aa384' : '#9e3832',
      roughness: 0.42,
      metalness: 0.06,
      side: THREE.DoubleSide,
      transparent: false,
      depthWrite: true
    });

    const allMaterials: THREE.Material[] = [
      frontMat,
      backCoverMat,
      topBottomPageMat,
      foreEdgePageMat,
      spineMat,
      jacketTrimMat,
      endpaperMat,
      headbandMat,
      ribbonMat
    ];

    return {
      frontMat,
      backCoverMat,
      topBottomPageMat,
      foreEdgePageMat,
      spineMat,
      jacketTrimMat,
      endpaperMat,
      headbandMat,
      ribbonMat,
      all: allMaterials,
      ownedTextures
    };
  }, [
    book.coverUrl,
    book.coverDataUrl,
    book.spineUrl,
    book.title,
    book.author,
    book.readingStatus,
    activeBaseColor,
    thickness,
    isHardcover,
    effectiveFinish,
    foilStyle
  ]);

  // Lazily build the detailed publisher back-cover texture (synopsis + ISBN barcode) ONLY when selected!
  useEffect(() => {
    if (!isSelected) return;
    const backTex = createPublisherBackCoverTexture(
      book.title,
      book.author,
      book.review || 'No synopsis provided.',
      book.isbn,
      activeBaseColor,
      foilStyle
    );
    materialBundle.backCoverMat.color.set('#ffffff');
    materialBundle.backCoverMat.map = backTex;
    materialBundle.backCoverMat.needsUpdate = true;

    return () => {
      if (materialBundle.backCoverMat.map === backTex) {
        materialBundle.backCoverMat.map = null;
        materialBundle.backCoverMat.color.set(activeBaseColor).multiplyScalar(0.84);
        materialBundle.backCoverMat.needsUpdate = true;
      }
      backTex.dispose();
    };
  }, [
    isSelected,
    book.title,
    book.author,
    book.review,
    book.isbn,
    activeBaseColor,
    foilStyle,
    materialBundle
  ]);

  // StrictMode-safe async texture loader for photographed spineUrl (re-runs cleanly on StrictMode remount & shelf switch!)
  useEffect(() => {
    if (!book.spineUrl) return;
    const existing = persistentSpineTexCache.get(book.spineUrl);
    if (existing) {
      if (materialBundle.spineMat.map !== existing) {
        materialBundle.spineMat.color.set('#ffffff');
        materialBundle.spineMat.map = existing;
        materialBundle.spineMat.needsUpdate = true;
      }
      return;
    }

    let alive = true;
    const img = new Image();
    if (!book.spineUrl.startsWith('data:')) {
      img.crossOrigin = 'Anonymous';
    }
    img.onload = () => {
      const tier = getGlobalActiveQualityTier();
      const tex = new THREE.Texture(img);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = tier === 'low' ? 2 : tier === 'balanced' ? 4 : 16;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.needsUpdate = true;
      persistentSpineTexCache.set(book.spineUrl!, tex);
      if (alive) {
        materialBundle.spineMat.color.set('#ffffff');
        materialBundle.spineMat.map = tex;
        materialBundle.spineMat.needsUpdate = true;
      }
    };
    img.src = book.spineUrl;
    return () => {
      alive = false;
    };
  }, [book.spineUrl, materialBundle]);

  // StrictMode-safe async HD texture loader for book coverUrl / coverDataUrl (auto-upgrades legacy low-res zoom=1 / -M.jpg covers!)
  useEffect(() => {
    const instantSrc = getInstantCoverSrc({
      coverDataUrl: book.coverDataUrl,
      coverUrl: book.coverUrl
    });
    const hdRemoteUrl =
      book.coverUrl && !isKnownInvalidCoverUrl(book.coverUrl)
        ? upgradeBookCoverUrl(book.coverUrl)
        : '';
    const canUpgradeLegacyThumb =
      Boolean(hdRemoteUrl) &&
      Boolean(book.coverUrl) &&
      hdRemoteUrl !== book.coverUrl &&
      !persistentCoverTexCache.has(hdRemoteUrl);

    if (!instantSrc && !hdRemoteUrl) return;

    const existingHd = hdRemoteUrl ? persistentCoverTexCache.get(hdRemoteUrl) : undefined;
    if (existingHd) {
      if (materialBundle.frontMat.map !== existingHd) {
        materialBundle.frontMat.color.set('#ffffff');
        materialBundle.frontMat.map = existingHd;
        materialBundle.frontMat.needsUpdate = true;
      }
      return;
    }

    const existingInstant =
      (instantSrc && persistentCoverTexCache.get(instantSrc)) ||
      (book.coverUrl ? persistentCoverTexCache.get(book.coverUrl) : undefined);

    if (existingInstant && materialBundle.frontMat.map !== existingInstant) {
      materialBundle.frontMat.color.set('#ffffff');
      materialBundle.frontMat.map = existingInstant;
      materialBundle.frontMat.needsUpdate = true;
    }

    if (existingInstant && !canUpgradeLegacyThumb) {
      return;
    }

    let alive = true;

    const applyProceduralFallbackIfNeeded = () => {
      if (!alive) return;
      if (materialBundle.frontMat.map === getSharedNeutralCoverPlaceholder()) {
        const fb = createPublisherFrontCoverTexture(
          book.title,
          book.author,
          activeBaseColor,
          foilStyle
        );
        materialBundle.ownedTextures.push(fb);
        materialBundle.frontMat.color.set('#ffffff');
        materialBundle.frontMat.map = fb;
        materialBundle.frontMat.needsUpdate = true;
      }
    };

    const loadTexFromSrc = (src: string, cacheKeys: string[], isHdUpgrade: boolean) => {
      if (!src) return;
      const img = new Image();
      if (!src.startsWith('data:')) {
        img.crossOrigin = 'Anonymous';
      }
      img.onload = () => {
        const nw = img.naturalWidth || img.width;
        const nh = img.naturalHeight || img.height;
        if (nw <= 3 || nh <= 3) {
          if (!isHdUpgrade) applyProceduralFallbackIfNeeded();
          return;
        }
        // Reject tiny fallback if we already have a sharper texture applied
        if (isHdUpgrade && nw < 260 && existingInstant) return;

        const tier = getGlobalActiveQualityTier();
        const tex = new THREE.Texture(img);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = tier === 'low' ? 2 : tier === 'balanced' ? 4 : 16;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.needsUpdate = true;
        for (const k of cacheKeys) {
          if (k) persistentCoverTexCache.set(k, tex);
        }
        if (isHdUpgrade && book.id !== undefined) {
          cacheBookCoverLocally(src, book.id).catch(() => {});
        }
        if (alive) {
          materialBundle.frontMat.color.set('#ffffff');
          materialBundle.frontMat.map = tex;
          materialBundle.frontMat.needsUpdate = true;
        }
      };
      img.onerror = () => {
        if (!isHdUpgrade) applyProceduralFallbackIfNeeded();
      };
      img.src = src;
    };

    if (!existingInstant && instantSrc) {
      loadTexFromSrc(
        instantSrc,
        [instantSrc, book.coverDataUrl || '', !canUpgradeLegacyThumb ? book.coverUrl || '' : ''],
        false
      );
    }

    if (canUpgradeLegacyThumb && hdRemoteUrl) {
      loadTexFromSrc(hdRemoteUrl, [hdRemoteUrl, book.coverUrl || ''], true);
    }

    return () => {
      alive = false;
    };
  }, [
    book.id,
    book.title,
    book.author,
    book.coverUrl,
    book.coverDataUrl,
    activeBaseColor,
    foilStyle,
    materialBundle
  ]);

  // Dispose only replaced previous materialBundles (never dispose the currently mounted bundle during StrictMode double-effect!)
  const prevBundleRef = useRef<typeof materialBundle | null>(null);
  useEffect(() => {
    if (prevBundleRef.current && prevBundleRef.current !== materialBundle) {
      const old = prevBundleRef.current;
      old.all.forEach((m) => m.dispose());
      old.ownedTextures.forEach((t) => t.dispose());
    }
    prevBundleRef.current = materialBundle;
  }, [materialBundle]);

  useEffect(() => {
    return () => {
      // Defer unmount check by a microtask/frame? No—on actual unmount, groupRef.current becomes null after detach
    };
  }, []);

  const openPageMaterials = useMemo(() => {
    if (!isSelected) return null;
    const leftTex = createOpenPageTexture('left', book.title, book.author, activeLeftEntry);
    const rightTex = createOpenPageTexture('right', book.title, book.author, activeRightEntry);

    // Matte high-roughness zero-bump surface so 1200x1680 ink typography stays razor-sharp with zero glare!
    const leftMat = new THREE.MeshStandardMaterial({
      map: leftTex,
      roughness: 0.95,
      metalness: 0.0,
      side: THREE.DoubleSide
    });
    const rightMat = new THREE.MeshStandardMaterial({
      map: rightTex,
      roughness: 0.95,
      metalness: 0.0,
      side: THREE.DoubleSide
    });
    const flipMat = new THREE.MeshStandardMaterial({
      color: '#efe6d4',
      roughness: 0.92,
      side: THREE.DoubleSide
    });

    return {
      leftMat,
      rightMat,
      flipMat,
      dispose: () => {
        leftMat.dispose();
        rightMat.dispose();
        flipMat.dispose();
        leftTex.dispose();
        rightTex.dispose();
      }
    };
  }, [isSelected, book.title, book.author, activeLeftEntry, activeRightEntry]);

  useEffect(() => {
    return () => {
      openPageMaterials?.dispose();
    };
  }, [openPageMaterials]);

  const paperbackMaterialArray = useMemo(
    () => [
      materialBundle.frontMat,
      materialBundle.backCoverMat,
      materialBundle.topBottomPageMat,
      materialBundle.topBottomPageMat,
      materialBundle.spineMat,
      materialBundle.foreEdgePageMat
    ],
    [materialBundle]
  );

  const hardcoverDimensions = useMemo(() => {
    if (!isHardcover) return null;
    const boardThickness = 0.036;
    const overhangZ = 0.05;
    const spineWallThickness = 0.024;

    const zFore = -(depth / 2 + overhangZ);
    const zSpineBack = depth / 2 - spineWallThickness;
    const boardDepth = zSpineBack - zFore;
    const boardCenterZ = (zFore + zSpineBack) / 2;

    const pagesW = Math.max(thickness - boardThickness * 2 - 0.016, 0.06);
    const pagesH = pageHeight;
    const pagesD = depth - 0.05;
    const pagesZ = -(overhangZ * 0.4);

    const spineCenterZ = depth / 2 - spineWallThickness / 2;

    return {
      boardThickness,
      overhangY,
      overhangZ,
      jacketHeight: height,
      boardDepth,
      boardCenterZ,
      pagesW,
      pagesH,
      pagesD,
      pagesZ,
      spineWallThickness,
      spineCenterZ
    };
  }, [isHardcover, thickness, height, depth, pageHeight, overhangY]);

  const paperbackGeom = useMemo(() => {
    if (isHardcover) return null;
    return createPaperbackGeometry(thickness, height, depth);
  }, [isHardcover, thickness, height, depth]);

  useEffect(() => {
    return () => {
      paperbackGeom?.dispose();
    };
  }, [paperbackGeom]);

  const hardcoverSpineGeom = useMemo(() => {
    if (!isHardcover || !hardcoverDimensions) return null;
    return createHardcoverSpineGeometry(
      thickness,
      hardcoverDimensions.jacketHeight,
      hardcoverDimensions.spineWallThickness
    );
  }, [isHardcover, thickness, hardcoverDimensions]);

  useEffect(() => {
    return () => {
      hardcoverSpineGeom?.dispose();
    };
  }, [hardcoverSpineGeom]);

  const wingPageThick = Math.max((thickness - 0.064) / 2, 0.035);
  const pDepth = depth - 0.06;

  // Seamless open-book geometries sharing the EXACT (0, y, 0) center spine line!
  const openGeoms = useMemo(() => {
    if (!isSelected) return null;
    return {
      leftPage: createSeamlessOpenPageGeometry('left', pageHeight, pDepth),
      rightPage: createSeamlessOpenPageGeometry('right', pageHeight, pDepth),
      leftBlock: createTaperedWingBlockGeometry('left', wingPageThick, pageHeight, pDepth),
      rightBlock: createTaperedWingBlockGeometry('right', wingPageThick, pageHeight, pDepth)
    };
  }, [isSelected, pageHeight, pDepth, wingPageThick]);

  useEffect(() => {
    return () => {
      openGeoms?.leftPage.dispose();
      openGeoms?.rightPage.dispose();
      openGeoms?.leftBlock.dispose();
      openGeoms?.rightBlock.dispose();
    };
  }, [openGeoms]);

  const showRibbon = entryCount > 0 || book.readingStatus === 'reading' || book.readingStatus === 'favorite';
  const settledShelfKeyRef = useRef<string>('');

  useFrame((state, delta) => {
    if (!groupRef.current) return;

    // Fast O(1) early-exit when resting statically on the shelf (0 vector math, 0 material loops across idle library!)
    const targetOpacity =
      hasSelection && !isSelected && !isPlacing && !keepShelfVisibleOnSelect ? 0.0 : 1.0;
    const canRipple = !hasSelection && !isEditingOrAdding && !isPlacing;
    const isPrimaryElevated = canRipple && (isHovered || isHighlighted);
    const isNeighborRipple = canRipple && !isPrimaryElevated && isNeighborHovered && !isBrowseMode;
    const canFastExitOnShelf =
      !isSelected &&
      !isBookOpen &&
      !isDeleting &&
      !isPlacing &&
      !isPrimaryElevated &&
      !isNeighborRipple &&
      openProgress.current < 0.0005 &&
      !flipAnimRef.current.active &&
      targetOpacity === 1.0;

    const restKey = canFastExitOnShelf
      ? `${defaultX.toFixed(4)}:${defaultY.toFixed(4)}:${leanAngleZ.toFixed(4)}`
      : '';
    if (restKey && settledShelfKeyRef.current === restKey) {
      return;
    }
    settledShelfKeyRef.current = '';

    const dt = Math.min(delta, 0.05);

    const targetOpen = isSelected && isBookOpen ? 1.0 : 0.0;
    openProgress.current = THREE.MathUtils.damp(openProgress.current, targetOpen, 8.0, dt);

    if (closedBodyRef.current) {
      closedBodyRef.current.visible = openProgress.current < 0.08;
    }
    if (openSpreadRef.current) {
      openSpreadRef.current.visible = openProgress.current >= 0.08;
    }
    if (leftWingRef.current && rightWingRef.current) {
      // Flatter 156° open spread (1.36 rad per wing) so open-book lettering faces the reader squarely and clearly!
      const wingAngle = THREE.MathUtils.lerp(0.01, 1.36, openProgress.current);
      leftWingRef.current.rotation.y = -wingAngle;
      rightWingRef.current.rotation.y = wingAngle;
    }

    // Animate 3D page-turning sheet across the central binding crease!
    if (flipSheetRef.current) {
      const anim = flipAnimRef.current;
      if (anim.active) {
        anim.t = Math.min(1, anim.t + dt * 3.1);
        const ease = 0.5 - 0.5 * Math.cos(anim.t * Math.PI);
        const startA = anim.dir > 0 ? 1.25 : -1.25;
        const endA = anim.dir > 0 ? -1.25 : 1.25;
        flipSheetRef.current.visible = true;
        flipSheetRef.current.rotation.y = THREE.MathUtils.lerp(startA, endA, ease);
        if (anim.t >= 1) {
          anim.active = false;
          flipSheetRef.current.visible = false;
        }
      } else {
        flipSheetRef.current.visible = false;
      }
    }

    if (isDeleting) {
      SCRATCH_TARGET.set(groupRef.current.position.x, defaultY - 0.6, -1.2);
      groupRef.current.position.lerp(SCRATCH_TARGET, dt * 1.8);
      groupRef.current.scale.lerp(VEC_TINY, dt * 2.2);

      materialBundle.all.forEach((m) => {
        if (!m.transparent) {
          m.transparent = true;
          m.needsUpdate = true;
        }
        m.opacity = THREE.MathUtils.lerp(m.opacity, 0, dt * 2.5);
      });
      groupRef.current.rotation.x = THREE.MathUtils.lerp(groupRef.current.rotation.x, -0.4, dt * 2);
      return;
    }

    if (isPlacing) {
      groupRef.current.position.lerp(VEC_HOLD, dt * 7);
      groupRef.current.scale.lerp(VEC_ONE, dt * 7);

      const targetAimX = placementMode === 'dpad' && ghostNormPos ? ghostNormPos.x : pointerPos.current.x;
      const targetAimY = placementMode === 'dpad' && ghostNormPos ? ghostNormPos.y : pointerPos.current.y;

      const targetRotX = 0.22 + targetAimY * 0.16;
      const targetRotY = -0.45 - targetAimX * 1.4;
      const targetRotZ = 0.08 + targetAimX * 0.35;

      groupRef.current.rotation.x = THREE.MathUtils.lerp(groupRef.current.rotation.x, targetRotX, dt * 8);
      groupRef.current.rotation.y = THREE.MathUtils.lerp(groupRef.current.rotation.y, targetRotY, dt * 8);
      groupRef.current.rotation.z = THREE.MathUtils.lerp(groupRef.current.rotation.z, targetRotZ, dt * 8);
    } else if (isSelected) {
      if (groupRef.current.position.z < 1.75) {
        groupRef.current.position.z = 1.75;
      }

      // Exact camera frustum safe-zone calculation so the book ALWAYS centers & fits above/beside any popup!
      const vw = Math.max(320, state.size.width);
      const vh = Math.max(400, state.size.height);
      const targetZ = 5.0;
      const camDist = 9.0 - targetZ; // 4.0 units from steady inspection camera at z = 9.0
      const fovRad = (45 * Math.PI) / 180;
      const visH = 2 * camDist * Math.tan(fovRad / 2);
      const visW = visH * (vw / vh);

      // Top bar is hidden during spotlight, so topPx is minimal (20px) and book only nudges gently for info tab!
      const topPx = 20;
      let leftPx = 16;
      let rightPx = vw - 16;
      let bottomPx = vh - 86;

      if (isMobile) {
        if (isBookOpen) {
          bottomPx = vh * 0.53;
        } else if (showDetailsSheet) {
          // Gentle shift upward just enough to clear the compact bottom info sheet without flying to top of screen!
          bottomPx = vh * 0.63;
        }
      } else {
        if (isBookOpen) {
          rightPx = Math.max(vw * 0.44, vw - 404);
        } else if (showDetailsSheet) {
          rightPx = Math.max(vw * 0.48, vw - 366);
        }
      }

      leftPx = Math.min(leftPx, rightPx - 120);
      const safeBottomPx = Math.max(topPx + 140, bottomPx);

      const normCenterX = (leftPx + rightPx) / (2 * vw) - 0.5;
      const normCenterY = 0.5 - (topPx + safeBottomPx) / (2 * vh);

      const targetX = normCenterX * visW;
      const targetY = 0.45 + normCenterY * visH;

      const marginFactor = isBookOpen ? 0.90 : 0.82;
      const safeWorldW = ((rightPx - leftPx) / vw) * visW * marginFactor;
      const safeWorldH = ((safeBottomPx - topPx) / vh) * visH * marginFactor;

      const visualBookW = isBookOpen ? depth * 1.94 : depth * 1.08;
      const visualBookH = height * 1.05;

      const targetScale = THREE.MathUtils.clamp(
        Math.min(1.12, safeWorldW / visualBookW, safeWorldH / visualBookH),
        0.38,
        1.12
      );

      SCRATCH_TARGET.set(targetX, targetY, targetZ);
      SCRATCH_SCALE.set(targetScale, targetScale, targetScale);
      groupRef.current.position.lerp(SCRATCH_TARGET, dt * 5.8);
      groupRef.current.scale.lerp(SCRATCH_SCALE, dt * 5.8);

      if (!isDraggingInspect.current) {
        inspectRot.current.x = THREE.MathUtils.lerp(inspectRot.current.x, 0, dt * 7.5);
        inspectRot.current.y = THREE.MathUtils.lerp(inspectRot.current.y, 0, dt * 7.5);
      }

      const baseRotY = isBookOpen
        ? Math.PI
        : isFlipped
        ? Math.PI / 2
        : -Math.PI / 2;
      const baseRotX = isBookOpen ? -0.06 : 0;

      const finalRotX = baseRotX + inspectRot.current.x;
      const finalRotY = baseRotY + inspectRot.current.y;
      const finalRotZ = -inspectRot.current.y * 0.12;

      groupRef.current.rotation.x = THREE.MathUtils.lerp(groupRef.current.rotation.x, finalRotX, dt * 9);
      groupRef.current.rotation.y = THREE.MathUtils.lerp(groupRef.current.rotation.y, finalRotY, dt * 9);
      groupRef.current.rotation.z = THREE.MathUtils.lerp(groupRef.current.rotation.z, finalRotZ, dt * 9);
    } else {
      const maxSafeLift = Math.max(0.03, SHELF_HEIGHT_GAP - SHELF_THICKNESS - height - 0.47);
      const hoverY = isPrimaryElevated
        ? defaultY + Math.min(isBrowseMode ? 0.44 : 0.34, maxSafeLift)
        : isNeighborRipple
        ? defaultY + 0.08
        : defaultY;
      const hoverZ = isPrimaryElevated
        ? (isBrowseMode ? 1.55 : 0.82)
        : isNeighborRipple
        ? 0.22
        : 0;
      const targetRotX = isPrimaryElevated ? 0.11 : isNeighborRipple ? 0.03 : 0;
      const targetRotZ = isPrimaryElevated ? 0 : leanAngleZ;

      const posRef = groupRef.current.position;
      const rotRef = groupRef.current.rotation;
      const sclRef = groupRef.current.scale;
      const isAlreadyRested =
        Math.abs(posRef.x - defaultX) < 0.0004 &&
        Math.abs(posRef.y - hoverY) < 0.0004 &&
        Math.abs(posRef.z - hoverZ) < 0.0004 &&
        Math.abs(rotRef.x - targetRotX) < 0.0004 &&
        Math.abs(rotRef.y) < 0.0004 &&
        Math.abs(rotRef.z - targetRotZ) < 0.0004 &&
        Math.abs(sclRef.x - 1) < 0.0004;

      if (!isAlreadyRested) {
        sclRef.lerp(VEC_ONE, dt * 4.5);
        SCRATCH_TARGET.set(defaultX, hoverY, hoverZ);
        posRef.lerp(SCRATCH_TARGET, dt * 8.5);
        rotRef.x = THREE.MathUtils.lerp(rotRef.x, targetRotX, dt * 7.0);
        rotRef.y = THREE.MathUtils.lerp(rotRef.y, 0, dt * 7.0);
        rotRef.z = THREE.MathUtils.lerp(rotRef.z, targetRotZ, dt * 7.0);
      } else {
        posRef.set(defaultX, hoverY, hoverZ);
        rotRef.set(targetRotX, 0, targetRotZ);
        sclRef.set(1, 1, 1);
      }
    }

    let allOpaqueReady = true;
    for (let i = 0; i < materialBundle.all.length; i++) {
      const m = materialBundle.all[i];
      if (Math.abs(m.opacity - targetOpacity) > 0.002) {
        allOpaqueReady = false;
        m.opacity = THREE.MathUtils.lerp(m.opacity, targetOpacity, dt * 6.5);
        const shouldBeTransparent = m.opacity < 0.995;
        if (m.transparent !== shouldBeTransparent) {
          m.transparent = shouldBeTransparent;
          m.depthWrite = !shouldBeTransparent;
          m.needsUpdate = true;
        }
      } else if (targetOpacity === 1.0 && m.transparent) {
        m.opacity = 1.0;
        m.transparent = false;
        m.depthWrite = true;
        m.needsUpdate = true;
      }
    }

    if (livePosesRef && book.id !== undefined && groupRef.current) {
      let entry = livePosesRef.current.get(book.id);
      if (!entry) {
        entry = { pos: [0, 0, 0], quat: [0, 0, 0, 1], scale: 1 };
        livePosesRef.current.set(book.id, entry);
      }
      entry.pos[0] = groupRef.current.position.x;
      entry.pos[1] = groupRef.current.position.y;
      entry.pos[2] = groupRef.current.position.z;
      entry.quat[0] = groupRef.current.quaternion.x;
      entry.quat[1] = groupRef.current.quaternion.y;
      entry.quat[2] = groupRef.current.quaternion.z;
      entry.quat[3] = groupRef.current.quaternion.w;
      entry.scale = groupRef.current.scale.x;
    }

    if (
      restKey &&
      allOpaqueReady &&
      Math.abs(groupRef.current.position.x - defaultX) < 0.0004 &&
      Math.abs(groupRef.current.position.y - defaultY) < 0.0004 &&
      Math.abs(groupRef.current.position.z) < 0.0004 &&
      Math.abs(groupRef.current.rotation.x) < 0.0004 &&
      Math.abs(groupRef.current.rotation.y) < 0.0004 &&
      Math.abs(groupRef.current.rotation.z - leanAngleZ) < 0.0004 &&
      Math.abs(groupRef.current.scale.x - 1) < 0.0004
    ) {
      settledShelfKeyRef.current = restKey;
    }
  });

  const wingCoverThick = 0.032;
  const openBoardDepth = pDepth + (isHardcover ? 0.045 : 0.01);
  // Shift open-book gutter slightly toward +Z in book-local space so when rotated by R_y(PI), the open spread centers right around local Z=0
  const gutterZ = pDepth * 0.22;

  return (
    <group
      ref={groupRef}
      userData={{ isSelectedBook: isSelected }}
      onPointerOver={(e) => {
        if (isPlacing || isEditingOrAdding || book.id === undefined) return;
        e.stopPropagation();
        onHover(book.id);
      }}
      onPointerOut={() => {
        if (isPlacing || isEditingOrAdding || book.id === undefined) return;
        onUnhover(book.id);
      }}
      onPointerDown={(e) => {
        if (isDeleting || isPlacing || isEditingOrAdding || book.id === undefined) return;
        e.stopPropagation();

        if (isSelected) {
          isDraggingInspect.current = true;
          pointerDownPos.current = { x: e.clientX, y: e.clientY };
          lastDragPos.current = { x: e.clientX, y: e.clientY };
        } else {
          inspectRot.current = { x: 0, y: 0 };
          onSelect(book.id);
        }
      }}
      onPointerMove={(e) => {
        if (isSelected && isDraggingInspect.current) {
          e.stopPropagation();
          const dx = e.clientX - lastDragPos.current.x;
          const dy = e.clientY - lastDragPos.current.y;
          inspectRot.current.y += dx * 0.0075;
          inspectRot.current.x += dy * 0.0075;
          lastDragPos.current = { x: e.clientX, y: e.clientY };
        }
      }}
      onPointerUp={(e) => {
        if (isSelected) {
          e.stopPropagation();
          const moved = Math.hypot(
            e.clientX - pointerDownPos.current.x,
            e.clientY - pointerDownPos.current.y
          );
          isDraggingInspect.current = false;

          // Tap directly on left/right 3D open page to turn pages!
          if (isBookOpen && moved < 6 && onTurnOpenPage && groupRef.current) {
            const localPt = groupRef.current.worldToLocal(e.point.clone());
            // In book-local coordinates (with R_y(PI) facing camera), -X is right side of screen, +X is left side!
            if (localPt.x < -0.12) {
              onTurnOpenPage(1);
            } else if (localPt.x > 0.12) {
              onTurnOpenPage(-1);
            }
          }
        }
      }}
      onPointerCancel={() => {
        isDraggingInspect.current = false;
      }}
    >
      {/* CLOSED PHYSICAL BOOK BODY */}
      <group ref={closedBodyRef}>
        {!isHardcover && paperbackGeom && (
          <mesh
            geometry={paperbackGeom}
            material={paperbackMaterialArray}
            castShadow={shadowsEnabled}
            receiveShadow={shadowsEnabled}
          />
        )}

        {isHardcover && hardcoverDimensions && (
          <group>
            <mesh
              position={[0, 0, hardcoverDimensions.pagesZ]}
              material={[
                materialBundle.endpaperMat,
                materialBundle.endpaperMat,
                materialBundle.topBottomPageMat,
                materialBundle.topBottomPageMat,
                materialBundle.endpaperMat,
                materialBundle.foreEdgePageMat
              ]}
              castShadow={shadowsEnabled}
              receiveShadow={shadowsEnabled}
            >
              <boxGeometry
                args={[
                  hardcoverDimensions.pagesW,
                  hardcoverDimensions.pagesH,
                  hardcoverDimensions.pagesD
                ]}
              />
            </mesh>

            <mesh
              position={[0, hardcoverDimensions.pagesH / 2 + 0.012, hardcoverDimensions.spineCenterZ - 0.022]}
              rotation={[0, 0, Math.PI / 2]}
              material={materialBundle.headbandMat}
            >
              <cylinderGeometry args={[0.015, 0.015, hardcoverDimensions.pagesW, 10]} />
            </mesh>
            <mesh
              position={[0, -hardcoverDimensions.pagesH / 2 - 0.012, hardcoverDimensions.spineCenterZ - 0.022]}
              rotation={[0, 0, Math.PI / 2]}
              material={materialBundle.headbandMat}
            >
              <cylinderGeometry args={[0.015, 0.015, hardcoverDimensions.pagesW, 10]} />
            </mesh>

            <mesh
              position={[
                thickness / 2 - hardcoverDimensions.boardThickness / 2,
                0,
                hardcoverDimensions.boardCenterZ
              ]}
              material={[
                materialBundle.frontMat,
                materialBundle.endpaperMat,
                materialBundle.jacketTrimMat,
                materialBundle.jacketTrimMat,
                materialBundle.jacketTrimMat,
                materialBundle.jacketTrimMat
              ]}
              castShadow={shadowsEnabled}
              receiveShadow={shadowsEnabled}
            >
              <boxGeometry
                args={[
                  hardcoverDimensions.boardThickness,
                  hardcoverDimensions.jacketHeight,
                  hardcoverDimensions.boardDepth
                ]}
              />
            </mesh>

            <mesh
              position={[
                -(thickness / 2) + hardcoverDimensions.boardThickness / 2,
                0,
                hardcoverDimensions.boardCenterZ
              ]}
              material={[
                materialBundle.endpaperMat,
                materialBundle.backCoverMat,
                materialBundle.jacketTrimMat,
                materialBundle.jacketTrimMat,
                materialBundle.jacketTrimMat,
                materialBundle.jacketTrimMat
              ]}
              castShadow={shadowsEnabled}
              receiveShadow={shadowsEnabled}
            >
              <boxGeometry
                args={[
                  hardcoverDimensions.boardThickness,
                  hardcoverDimensions.jacketHeight,
                  hardcoverDimensions.boardDepth
                ]}
              />
            </mesh>

            {hardcoverSpineGeom && (
              <mesh
                position={[0, 0, hardcoverDimensions.spineCenterZ]}
                geometry={hardcoverSpineGeom}
                material={[
                  materialBundle.jacketTrimMat,
                  materialBundle.jacketTrimMat,
                  materialBundle.jacketTrimMat,
                  materialBundle.jacketTrimMat,
                  materialBundle.spineMat,
                  materialBundle.jacketTrimMat
                ]}
                castShadow={shadowsEnabled}
                receiveShadow={shadowsEnabled}
              />
            )}
          </group>
        )}

        {showRibbon && (
          <group position={[0, -pageHeight / 2 + 0.01, isHardcover ? depth / 2 - 0.16 : -depth / 2 + 0.18]}>
            <mesh position={[0, -0.06, 0.05]} rotation={[0.35, 0, 0.08]} material={materialBundle.ribbonMat}>
              <planeGeometry args={[0.048, 0.16]} />
            </mesh>
          </group>
        )}
      </group>

      {/* SEAMLESS ZERO-GAP 3D OPEN BOOK SPREAD (Both wings stem from exact [0, 0, gutterZ] spine line!) */}
      {isSelected && openPageMaterials && openGeoms && (
        <group ref={openSpreadRef} visible={false}>
          {/* Curved Outer Spine Shell cradling the back of the shared binding crease */}
          <mesh
            position={[0, 0, gutterZ + 0.016]}
            rotation={[0, -Math.PI / 2, 0]}
            material={materialBundle.jacketTrimMat}
            castShadow
          >
            <cylinderGeometry
              args={[
                Math.max(0.055, wingPageThick * 1.15),
                Math.max(0.055, wingPageThick * 1.15),
                height,
                16,
                1,
                false,
                0,
                Math.PI
              ]}
            />
          </mesh>

          {/* Silk Bookmark Ribbon tucked directly into the shared central binding crease */}
          <mesh
            position={[0, -0.04, gutterZ - 0.004]}
            rotation={[0, Math.PI, 0.02]}
            material={materialBundle.ribbonMat}
          >
            <planeGeometry args={[0.032, pageHeight + 0.20]} />
          </mesh>

          {/* Animated 3D Flipping Page Sheet pivoting around the exact same (0, 0, gutterZ) line! */}
          <mesh
            ref={flipSheetRef}
            position={[0, 0, gutterZ]}
            geometry={openGeoms.rightPage}
            material={openPageMaterials.flipMat}
            visible={false}
          />

          {/* LEFT WING — Pivots at exact [0, 0, gutterZ] */}
          <group ref={leftWingRef} position={[0, 0, gutterZ]}>
            {/* Seamless Left Reading Page stemming from (0, y, 0) */}
            <mesh
              geometry={openGeoms.leftPage}
              material={openPageMaterials.leftMat}
              receiveShadow
            />

            {/* Tapered Left Page Block flush behind reading page */}
            <mesh
              position={[0.002, 0, 0]}
              geometry={openGeoms.leftBlock}
              material={[
                materialBundle.endpaperMat,
                materialBundle.foreEdgePageMat,
                materialBundle.topBottomPageMat,
                materialBundle.topBottomPageMat,
                materialBundle.endpaperMat,
                materialBundle.foreEdgePageMat
              ]}
              castShadow
              receiveShadow
            />

            {/* Outer Front Cover Board behind page block */}
            <mesh
              position={[wingPageThick + wingCoverThick / 2 - 0.006, 0, -openBoardDepth / 2]}
              material={[
                materialBundle.frontMat,
                materialBundle.endpaperMat,
                materialBundle.jacketTrimMat,
                materialBundle.jacketTrimMat,
                materialBundle.jacketTrimMat,
                materialBundle.jacketTrimMat
              ]}
              castShadow
              receiveShadow
            >
              <boxGeometry args={[wingCoverThick, height, openBoardDepth]} />
            </mesh>
          </group>

          {/* RIGHT WING — Pivots at exact [0, 0, gutterZ] (ZERO gap with left wing!) */}
          <group ref={rightWingRef} position={[0, 0, gutterZ]}>
            {/* Seamless Right Reading Page stemming from (0, y, 0) */}
            <mesh
              geometry={openGeoms.rightPage}
              material={openPageMaterials.rightMat}
              receiveShadow
            />

            {/* Tapered Right Page Block flush behind reading page */}
            <mesh
              position={[-0.002, 0, 0]}
              geometry={openGeoms.rightBlock}
              material={[
                materialBundle.foreEdgePageMat,
                materialBundle.endpaperMat,
                materialBundle.topBottomPageMat,
                materialBundle.topBottomPageMat,
                materialBundle.endpaperMat,
                materialBundle.foreEdgePageMat
              ]}
              castShadow
              receiveShadow
            />

            {/* Outer Back Cover Board behind page block */}
            <mesh
              position={[-(wingPageThick + wingCoverThick / 2 - 0.006), 0, -openBoardDepth / 2]}
              material={[
                materialBundle.endpaperMat,
                materialBundle.backCoverMat,
                materialBundle.jacketTrimMat,
                materialBundle.jacketTrimMat,
                materialBundle.jacketTrimMat,
                materialBundle.jacketTrimMat
              ]}
              castShadow
              receiveShadow
            >
              <boxGeometry args={[wingCoverThick, height, openBoardDepth]} />
            </mesh>
          </group>
        </group>
      )}
    </group>
  );
});
