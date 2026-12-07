import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Pause, Play, RotateCcw } from 'lucide-react';
import { CLOUDS, CLOUD_LIST, RELATION_META, RISK_META, TYPE_META, portDisplayName } from '../constants';
import { cloudTypeIconUrl } from './ui';
import type { Asset, CloudProvider, Relation } from '../types';

interface DataCenterSceneProps {
  assets: Asset[];
  relations: Relation[];
  matched: Set<string> | null;
  onPick: (id: string) => void;
}

interface MaterialRecord {
  material: THREE.Material;
  opacity: number;
  transparent: boolean;
}

interface NodeRecord {
  group: THREE.Group;
  anchorY: number;
  labelEl: HTMLDivElement;
  materials: MaterialRecord[];
  float: { baseY: number; amp: number; phase: number } | null;
}

interface LabelRecord {
  el: HTMLDivElement;
  obj?: THREE.Object3D;
  pos?: THREE.Vector3;
  offset: number;
}

export function DataCenterScene({ assets, relations, matched, onPick }: DataCenterSceneProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const labelsRef = useRef<HTMLDivElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const resetRef = useRef<() => void>(() => undefined);
  const highlightRef = useRef<(set: Set<string> | null) => void>(() => undefined);
  const onPickRef = useRef(onPick);
  const [autoRotate, setAutoRotate] = useState(true);
  const autoRotateRef = useRef(autoRotate);

  onPickRef.current = onPick;
  autoRotateRef.current = autoRotate;

  useEffect(() => {
    const host = hostRef.current;
    const labelsHost = labelsRef.current;
    const tooltip = tooltipRef.current;
    if (!host || !labelsHost || !tooltip) return;

    labelsHost.innerHTML = '';
    const assetMap = new Map(assets.map((asset) => [asset.id, asset]));
    const nodeMap = new Map<string, NodeRecord>();
    const nodeGroups: THREE.Group[] = [];
    const labels: LabelRecord[] = [];
    const packets: { curve: THREE.QuadraticBezierCurve3; mesh: THREE.Mesh; offset: number }[] = [];

    // ── 渲染器 / 场景 / 相机 ──────────────────────────────────
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    host.prepend(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#070a11');
    scene.fog = new THREE.Fog('#070a11', 46, 110);

    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 220);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.minDistance = 6;
    controls.maxDistance = 78;
    controls.maxPolarAngle = Math.PI / 2 - 0.04;
    controls.autoRotate = autoRotateRef.current;
    controls.autoRotateSpeed = 0.4;
    controlsRef.current = controls;

    const presentClouds = CLOUD_LIST.filter((cloud) => assets.some((asset) => asset.cloud === cloud));
    const singleZone = presentClouds.length <= 1;
    const defaultPos = singleZone ? new THREE.Vector3(12, 11, 16) : new THREE.Vector3(25, 21, 30);
    const defaultTarget = new THREE.Vector3(0, singleZone ? 2.6 : 1.8, 0);
    camera.position.copy(defaultPos);
    controls.target.copy(defaultTarget);
    controls.update();
    resetRef.current = () => {
      camera.position.copy(defaultPos);
      controls.target.copy(defaultTarget);
      controls.update();
    };

    // ── 光照 ─────────────────────────────────────────────────
    scene.add(new THREE.HemisphereLight('#8fb6ff', '#05070c', 0.6));
    scene.add(new THREE.AmbientLight('#ffffff', 0.35));
    const sun = new THREE.DirectionalLight('#ffffff', 1.5);
    sun.position.set(16, 26, 12);
    scene.add(sun);

    // ── 地面与网格 ───────────────────────────────────────────
    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(52, 72),
      new THREE.MeshStandardMaterial({ color: '#0a0f18', roughness: 0.95, metalness: 0.15 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.16;
    scene.add(floor);

    const grid = new THREE.GridHelper(104, 104, '#1e2b42', '#121a28');
    grid.position.y = -0.1;
    (grid.material as THREE.Material).transparent = true;
    (grid.material as THREE.Material).opacity = 0.45;
    scene.add(grid);

    // ── 标签 ─────────────────────────────────────────────────
    const makeIcon = (asset: Asset) => {
      const url = cloudTypeIconUrl(asset.type, asset.cloud);
      if (url) {
        const img = document.createElement('img');
        img.src = url;
        img.alt = '';
        return img;
      }
      const dot = document.createElement('i');
      dot.style.background = TYPE_META[asset.type].color;
      return dot;
    };

    const makeLabel = (asset: Asset) => {
      const el = document.createElement('div');
      el.className = 'dc-label';
      el.appendChild(makeIcon(asset));
      const text = document.createElement('span');
      text.textContent = portDisplayName(asset, assets, relations);
      el.appendChild(text);
      labelsHost.appendChild(el);
      return el;
    };

    const makeZoneLabel = (cloud: CloudProvider, count: number) => {
      const el = document.createElement('div');
      el.className = 'dc-zone-label';
      const dot = document.createElement('i');
      dot.style.background = CLOUDS[cloud].color;
      el.appendChild(dot);
      const text = document.createElement('span');
      text.textContent = `${CLOUDS[cloud].name} · ${count}`;
      el.appendChild(text);
      labelsHost.appendChild(el);
      return el;
    };

    // ── 节点构建 ─────────────────────────────────────────────
    const tmpColor = new THREE.Color();

    const addEdges = (group: THREE.Group, geometry: THREE.BufferGeometry, color: string, opacity = 0.8) => {
      const edges = new THREE.LineSegments(
        new THREE.EdgesGeometry(geometry),
        new THREE.LineBasicMaterial({ color, transparent: true, opacity }),
      );
      group.add(edges);
      return edges;
    };

    const registerNode = (
      asset: Asset,
      group: THREE.Group,
      anchorY: number,
      labelOffset: number,
      float?: { amp: number; phase: number },
    ) => {
      group.userData.assetId = asset.id;
      scene.add(group);
      const labelEl = makeLabel(asset);
      const materials: MaterialRecord[] = [];
      group.traverse((obj) => {
        const mesh = obj as THREE.Mesh & { isLineSegments?: boolean };
        if (!mesh.isMesh && !mesh.isLineSegments) return;
        const material = (mesh as THREE.Mesh).material as THREE.Material | THREE.Material[];
        (Array.isArray(material) ? material : [material]).forEach((item) => {
          materials.push({ material: item, opacity: item.opacity, transparent: item.transparent });
        });
      });
      nodeMap.set(asset.id, {
        group,
        anchorY,
        labelEl,
        materials,
        float: float ? { baseY: group.position.y, amp: float.amp, phase: float.phase } : null,
      });
      nodeGroups.push(group);
      labels.push({ el: labelEl, obj: group, offset: labelOffset });
    };

    const addRack = (asset: Asset, x: number, z: number) => {
      const group = new THREE.Group();
      group.position.set(x, 0, z);
      const color = TYPE_META.host.color;
      const bodyGeo = new THREE.BoxGeometry(1.25, 2.1, 1.05);
      const body = new THREE.Mesh(
        bodyGeo,
        new THREE.MeshStandardMaterial({
          color: '#141c2b',
          metalness: 0.5,
          roughness: 0.5,
          emissive: tmpColor.set(color).clone().multiplyScalar(0.12),
        }),
      );
      body.position.y = 1.05;
      group.add(body);
      addEdges(group, bodyGeo, color, 0.5).position.y = 1.05;

      for (let i = 0; i < 3; i += 1) {
        const led = new THREE.Mesh(
          new THREE.BoxGeometry(0.58, 0.045, 0.02),
          new THREE.MeshBasicMaterial({
            color: i === 2 ? RISK_META[asset.risk].color : color,
            transparent: true,
            opacity: 0.85,
          }),
        );
        led.position.set(0, 0.42 + i * 0.3, 0.53);
        group.add(led);
      }

      const beacon = new THREE.Mesh(
        new THREE.SphereGeometry(0.085, 10, 10),
        new THREE.MeshBasicMaterial({ color: RISK_META[asset.risk].color }),
      );
      beacon.position.y = 2.28;
      group.add(beacon);

      registerNode(asset, group, 1.15, 2.75);
    };

    const addFloating = (asset: Asset, position: THREE.Vector3) => {
      const group = new THREE.Group();
      group.position.copy(position);
      const color = TYPE_META[asset.type].color;

      const isDomain = asset.type === 'root-domain' || asset.type === 'sub-domain';

      let geometry: THREE.BufferGeometry;
      if (asset.type === 'web') geometry = new THREE.BoxGeometry(0.8, 0.8, 0.8);
      else if (isDomain) geometry = new THREE.OctahedronGeometry(0.55);
      else if (asset.type === 'ip') geometry = new THREE.SphereGeometry(0.42, 20, 16);
      else geometry = new THREE.TorusGeometry(0.32, 0.075, 12, 28);

      const mesh = new THREE.Mesh(
        geometry,
        new THREE.MeshStandardMaterial({
          color: tmpColor.set(color).clone().multiplyScalar(0.4),
          emissive: color,
          emissiveIntensity: 0.55,
          metalness: 0.4,
          roughness: 0.35,
        }),
      );
      group.add(mesh);
      addEdges(group, geometry, color, 0.9);

      const halo = new THREE.Mesh(
        new THREE.SphereGeometry(0.07, 10, 10),
        new THREE.MeshBasicMaterial({ color: RISK_META[asset.risk].color }),
      );
      halo.position.y = isDomain ? 0.78 : 0.62;
      group.add(halo);

      registerNode(asset, group, 0, 1.0, {
        amp: asset.type === 'port' ? 0.06 : 0.16,
        phase: group.position.x * 1.7 + group.position.z,
      });
    };

    const addWall = (asset: Asset, x: number, z: number, width: number) => {
      const group = new THREE.Group();
      group.position.set(x, 0, z);
      const color = TYPE_META[asset.type].color;
      const geometry = new THREE.BoxGeometry(width, 1.7, 0.16);
      const mesh = new THREE.Mesh(
        geometry,
        new THREE.MeshStandardMaterial({
          color: '#2a1119',
          emissive: color,
          emissiveIntensity: 0.4,
          transparent: true,
          opacity: 0.5,
          metalness: 0.3,
          roughness: 0.4,
        }),
      );
      mesh.position.y = 1.0;
      group.add(mesh);
      addEdges(group, geometry, color, 0.95).position.y = 1.0;

      const beacon = new THREE.Mesh(
        new THREE.SphereGeometry(0.1, 10, 10),
        new THREE.MeshBasicMaterial({ color: RISK_META[asset.risk].color }),
      );
      beacon.position.y = 2.0;
      group.add(beacon);

      registerNode(asset, group, 1.0, 1.9);
    };

    const addBastion = (asset: Asset, x: number, z: number) => {
      const group = new THREE.Group();
      group.position.set(x, 0, z);
      const color = TYPE_META.bastion.color;
      const geometry = new THREE.CylinderGeometry(0.55, 0.72, 2.4, 8);
      const mesh = new THREE.Mesh(
        geometry,
        new THREE.MeshStandardMaterial({
          color: '#221a0c',
          emissive: color,
          emissiveIntensity: 0.35,
          metalness: 0.45,
          roughness: 0.45,
        }),
      );
      mesh.position.y = 1.2;
      group.add(mesh);
      addEdges(group, geometry, color, 0.9).position.y = 1.2;

      const beacon = new THREE.Mesh(
        new THREE.SphereGeometry(0.1, 10, 10),
        new THREE.MeshBasicMaterial({ color: RISK_META[asset.risk].color }),
      );
      beacon.position.y = 2.62;
      group.add(beacon);

      registerNode(asset, group, 1.25, 3.0);
    };

    // ── 部署各云厂商分区 ─────────────────────────────────────
    const multiOffsets = [
      { x: -11.5, z: -9 },
      { x: 11.5, z: -9 },
      { x: -11.5, z: 9 },
      { x: 11.5, z: 9 },
    ];

    presentClouds.forEach((cloud, zoneIndex) => {
      const zoneAssets = assets.filter((asset) => asset.cloud === cloud);
      const center = singleZone ? { x: 0, z: 0 } : multiOffsets[zoneIndex] ?? { x: 0, z: 0 };
      const color = CLOUDS[cloud].color;

      const hosts = zoneAssets.filter((asset) => asset.type === 'host');
      const ports = zoneAssets.filter((asset) => asset.type === 'port');
      const webs = zoneAssets.filter((asset) => asset.type === 'web');
      const domains = zoneAssets.filter(
        (asset) => asset.type === 'root-domain' || asset.type === 'sub-domain',
      );
      const ips = zoneAssets.filter((asset) => asset.type === 'ip');
      const firewalls = zoneAssets.filter((asset) => asset.type === 'firewall' || asset.type === 'waf');
      const bastions = zoneAssets.filter((asset) => asset.type === 'bastion');

      const cols = Math.max(1, Math.min(4, Math.ceil(Math.sqrt(hosts.length))));
      const rows = Math.max(1, Math.ceil(hosts.length / cols));
      const zoneW = Math.max(11, cols * 2.1 + 3.5);
      const zoneD = Math.max(9.5, rows * 2.1 + 5.5);

      const platform = new THREE.Mesh(
        new THREE.BoxGeometry(zoneW, 0.26, zoneD),
        new THREE.MeshStandardMaterial({
          color: '#0d1421',
          metalness: 0.35,
          roughness: 0.8,
          emissive: tmpColor.set(color).clone().multiplyScalar(0.1),
        }),
      );
      platform.position.set(center.x, -0.13, center.z);
      scene.add(platform);

      const platformEdges = new THREE.LineSegments(
        new THREE.EdgesGeometry(platform.geometry),
        new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.4 }),
      );
      platformEdges.position.copy(platform.position);
      scene.add(platformEdges);

      const light = new THREE.PointLight(color, 10, 22);
      light.position.set(center.x, 6.5, center.z);
      scene.add(light);

      const zoneLabel = makeZoneLabel(cloud, zoneAssets.length);
      labels.push({ el: zoneLabel, pos: new THREE.Vector3(center.x, 9.6, center.z), offset: 0 });

      const spacing = 2.1;
      const startX = center.x - ((cols - 1) * spacing) / 2;
      const startZ = center.z - 1.0 - ((rows - 1) * spacing) / 2;
      hosts.forEach((asset, index) => {
        addRack(asset, startX + (index % cols) * spacing, startZ + Math.floor(index / cols) * spacing);
      });

      const portZ = center.z + zoneD / 2 - 1.15;
      const portSpacing = Math.min(1.5, (zoneW - 3) / Math.max(ports.length, 1));
      ports.forEach((asset, index) => {
        addFloating(
          asset,
          new THREE.Vector3(center.x + (index - (ports.length - 1) / 2) * portSpacing, 1.25, portZ),
        );
      });

      const wallWidth = Math.min(zoneW * 0.82, 9);
      firewalls.forEach((asset, index) => {
        addWall(
          asset,
          center.x + (index - (firewalls.length - 1) / 2) * (wallWidth + 1.4),
          center.z + zoneD / 2 + 0.6,
          wallWidth,
        );
      });

      bastions.forEach((asset, index) => {
        addBastion(asset, center.x - zoneW / 2 + 1.5 + index * 1.9, center.z - zoneD / 2 + 1.5);
      });

      const layers = [
        { list: webs, y: 7.0, radius: Math.min(zoneW / 2 - 1.0, 4.4) },
        { list: domains, y: 5.7, radius: Math.min(zoneW / 2 - 1.4, 3.4) },
        { list: ips, y: 4.4, radius: Math.min(zoneW / 2 - 1.9, 2.6) },
      ];
      layers.forEach(({ list, y, radius }) => {
        list.forEach((asset, index) => {
          const angle = -Math.PI / 2 + (index - (list.length - 1) / 2) * 0.55;
          addFloating(
            asset,
            new THREE.Vector3(
              center.x + Math.cos(angle) * radius,
              y,
              center.z + Math.sin(angle) * radius * 0.72,
            ),
          );
        });
      });
    });

    // ── 关系曲线与数据流 ─────────────────────────────────────
    const packetGeo = new THREE.SphereGeometry(0.065, 8, 8);
    relations.forEach((relation) => {
      const source = nodeMap.get(relation.sourceId);
      const target = nodeMap.get(relation.targetId);
      if (!source || !target) return;
      const start = source.group.position.clone().add(new THREE.Vector3(0, source.anchorY, 0));
      const end = target.group.position.clone().add(new THREE.Vector3(0, target.anchorY, 0));
      const mid = start.clone().add(end).multiplyScalar(0.5);
      mid.y += Math.max(0.7, start.distanceTo(end) * 0.12);
      const curve = new THREE.QuadraticBezierCurve3(start, mid, end);
      const color = RELATION_META[relation.type].color;
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(curve.getPoints(30)),
        new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.32, depthWrite: false }),
      );
      scene.add(line);
      const mesh = new THREE.Mesh(
        packetGeo,
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.95 }),
      );
      scene.add(mesh);
      packets.push({ curve, mesh, offset: Math.random() });
    });

    // ── 高亮联动 ─────────────────────────────────────────────
    const applyHighlight = (set: Set<string> | null) => {
      nodeMap.forEach((record, id) => {
        const dim = set !== null && !set.has(id);
        record.materials.forEach(({ material, opacity, transparent }) => {
          if (dim) {
            material.transparent = true;
            material.opacity = opacity * 0.12;
          } else {
            material.transparent = transparent;
            material.opacity = opacity;
          }
        });
        record.labelEl.classList.toggle('dimmed', dim);
      });
    };
    highlightRef.current = applyHighlight;
    applyHighlight(matched);

    // ── 交互：悬浮 / 点击 ────────────────────────────────────
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let pointerInside = false;
    let hoveredId: string | null = null;
    let downX = 0;
    let downY = 0;

    const findAssetId = (object: THREE.Object3D): string | null => {
      let node: THREE.Object3D | null = object;
      while (node) {
        if (node.userData.assetId) return node.userData.assetId as string;
        node = node.parent;
      }
      return null;
    };

    const setHovered = (id: string | null) => {
      if (id === hoveredId) return;
      if (hoveredId) nodeMap.get(hoveredId)?.group.scale.setScalar(1);
      hoveredId = id;
      if (!id) {
        tooltip.style.display = 'none';
        renderer.domElement.style.cursor = 'grab';
        return;
      }
      const record = nodeMap.get(id);
      const asset = assetMap.get(id);
      if (!record || !asset) return;
      record.group.scale.setScalar(1.12);
      renderer.domElement.style.cursor = 'pointer';

      tooltip.innerHTML = '';
      const head = document.createElement('div');
      head.className = 'dc-tooltip-head';
      head.appendChild(makeIcon(asset));
      const name = document.createElement('strong');
      name.textContent = portDisplayName(asset, assets, relations);
      head.appendChild(name);
      tooltip.appendChild(head);
      const meta = document.createElement('div');
      meta.className = 'dc-tooltip-meta';
      meta.textContent = `${TYPE_META[asset.type].label} · ${CLOUDS[asset.cloud].name}`;
      tooltip.appendChild(meta);
      const risk = document.createElement('div');
      risk.className = 'dc-tooltip-risk';
      const dot = document.createElement('i');
      dot.style.background = RISK_META[asset.risk].color;
      risk.appendChild(dot);
      risk.appendChild(document.createTextNode(`${RISK_META[asset.risk].label}风险`));
      tooltip.appendChild(risk);
      tooltip.style.display = 'block';
    };

    const updatePointer = (event: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
      tooltip.style.left = `${event.clientX - rect.left + 16}px`;
      tooltip.style.top = `${event.clientY - rect.top + 16}px`;
    };

    const onPointerMove = (event: PointerEvent) => {
      pointerInside = true;
      updatePointer(event);
    };
    const onPointerLeave = () => {
      pointerInside = false;
      setHovered(null);
    };
    const onPointerDown = (event: PointerEvent) => {
      downX = event.clientX;
      downY = event.clientY;
    };
    const onPointerUp = (event: PointerEvent) => {
      if (Math.hypot(event.clientX - downX, event.clientY - downY) > 5) return;
      updatePointer(event);
      raycaster.setFromCamera(pointer, camera);
      const hit = raycaster.intersectObjects(nodeGroups, true)[0];
      const id = hit ? findAssetId(hit.object) : null;
      if (id) onPickRef.current(id);
    };

    const canvas = renderer.domElement;
    canvas.style.cursor = 'grab';
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerleave', onPointerLeave);
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointerup', onPointerUp);

    // ── 尺寸与动画 ───────────────────────────────────────────
    const resize = () => {
      const width = host.clientWidth;
      const height = host.clientHeight;
      if (!width || !height) return;
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();

    const startTime = performance.now();
    const projected = new THREE.Vector3();
    let frame = 0;

    const tick = () => {
      frame = requestAnimationFrame(tick);
      const time = (performance.now() - startTime) / 1000;

      nodeMap.forEach((record) => {
        if (!record.float) return;
        record.group.position.y =
          record.float.baseY + Math.sin(time * 1.3 + record.float.phase) * record.float.amp;
      });

      packets.forEach(({ curve, mesh, offset }) => {
        const t = (time * 0.16 + offset) % 1;
        curve.getPoint(t, projected);
        mesh.position.copy(projected);
      });

      if (pointerInside) {
        raycaster.setFromCamera(pointer, camera);
        const hit = raycaster.intersectObjects(nodeGroups, true)[0];
        setHovered(hit ? findAssetId(hit.object) : null);
      }

      controls.update();
      renderer.render(scene, camera);

      const width = host.clientWidth;
      const height = host.clientHeight;
      labels.forEach((item) => {
        const base = item.obj ? item.obj.position : item.pos;
        if (!base) return;
        projected.copy(base);
        projected.y += item.offset;
        projected.project(camera);
        if (projected.z > 1 || projected.z < -1) {
          item.el.style.opacity = '0';
          return;
        }
        const x = (projected.x * 0.5 + 0.5) * width;
        const y = (-projected.y * 0.5 + 0.5) * height;
        item.el.style.transform = `translate(-50%, -100%) translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
        item.el.style.opacity = '1';
      });
    };
    tick();

    // ── 清理 ─────────────────────────────────────────────────
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointerup', onPointerUp);
      controls.dispose();
      controlsRef.current = null;
      resetRef.current = () => undefined;
      highlightRef.current = () => undefined;
      scene.traverse((object) => {
        const mesh = object as THREE.Mesh & { isLineSegments?: boolean };
        if (mesh.isMesh || mesh.isLineSegments) {
          mesh.geometry?.dispose();
          const material = mesh.material as THREE.Material | THREE.Material[];
          (Array.isArray(material) ? material : [material]).forEach((item) => item.dispose());
        }
      });
      renderer.dispose();
      canvas.remove();
      labelsHost.innerHTML = '';
    };
    // matched 通过 highlightRef 单独联动，避免重建场景
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assets, relations]);

  useEffect(() => {
    if (controlsRef.current) controlsRef.current.autoRotate = autoRotate;
  }, [autoRotate]);

  useEffect(() => {
    highlightRef.current(matched);
  }, [matched]);

  return (
    <div className="dc-stage" ref={hostRef}>
      <div className="dc-labels" ref={labelsRef} />
      <div className="dc-tooltip" ref={tooltipRef} />
      <div className="dc-actions">
        <button className="btn btn-sm" onClick={() => resetRef.current()} title="重置视角">
          <RotateCcw size={12} /> 重置视角
        </button>
        <button className="btn btn-sm" onClick={() => setAutoRotate((prev) => !prev)} title="自动旋转">
          {autoRotate ? <Pause size={12} /> : <Play size={12} />}
          {autoRotate ? '暂停旋转' : '自动旋转'}
        </button>
      </div>
      <div className="dc-hint">拖拽旋转 · 滚轮缩放 · 点击资产查看详情</div>
    </div>
  );
}
