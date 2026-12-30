import type { Part } from "./geometry";

// AutoCAD 2000 ASCII DXF. A 3DFACE triangle repeats its final corner.
export function dxf(parts: Part[]) {
  const layer = (p: Part) =>
    "FRAAIME_" + p.category.toUpperCase().replace(/ /g, "_");
  const layers = ["0", ...new Set(parts.map(layer))];
  let handle = 16;
  const id = () => (handle++).toString(16).toUpperCase();
  const rows = [
    "0",
    "SECTION",
    "2",
    "HEADER",
    "9",
    "$ACADVER",
    "1",
    "AC1015",
    "9",
    "$INSUNITS",
    "70",
    "4",
    "9",
    "$MEASUREMENT",
    "70",
    "1",
    "0",
    "ENDSEC",
    "0",
    "SECTION",
    "2",
    "TABLES",
    "0",
    "TABLE",
    "2",
    "LAYER",
    "5",
    id(),
    "100",
    "AcDbSymbolTable",
    "70",
    String(layers.length),
  ];
  for (const name of layers)
    rows.push(
      "0",
      "LAYER",
      "5",
      id(),
      "100",
      "AcDbSymbolTableRecord",
      "100",
      "AcDbLayerTableRecord",
      "2",
      name,
      "70",
      "0",
      "62",
      "7",
      "6",
      "CONTINUOUS",
    );
  rows.push("0", "ENDTAB", "0", "ENDSEC", "0", "SECTION", "2", "ENTITIES");
  // Join in batches to bound temporary arrays for dense truss models.
  const chunks: string[] = [];
  const flush = () => {
    chunks.push(rows.join("\r\n") + "\r\n");
    rows.length = 0;
  };
  for (const part of parts) {
    const prefix = [
      "100",
      "AcDbEntity",
      "8",
      layer(part),
      "100",
      "AcDbFace",
    ].join("\r\n");
    for (const [a, b, c] of part.faces) {
      const coords = [a, b, c, c].map((k, i) => {
        const [x, y, z] = part.points[k];
        return [10 + i, x, 20 + i, y, 30 + i, z].join("\r\n");
      });
      rows.push("0", "3DFACE", "5", id(), prefix, ...coords);
      if (rows.length >= 32000) flush();
    }
  }
  rows.push("0", "ENDSEC", "0", "EOF");
  flush();
  return chunks.join("");
}

function xml(s: string) {
  return s
    .replace(/[^\u0020-\ud7ff\ue000-\ufffd]/g, " ")
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}
export function collada(parts: Part[]) {
  const date = new Date().toISOString();
  const geometries = parts.map(
    ({ points, faces }, i) => `<geometry id="g${i}"><mesh>
 <source id="p${i}"><float_array id="v${i}" count="${points.length * 3}">${points.map((p) => p.join(" ")).join(" ")}</float_array>
 <technique_common><accessor source="#v${i}" count="${points.length}" stride="3"><param name="X" type="float"/><param name="Y" type="float"/><param name="Z" type="float"/></accessor></technique_common></source>
 <vertices id="verts${i}"><input semantic="POSITION" source="#p${i}"/></vertices>
 <triangles count="${faces.length}"><input semantic="VERTEX" source="#verts${i}" offset="0"/><p>${faces.map((f) => f.join(" ")).join(" ")}</p></triangles>
 </mesh></geometry>`,
  );
  const nodes = parts.map(
    (part, i) =>
      `<node id="part${i}" name="${xml(part.category + " - " + part.name)}"><instance_geometry url="#g${i}"/></node>`,
  );
  return `<?xml version="1.0" encoding="utf-8"?>
<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1">
 <asset><created>${date}</created><modified>${date}</modified><unit name="millimeter" meter="0.001"/><up_axis>Z_UP</up_axis></asset>
 <library_geometries>${geometries.join("\n")}</library_geometries>
 <library_visual_scenes><visual_scene id="Building">${nodes.join("\n")}</visual_scene></library_visual_scenes>
 <scene><instance_visual_scene url="#Building"/></scene>
</COLLADA>`;
}

export async function glb(parts: Part[]) {
  const [THREE, { GLTFExporter }] = await Promise.all([
    import("three"),
    import("three/addons/exporters/GLTFExporter.js"),
  ]);
  const group = new THREE.Group();
  const material = new THREE.MeshStandardMaterial({
    color: 0xaca8a2,
    side: THREE.DoubleSide,
    flatShading: true,
  });
  const chimney = material.clone();
  chimney.color.setHex(0xb9653c);
  const parapet = material.clone();
  parapet.color.setHex(0x477c79);
  for (const part of parts) {
    const g = new THREE.BufferGeometry();
    const positions = new Float32Array(part.faces.length * 9);
    let offset = 0;
    for (const face of part.faces)
      for (const id of face) {
        const [x, y, z] = part.points[id];
        positions[offset++] = x / 1000;
        positions[offset++] = z / 1000;
        positions[offset++] = -y / 1000;
      }
    g.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    g.computeVertexNormals();
    const mesh = new THREE.Mesh(
      g,
      part.category === "Chimney"
        ? chimney
        : part.category === "Parapet"
          ? parapet
          : material,
    );
    mesh.name = part.category + " - " + part.name;
    group.add(mesh);
  }
  const data = await new GLTFExporter().parseAsync(group, { binary: true });
  if (!(data instanceof ArrayBuffer))
    throw Error("Could not create a binary 3D model.");
  return data;
}
