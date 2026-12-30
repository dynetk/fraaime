import * as THREE from "three";
import type { BuildingModel } from "../model";
import { drawModel, disposeModel } from "../model-scene";
import { MOCK_ESTIMATE_SETTINGS } from "../estimate-settings";

export type Point = [number, number, number];
// Right-handed Z-up millimetres for CAD, COLLADA and IFC. No camera,
// transform handles, selection highlights or source plan metadata.
export type Part = {
  name: string;
  category: string;
  levelId: string;
  points: Point[];
  faces: Point[];
};

export function exportParts(model: BuildingModel, framing: boolean) {
  const root = new THREE.Group();
  const parts: Part[] = [];
  let triangles = 0;
  try {
    drawModel(root, new Map(), {
      model,
      framing,
      spacing: (model.estimate ?? MOCK_ESTIMATE_SETTINGS).spacingMm,
      roofVisible: true,
      levelId: "",
      selected: null,
    });
    root.updateMatrixWorld(true);
    const v = new THREE.Vector3(),
      matrix = new THREE.Matrix4();
    for (const group of root.children) {
      const { levelId, category } = group.userData;
      if (category === "Opening guide") continue;
      const points: Point[] = [],
        faces: Point[] = [];
      const seen = new Map<string, number>();
      for (const mesh of group.children) {
        if (!(mesh instanceof THREE.Mesh)) continue;
        const geometry = mesh.geometry,
          pos = geometry.getAttribute("position"),
          index = geometry.index;
        const instanced = mesh instanceof THREE.InstancedMesh;
        for (let i = 0; i < (instanced ? mesh.count : 1); i++) {
          if (instanced) {
            mesh.getMatrixAt(i, matrix);
            matrix.premultiply(mesh.matrixWorld);
          } else matrix.copy(mesh.matrixWorld);
          const ids: number[] = [];
          for (let j = 0; j < pos.count; j++) {
            v.fromBufferAttribute(pos, j).applyMatrix4(matrix);
            const pt: Point = [
              Math.round(v.x * 1e6) / 1000,
              Math.round(-v.z * 1e6) / 1000,
              Math.round(v.y * 1e6) / 1000,
            ];
            if (!pt.every(Number.isFinite))
              throw Error(
                "Check the model for invalid coordinates before exporting.",
              );
            const key = pt.join(",");
            let id = seen.get(key);
            if (id === undefined) {
              id = points.push(pt) - 1;
              seen.set(key, id);
            }
            ids.push(id);
          }
          const point = (k: number) => ids[index ? index.getX(k) : k];
          for (let j = 0; j < (index?.count ?? pos.count); j += 3) {
            const a = point(j),
              b = point(j + 1),
              c = point(j + 2);
            if (a === b || b === c || a === c) continue;
            if (++triangles > 500000)
              throw Error(
                "This 3D model is too large for a browser download. Try Building shell or export JSON.",
              );
            // The viewer draws both sides of roof surfaces. CAD readers use
            // winding to choose the outside, so point the top faces upward.
            if (
              category === "Roof" &&
              !(geometry instanceof THREE.ExtrudeGeometry)
            ) {
              const [p, q, r] = [points[a], points[b], points[c]];
              if (
                (q[0] - p[0]) * (r[1] - p[1]) <
                (q[1] - p[1]) * (r[0] - p[0])
              ) {
                faces.push([a, c, b]);
                continue;
              }
            }
            faces.push([a, b, c]);
          }
        }
      }
      if (faces.length)
        parts.push({ name: group.name, levelId, category, points, faces });
    }
    if (!parts.length)
      throw Error("No 3D geometry to export. Add a floor or walls first.");
    return parts;
  } finally {
    disposeModel(root);
  }
}
