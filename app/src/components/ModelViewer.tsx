"use client";
import { useEffect, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import type { BuildingModel } from "@/lib/model";
import { transformElement, levelForAddition } from "@/lib/editing";
import { drawModel, disposeModel } from "@/lib/model-scene";
type Props = {
  trussSelection: "member" | "assembly";
  model: BuildingModel;
  selected: string | null;
  mode: "translate" | "rotate" | "scale";
  levelId: string;
  roofVisible: boolean;
  framing: boolean;
  spacing: number;
  top: boolean;
  onSelect: (id: string | null) => void;
  onChange: (m: BuildingModel) => void;
  onError: (s: string) => void;
  onAdd: (kind: string, x: number, z: number) => void;
  onEditMember: (wallId: string, index: number) => void;
};
export default function ModelViewer(props: Props) {
  const host = useRef<HTMLDivElement>(null),
    latest = useRef(props);
  latest.current = props;
  const api = useRef<{
    draw: () => void;
    select: () => void;
    view: () => void;
  } | null>(null);
  useEffect(() => {
    const el = host.current!;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true });
    } catch {
      latest.current.onError(
        "3D rendering is unavailable in this browser. Try a browser with WebGL enabled.",
      );
      return;
    }
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#ededed");
    const camera = new THREE.PerspectiveCamera(40, 1, 0.05, 2000);
    camera.position.set(25, 24, 30);
    const orbit = new OrbitControls(camera, renderer.domElement);
    orbit.enableDamping = true;
    orbit.maxPolarAngle = Math.PI / 2.02;
    scene.add(new THREE.HemisphereLight(0xffffff, 0x79787d, 2.5));
    const sun = new THREE.DirectionalLight(0xffffff, 3);
    sun.position.set(-20, 40, 15);
    scene.add(sun);
    const grid = new THREE.GridHelper(120, 120, 0xacacac, 0xc8c8c8);
    grid.position.y = -0.2;
    scene.add(grid);
    const root = new THREE.Group();
    scene.add(root);
    const objects = new Map<string, THREE.Group>();
    const transform = new TransformControls(camera, renderer.domElement);
    transform.setSize(0.9);
    scene.add(transform.getHelper());
    let initial: { pos: THREE.Vector3; angle: number } | null = null,
      dragged = false;
    const select = () => {
      transform.detach();
      const p = latest.current,
        g = objects.get(p.selected || "");
      if (g) {
        transform.attach(g);
        transform.setMode(p.mode);
        transform.setSpace(p.mode === "scale" ? "local" : "world");
        transform.showX = p.mode !== "rotate";
        transform.showY =
          p.mode === "rotate" ||
          p.mode === "scale" ||
          p.model.components.some((c) => c.id === p.selected) ||
          p.model.openings.some((o) => o.id === p.selected) ||
          p.model.levels.some((l) => l.id === p.selected) ||
          !!g.userData.truss;
        transform.showZ = p.mode !== "rotate";
        if (g.userData.truss && p.mode === "scale") {
          transform.showY = false;
          if (g.userData.trussMember) transform.showZ = false;
        }
      }
    };
    transform.addEventListener("dragging-changed", (e) => {
      orbit.enabled = !e.value;
      dragged = !!e.value;
    });
    transform.addEventListener("mouseDown", () => {
      const g = transform.object;
      if (g) initial = { pos: g.position.clone(), angle: g.rotation.y };
    });
    transform.addEventListener("mouseUp", () => {
      const g = transform.object,
        p = latest.current;
      if (g && initial && p.selected) {
        const m = transformElement(p.model, p.selected, {
          dx: (g.position.x - initial.pos.x) * 1000,
          dz: (g.position.z - initial.pos.z) * 1000,
          dy: (g.position.y - initial.pos.y) * 1000,
          rotation: -(g.rotation.y - initial.angle),
          sx: Math.max(0.01, g.scale.x),
          sy: Math.max(0.01, g.scale.y),
          sz: Math.max(0.01, g.scale.z),
        });
        initial = null;
        p.onChange(m);
      }
    });
    const clear = () => {
      transform.detach();
      disposeModel(root);
      objects.clear();
    };
    const draw = () => {
      clear();
      drawModel(root, objects, { ...latest.current, openingGuides: true });
      select();
    };
    const view = () => {
      const b = new THREE.Box3().setFromObject(root),
        center = b.isEmpty()
          ? new THREE.Vector3(5, 0, 5)
          : b.getCenter(new THREE.Vector3()),
        size = b.isEmpty()
          ? 18
          : Math.max(12, b.getSize(new THREE.Vector3()).length());
      orbit.target.copy(center);
      if (latest.current.top)
        camera.position.set(center.x, center.y + size * 1.35, center.z + 0.01);
      else
        camera.position
          .copy(center)
          .add(new THREE.Vector3(size * 0.85, size * 0.75, size * 0.95));
      camera.updateProjectionMatrix();
      orbit.update();
    };
    const ray = new THREE.Raycaster(),
      pointer = new THREE.Vector2();
    const point = (e: { clientX: number; clientY: number }) => {
      const b = el.getBoundingClientRect();
      pointer.set(
        ((e.clientX - b.left) / b.width) * 2 - 1,
        (-(e.clientY - b.top) / b.height) * 2 + 1,
      );
      ray.setFromCamera(pointer, camera);
    };
    let down = { x: 0, y: 0 };
    const onDown = (e: PointerEvent) => {
      down = { x: e.clientX, y: e.clientY };
    };
    const onUp = (e: PointerEvent) => {
      if (
        dragged ||
        transform.axis ||
        Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5
      )
        return;
      point(e);
      const hit = ray.intersectObject(root, true)[0];
      if (hit?.instanceId !== undefined && hit.object.userData.trussMemberIds) {
        const key =
          latest.current.trussSelection === "assembly"
            ? "trussIds"
            : "trussMemberIds";
        latest.current.onSelect(hit.object.userData[key][hit.instanceId]);
        return;
      }
      if (hit?.instanceId !== undefined && hit.object.userData.memberIndices) {
        const wallId = hit.object.parent?.userData.elementId;
        if (wallId) {
          latest.current.onEditMember(
            wallId,
            hit.object.userData.memberIndices[hit.instanceId],
          );
          return;
        }
      }
      let obj: THREE.Object3D | null = hit?.object ?? null;
      while (obj && !obj.userData.elementId) obj = obj.parent;
      latest.current.onSelect(obj?.userData.elementId ?? null);
    };
    const onDrag = (e: DragEvent) => {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    };
    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      const kind = e.dataTransfer?.getData("application/fraaime-component");
      if (!kind) return;
      point(e);
      const p = latest.current,
        l = levelForAddition(p.model, p.levelId, kind);
      if (!l && kind !== "floor") {
        p.onError("Add a floor before adding components.");
        return;
      }
      const pos = new THREE.Vector3();
      if (
        !ray.ray.intersectPlane(
          new THREE.Plane(
            new THREE.Vector3(0, 1, 0),
            -((l?.elevation ?? 0) + (kind === "truss" ? (l?.height ?? 0) : 0)) /
              1000,
          ),
          pos,
        )
      )
        return;
      p.onAdd(kind, pos.x * 1000, pos.z * 1000);
    };
    renderer.domElement.addEventListener("pointerdown", onDown);
    renderer.domElement.addEventListener("pointerup", onUp);
    el.addEventListener("dragover", onDrag);
    el.addEventListener("drop", onDrop);
    const resize = new ResizeObserver(() => {
      const { width, height } = el.getBoundingClientRect();
      renderer.setSize(width, height);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    });
    resize.observe(el);
    const safeDraw = () => {
      try {
        draw();
      } catch (error) {
        latest.current.onError(
          error instanceof Error
            ? error.message
            : "Unable to show framing for this geometry.",
        );
      }
    };
    safeDraw();
    view();
    api.current = { draw: safeDraw, select, view };
    renderer.setAnimationLoop(() => {
      orbit.update();
      renderer.render(scene, camera);
    });
    return () => {
      api.current = null;
      resize.disconnect();
      renderer.setAnimationLoop(null);
      el.removeEventListener("dragover", onDrag);
      el.removeEventListener("drop", onDrop);
      renderer.domElement.removeEventListener("pointerdown", onDown);
      renderer.domElement.removeEventListener("pointerup", onUp);
      clear();
      transform.dispose();
      orbit.dispose();
      renderer.dispose();
      el.replaceChildren();
    };
  }, []);
  useEffect(() => {
    api.current?.draw();
  }, [
    props.model,
    props.selected,
    props.levelId,
    props.roofVisible,
    props.framing,
    props.spacing,
  ]);
  useEffect(() => {
    api.current?.select();
  }, [props.mode]);
  useEffect(() => {
    api.current?.view();
  }, [props.top, props.model.name]);
  return (
    <div
      className="canvas"
      ref={host}
      aria-label="Editable 3D building model"
    />
  );
}
