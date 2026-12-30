import * as THREE from "three";
import { BuildingModel, wallPieces, length } from "./model";
import { concreteSlabLevels, isSlabFraming } from "./concrete-slab";
import {
  isUpperFloor,
  manualTruss,
  roofAssemblyDepth,
  surfaceTrusses,
} from "./preview-trusses";
import {
  roofFeatureItems,
  chimneyOutline,
  parapetOutlines,
} from "./roof-features";
import { roofOpenings } from "./roof-openings";
import { MEMBER_FACE } from "./framing-constants";
import { modelWallFraming, polygonFraming, roofHeight } from "./framing";
import {
  modelTrusses,
  zoneOutline,
  withoutTrussCoverage,
  TRUSS_DEPTH,
  TRUSS_WIDTH,
} from "./trusses";

export function disposeModel(root: THREE.Group) {
  root.traverse((o) => {
    if (o instanceof THREE.Mesh || o instanceof THREE.Line) {
      if (o instanceof THREE.InstancedMesh) o.dispose();
      o.geometry.dispose();
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      mats.forEach((m) => m.dispose());
    }
  });
  root.clear();
}

// Shared geometry for the interactive viewer and full-building downloads.
// Model dimensions are millimetres. Scene coordinates are metres, Y up.
export function drawModel(
  root: THREE.Group,
  objects: Map<string, THREE.Group>,
  p: {
    model: BuildingModel;
    selected: string | null;
    framing: boolean;
    spacing: number;
    levelId: string;
    roofVisible: boolean;
    openingGuides?: boolean;
  },
) {
  const m = p.model;
  const material = (color: string) =>
    new THREE.MeshStandardMaterial({ color, roughness: 0.75 });
  const steel = (color: string) =>
    new THREE.MeshStandardMaterial({
      color,
      metalness: 0.55,
      roughness: 0.36,
    });
  // One instanced draw call per assembly/material keeps full buildings interactive.
  const members = (
    g: THREE.Group,
    matrices: THREE.Matrix4[],
    color: string,
    memberIndices?: number[],
  ) => {
    if (!matrices.length) return;
    const mesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      steel(color),
      matrices.length,
    );
    matrices.forEach((matrix, i) => mesh.setMatrixAt(i, matrix));
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    if (memberIndices) mesh.userData.memberIndices = memberIndices;
    g.add(mesh);
  };
  const memberLines = (
    g: THREE.Group,
    lines: { start: number[]; end: number[]; plumbEnds?: boolean }[],
    color: string,
    trussWidth?: number,
  ) => {
    // Vertical webs use the preceding chord's plane.
    let side = new THREE.Vector3(0, 0, 1);
    const matrices = lines.flatMap(({ start, end, plumbEnds }) => {
      const a = new THREE.Vector3(
        ...(start as [number, number, number]),
      ).multiplyScalar(0.001);
      const b = new THREE.Vector3(
        ...(end as [number, number, number]),
      ).multiplyScalar(0.001);
      const direction = b.clone().sub(a),
        distance = direction.length();
      if (distance < 0.001) return [];
      direction.normalize();
      if (Math.hypot(direction.x, direction.z) > 1e-6)
        side = new THREE.Vector3(-direction.z, 0, direction.x).normalize();
      // A pitched chord needs a vertical end face against the opening.
      // A pure rotation would project its lower or upper edge past the cut.
      const up = plumbEnds
        ? new THREE.Vector3(0, 1, 0)
        : new THREE.Vector3().crossVectors(side, direction).normalize();
      return [
        new THREE.Matrix4()
          .makeBasis(direction, up, side)
          .scale(
            new THREE.Vector3(
              distance,
              trussWidth ? MEMBER_FACE / 1000 : 0.15,
              (trussWidth ?? 38) / 1000,
            ),
          )
          .setPosition(a.add(b).multiplyScalar(0.5)),
      ];
    });
    members(g, matrices, color);
  };
  const box = (
    g: THREE.Group,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    color: string,
  ) => {
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(
        Math.max(w, 0.001),
        Math.max(h, 0.001),
        Math.max(d, 0.001),
      ),
      material(color),
    );
    mesh.position.set(x, y, z);
    g.add(mesh);
    return mesh;
  };
  const group = (
    id: string,
    levelId: string,
    category: string,
    label: string,
  ) => {
    const g = new THREE.Group();
    g.userData.elementId = id;
    g.userData.levelId = levelId;
    g.userData.category = category;
    g.name = label || category;
    root.add(g);
    objects.set(id, g);
    return g;
  };
  const slabLevels = concreteSlabLevels(m);
  const trussData = p.framing ? modelTrusses(m) : null;
  const panelFrames = p.framing ? modelWallFraming(m, p.spacing) : null;
  const drawSurface = (
    g: THREE.Group,
    surface: BuildingModel["levels"][number] | BuildingModel["roofs"][number],
  ) => {
    const local = (v: number[]) => [
      v[0] - g.position.x * 1000,
      v[1] - g.position.y * 1000,
      v[2] - g.position.z * 1000,
    ];
    memberLines(
      g,
      surfaceTrusses(m, surface, p.spacing).map((line) => ({
        plumbEnds: line.role === "bottom chord" || line.role === "top chord",
        start: local(line.start),
        end: local(line.end),
      })),
      p.selected === surface.id ? "#fff895" : "#544f4c",
      TRUSS_WIDTH,
    );
  };
  const visible = (id: string) => !p.levelId || p.levelId === id;
  for (const l of m.levels) {
    if (!visible(l.id) || l.outline.length < 3) continue;
    const g = group(
        l.id,
        l.id,
        p.framing && !slabLevels.has(l.id) ? "Floor framing" : "Floor",
        l.label,
      ),
      cx = l.outline.reduce((s, v) => s + v[0], 0) / l.outline.length,
      cz = l.outline.reduce((s, v) => s + v[1], 0) / l.outline.length;
    g.position.set(cx / 1000, l.elevation / 1000, cz / 1000);
    // Keep the selectable solid floor and its voids in place of steel.
    if (p.framing && !slabLevels.has(l.id)) {
      if (isUpperFloor(m, l)) {
        drawSurface(g, l);
        continue;
      }
      memberLines(
        g,
        withoutTrussCoverage(
          m,
          polygonFraming(l.outline, l.voids, p.spacing).map((line) => ({
            start: [line.start[0], l.elevation, line.start[1]],
            end: [line.end[0], l.elevation, line.end[1]],
          })),
        ).map((line) => ({
          start: [line.start[0] - cx, -75, line.start[2] - cz],
          end: [line.end[0] - cx, -75, line.end[2] - cz],
        })),
        p.selected === l.id ? "#fff895" : "#acacac",
      );
      continue;
    }
    const shape = new THREE.Shape(
      l.outline.map(
        (v) => new THREE.Vector2((v[0] - cx) / 1000, -(v[1] - cz) / 1000),
      ),
    );
    for (const hole of l.voids)
      shape.holes.push(
        new THREE.Path(
          hole.map(
            (v) => new THREE.Vector2((v[0] - cx) / 1000, -(v[1] - cz) / 1000),
          ),
        ),
      );
    const geometry = new THREE.ExtrudeGeometry(shape, {
      depth: 0.15,
      bevelEnabled: false,
    });
    geometry.rotateX(-Math.PI / 2);
    geometry.translate(0, -0.15, 0);
    g.add(new THREE.Mesh(geometry, material("#c8c8c8")));
  }
  for (const w of m.walls) {
    if (!visible(w.levelId)) continue;
    const l = m.levels.find((l) => l.id === w.levelId);
    if (!l) continue;
    const g = group(
        w.id,
        w.levelId,
        p.framing ? "Wall framing" : "Wall",
        w.label,
      ),
      len = length(w) / 1000;
    g.position.set(
      (w.start[0] + w.end[0]) / 2000,
      l.elevation / 1000,
      (w.start[1] + w.end[1]) / 2000,
    );
    g.rotation.y = -Math.atan2(w.end[1] - w.start[1], w.end[0] - w.start[0]);
    if (p.framing) {
      if (m.framingAssemblies?.some((a) => a.wallId === w.id)) continue;
      const pieces = panelFrames?.get(w.id) ?? [];
      for (const kind of ["stud", "track", "header", "brace"] as const) {
        members(
          g,
          pieces
            .filter((v) => v.kind === kind)
            .map((v) =>
              new THREE.Matrix4().compose(
                new THREE.Vector3(
                  v.x / 1000 - len / 2,
                  v.y / 1000,
                  (v.depthOffset ?? 0) / 1000,
                ),
                new THREE.Quaternion().setFromAxisAngle(
                  new THREE.Vector3(0, 0, 1),
                  v.pitch ?? 0,
                ),
                new THREE.Vector3(
                  v.width / 1000,
                  v.height / 1000,
                  (v.depth ?? w.thickness) / 1000,
                ),
              ),
            ),
          p.selected === w.id
            ? "#fff895"
            : kind === "header"
              ? "#4b412b"
              : kind === "brace"
                ? "#827129"
                : kind === "track"
                  ? "#544f4c"
                  : "#acacac",
          pieces.flatMap((v, index) => (v.kind === kind ? [index] : [])),
        );
      }
      continue;
    }
    for (const piece of wallPieces(w, m.openings)) {
      const ta = "topA" in piece ? (piece.topA as number) : piece.top;
      const tb = "topB" in piece ? (piece.topB as number) : piece.top;
      const shape = new THREE.Shape([
        new THREE.Vector2(piece.a / 1000 - len / 2, piece.bottom / 1000),
        new THREE.Vector2(piece.b / 1000 - len / 2, piece.bottom / 1000),
        new THREE.Vector2(piece.b / 1000 - len / 2, tb / 1000),
        new THREE.Vector2(piece.a / 1000 - len / 2, ta / 1000),
      ]);
      const geo = new THREE.ExtrudeGeometry(shape, {
        depth: w.thickness / 1000,
        bevelEnabled: false,
      });
      geo.translate(0, 0, -w.thickness / 2000);
      g.add(
        new THREE.Mesh(
          geo,
          material(p.selected === w.id ? "#fff895" : "#ededed"),
        ),
      );
    }
  }
  for (const o of m.openings) {
    const w = m.walls.find((w) => w.id === o.wallId),
      l = m.levels.find((l) => l.id === w?.levelId);
    if (!w || !l || !visible(l.id)) continue;
    const g = group(o.id, l.id, p.framing ? "Opening guide" : o.kind, o.label),
      a = Math.atan2(w.end[1] - w.start[1], w.end[0] - w.start[0]),
      t = o.offset + o.width / 2;
    g.position.set(
      (w.start[0] + Math.cos(a) * t) / 1000,
      (l.elevation + o.sill + o.height / 2) / 1000,
      (w.start[1] + Math.sin(a) * t) / 1000,
    );
    g.rotation.y = -a;
    if (p.framing) {
      // Thin selectable opening outline; the aperture remains empty.
      const width = o.width / 1000,
        height = o.height / 1000;
      const color = p.selected === o.id ? "#fff895" : "#4b412b";
      for (const x of [-width / 2, width / 2])
        box(g, x, 0, 0, 0.012, height, 0.018, color);
      for (const y of [-height / 2, height / 2])
        box(g, 0, y, 0, width, 0.012, 0.018, color);
      continue;
    }
    box(
      g,
      0,
      0,
      0,
      o.width / 1000,
      o.height / 1000,
      0.045,
      p.selected === o.id
        ? "#fff895"
        : o.kind === "window"
          ? "#c8c8c8"
          : "#544f4c",
    );
  }
  for (const c of m.components) {
    const custom = m.framingAssemblies?.some((a) =>
      a.componentIds.includes(c.id),
    );
    if (custom ? !p.framing : isSlabFraming(c, slabLevels)) continue;
    const l = m.levels.find((l) => l.id === c.levelId);
    if (!l || !visible(l.id)) continue;
    const g = group(c.id, c.levelId, c.kind, c.label);
    g.position.set(
      c.center[0] / 1000,
      (l.elevation + c.elevation + c.height / 2) / 1000,
      c.center[1] / 1000,
    );
    g.rotation.y = (-c.rotation * Math.PI) / 180;
    if (c.kind === "truss") {
      memberLines(
        g,
        manualTruss(c),
        p.selected === c.id ? "#fff895" : "#544f4c",
        c.depth,
      );
      continue;
    }
    g.rotation.z = ((c.pitch ?? 0) * Math.PI) / 180;
    box(
      g,
      0,
      0,
      0,
      c.length / 1000,
      c.height / 1000,
      c.depth / 1000,
      p.selected === c.id
        ? "#fff895"
        : c.kind === "header"
          ? "#4b412b"
          : c.kind === "track"
            ? "#544f4c"
            : "#acacac",
    );
  }
  if (p.framing && trussData)
    for (const z of m.trussZones ?? []) {
      if (!visible(z.levelId)) continue;
      const elev = m.levels.find((l) => l.id === z.levelId)?.elevation ?? 0;
      const all = trussData.members.filter((v) => v.zoneId === z.id);
      const isMember = all.some((v) => v.id === p.selected),
        isTruss = all.some((v) => v.trussId === p.selected);
      const selected = all.filter((v) =>
        isMember
          ? v.id === p.selected
          : isTruss
            ? v.trussId === p.selected
            : false,
      );
      const rest = all.filter((v) => !selected.includes(v));
      const drawMembers = (
        id: string,
        list: typeof all,
        highlight: boolean,
      ) => {
        const g = group(id, z.levelId, "Room trusses", z.label);
        g.userData.truss = true;
        const points = list.flatMap((v) => [v.start, v.end]);
        const cx = points.length
          ? (Math.min(...points.map((v) => v[0])) +
              Math.max(...points.map((v) => v[0]))) /
            2
          : z.center[0];
        const cy = points.length
          ? (Math.min(...points.map((v) => v[1])) +
              Math.max(...points.map((v) => v[1]))) /
            2
          : z.ceilingHeight;
        const cz = points.length
          ? (Math.min(...points.map((v) => v[2])) +
              Math.max(...points.map((v) => v[2]))) /
            2
          : z.center[1];
        g.position.set(cx / 1000, (elev + cy) / 1000, cz / 1000);
        if (list.length === 1 && id === list[0].id) {
          const v = list[0],
            d = new THREE.Vector3(...v.end).sub(new THREE.Vector3(...v.start));
          g.userData.trussMember = true;
          g.rotation.set(
            0,
            -Math.atan2(d.z, d.x),
            Math.atan2(d.y, Math.hypot(d.x, d.z)),
            "YXZ",
          );
          box(
            g,
            0,
            0,
            0,
            d.length() / 1000,
            0.038,
            TRUSS_WIDTH / 1000,
            highlight ? "#fff895" : "#544f4c",
          );
          return;
        }
        g.rotation.y = (-z.rotation * Math.PI) / 180;
        const inv = new THREE.Quaternion().setFromAxisAngle(
          new THREE.Vector3(0, 1, 0),
          (z.rotation * Math.PI) / 180,
        );
        const matrices = list.map((v) => {
          const a = new THREE.Vector3(...v.start)
            .sub(new THREE.Vector3(cx, cy, cz))
            .applyQuaternion(inv)
            .multiplyScalar(0.001);
          const b = new THREE.Vector3(...v.end)
            .sub(new THREE.Vector3(cx, cy, cz))
            .applyQuaternion(inv)
            .multiplyScalar(0.001);
          const dir = b.clone().sub(a),
            len = dir.length();
          dir.normalize();
          const chord = all.find(
            (m) =>
              m.trussId === v.trussId &&
              (m.role === "bottom chord" || m.role === "top chord"),
          );
          const axis = chord
            ? new THREE.Vector3(
                chord.end[0] - chord.start[0],
                0,
                chord.end[2] - chord.start[2],
              )
                .applyQuaternion(inv)
                .normalize()
            : new THREE.Vector3(
                z.width <= z.depth ? 1 : 0,
                0,
                z.width <= z.depth ? 0 : 1,
              );
          const side = new THREE.Vector3()
            .crossVectors(axis, new THREE.Vector3(0, 1, 0))
            .normalize();
          const up = new THREE.Vector3().crossVectors(side, dir).normalize();
          return new THREE.Matrix4().compose(
            a.add(b).multiplyScalar(0.5),
            new THREE.Quaternion().setFromRotationMatrix(
              new THREE.Matrix4().makeBasis(dir, up, side),
            ),
            new THREE.Vector3(len, 0.038, TRUSS_WIDTH / 1000),
          );
        });
        members(g, matrices, highlight ? "#fff895" : "#544f4c");
        const mesh = g.children[0];
        if (mesh) {
          mesh.userData.trussMemberIds = list.map((v) => v.id);
          mesh.userData.trussIds = list.map((v) => v.trussId);
        }
        if (!list.length) {
          const ring = zoneOutline(z);
          for (let i = 0; i < 4; i++) {
            const a = ring[i],
              b = ring[(i + 1) % 4];
            // Unconfirmed zone outlines remain selectable without implying generated trusses.
            const line = new THREE.Line(
              new THREE.BufferGeometry().setFromPoints([
                new THREE.Vector3(
                  (a[0] - cx) / 1000,
                  0,
                  (a[1] - cz) / 1000,
                ).applyQuaternion(inv),
                new THREE.Vector3(
                  (b[0] - cx) / 1000,
                  0,
                  (b[1] - cz) / 1000,
                ).applyQuaternion(inv),
              ]),
              new THREE.LineBasicMaterial({ color: 0x827129 }),
            );
            g.add(line);
          }
        }
      };
      drawMembers(z.id, rest, p.selected === z.id);
      if (selected.length) drawMembers(p.selected!, selected, true);
    }
  const annotations = roofFeatureItems(m);
  if (p.roofVisible)
    for (const r of m.roofs) {
      if (!visible(r.levelId)) continue;
      const g = group(
          r.id,
          r.levelId,
          p.framing && r.surface !== "roof-deck" ? "Roof framing" : "Roof",
          r.label,
        ),
        cx = r.vertices.reduce((s, v) => s + v[0], 0) / r.vertices.length,
        cz = r.vertices.reduce((s, v) => s + v[2], 0) / r.vertices.length;
      g.position.set(cx / 1000, 0, cz / 1000);
      const depth = roofAssemblyDepth(m, r);
      const base = p.framing ? -depth : 0;
      const height = depth || TRUSS_DEPTH;
      const local = ([x, z]: number[]) =>
        new THREE.Vector2((x - cx) / 1000, (cz - z) / 1000);
      // Shear vertically so the shell, guide and perimeter all follow the same slope.
      const onPlane = (geo: THREE.BufferGeometry, offset: number) => {
        geo.rotateX(-Math.PI / 2);
        const pos = geo.getAttribute("position");
        for (let i = 0; i < pos.count; i++) {
          const top = roofHeight(
            r.vertices,
            cx + pos.getX(i) * 1000,
            cz + pos.getZ(i) * 1000,
          );
          pos.setY(i, pos.getY(i) + (top + offset) / 1000);
        }
        geo.computeVertexNormals();
        return geo;
      };
      const extrude = (shape: THREE.Shape, thickness: number, offset: number) =>
        onPlane(
          new THREE.ExtrudeGeometry(shape, {
            depth: thickness / 1000,
            bevelEnabled: false,
          }),
          offset,
        );
      const openings = roofOpenings(m, r);
      const exclusions = openings
        .filter((o) => !o.overVoid)
        .map((o) => o.frame ?? o.ring);
      for (const { id, label, location, solid, hidden } of annotations) {
        if (!location || location.roofId !== r.id || !solid || hidden) continue;
        const chimney = solid.type === "chimney";
        const outlines = chimney
          ? [chimneyOutline(location.center, solid)]
          : parapetOutlines(r, solid, annotations, exclusions);
        const top = chimney ? solid.rise + solid.referenceOffset : solid.height;
        const bottom = chimney
          ? (m.levels.find((l) => l.id === r.levelId)?.elevation ??
              r.vertices[0][1]) -
            roofHeight(r.vertices, location.center[0], location.center[1])
          : 0;
        if (top <= bottom) continue;
        // The parent carries the edit handles. Export solids as separate named parts.
        const parent = p.openingGuides ? g : new THREE.Group();
        if (parent !== g) {
          parent.position.copy(g.position);
          parent.name = label + " (review)";
          parent.userData = {
            levelId: r.levelId,
            category: chimney ? "Chimney" : "Parapet",
          };
          root.add(parent);
        }
        for (const outline of outlines) {
          const color =
            p.selected === id ? "#ffbc17" : chimney ? "#b9653c" : "#477c79";
          const mesh = new THREE.Mesh(
            extrude(new THREE.Shape(outline.map(local)), top - bottom, bottom),
            material(color),
          );
          // A traced wall may already reach the coping. Prefer the review
          // material on shared faces without shifting exported coordinates.
          if (!chimney) {
            mesh.material.polygonOffset = true;
            mesh.material.polygonOffsetFactor = -1;
            mesh.material.polygonOffsetUnits = -2;
          }
          mesh.userData.elementId = id;
          parent.add(mesh);
        }
      }
      // Flat review targets only. Their screen symbol is not a cutout or a
      // modeled diameter. Keep them out of geometry exports and walkthroughs.
      for (const { id, location, kind, solid } of annotations) {
        if (!p.openingGuides || solid) continue;
        if (!location || location.roofId !== r.id) continue;
        const selected = p.selected === id;
        const [x, z] = location.center;
        const radius = selected ? 0.44 : 0.28;
        const marker = new THREE.Mesh(
          new THREE.CircleGeometry(radius, kind === "drain" ? 24 : 4),
          new THREE.MeshBasicMaterial({
            color: selected
              ? "#ffbc17"
              : kind === "drain"
                ? "#2856cf"
                : "#b63075",
            side: THREE.DoubleSide,
          }),
        );
        marker.rotation.x = -Math.PI / 2;
        marker.position.set(
          (x - cx) / 1000,
          (roofHeight(r.vertices, x, z) +
            (p.framing ? base + height : 0) +
            65) /
            1000,
          (z - cz) / 1000,
        );
        marker.userData.elementId = id;
        g.add(marker);
      }
      for (const opening of openings) {
        if (!opening.skylight) continue;
        const selected = p.selected === opening.id;
        const inner = opening.ring.map(local);
        if (p.framing && opening.frame) {
          const shape = new THREE.Shape(opening.frame.map(local));
          shape.holes.push(new THREE.Path(inner));
          const perimeter = new THREE.Mesh(
            extrude(shape, height, base),
            steel(selected ? "#fff895" : "#207a78"),
          );
          perimeter.userData.elementId = opening.id;
          g.add(perimeter);
        }
        // Select through the clear opening without exporting a cap or adding
        // an independently movable object to the transform controls.
        if (p.openingGuides) {
          const guide = new THREE.Mesh(
            onPlane(
              new THREE.ShapeGeometry(new THREE.Shape(inner)),
              p.framing ? base + height : 0,
            ),
            new THREE.MeshBasicMaterial({
              color: selected ? "#ffbc17" : "#24a7b2",
              side: THREE.DoubleSide,
              transparent: true,
              opacity: selected ? 0.85 : 0.32,
              depthWrite: false,
            }),
          );
          guide.userData.elementId = opening.id;
          g.add(guide);
        }
      }
      if (p.framing && r.surface !== "roof-deck") {
        drawSurface(g, r);
        continue;
      }
      const mat = material("#79787d");
      if (depth) {
        const project = ([x, , z]: number[]) => local([x, z]);
        const shape = new THREE.Shape(r.vertices.map(project));
        for (const hole of r.voids ?? [])
          shape.holes.push(new THREE.Path(hole.map(project)));
        g.add(new THREE.Mesh(extrude(shape, depth, -depth), mat));
        continue;
      }
      const allRoofPoints = [...r.vertices, ...(r.voids ?? []).flat()];
      const triangles = THREE.ShapeUtils.triangulateShape(
          r.vertices.map((v) => new THREE.Vector2(v[0], v[2])),
          (r.voids ?? []).map((h) =>
            h.map((v) => new THREE.Vector2(v[0], v[2])),
          ),
        ),
        vertices = triangles.flatMap((t) =>
          t.flatMap((i) => [
            (allRoofPoints[i][0] - cx) / 1000,
            allRoofPoints[i][1] / 1000,
            (allRoofPoints[i][2] - cz) / 1000,
          ]),
        );
      const geo = new THREE.BufferGeometry();
      geo.setAttribute(
        "position",
        new THREE.Float32BufferAttribute(vertices, 3),
      );
      geo.computeVertexNormals();
      mat.side = THREE.DoubleSide;
      g.add(new THREE.Mesh(geo, mat));
    }
}
