import type { BuildingModel } from "../model";
import type { Part } from "./geometry";

// IFC's 22-character representation of a 128-bit UUID.
function guid() {
  const digits =
    "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$";
  let n = BigInt("0x" + crypto.randomUUID().replaceAll("-", "")),
    result = "";
  for (let i = 0; i < 22; i++) {
    result = digits[Number(n & 63n)] + result;
    n >>= 6n;
  }
  return "'" + result + "'";
}
function label(value: string) {
  // STEP strings use doubled apostrophes and X2 escapes for UTF-16.
  return (
    "'" +
    value.replaceAll("'", "''").replace(
      /[^ -\[\]-~]+/g,
      (s) =>
        "\\X2\\" +
        s
          .split("")
          .map((c) =>
            c.charCodeAt(0).toString(16).padStart(4, "0").toUpperCase(),
          )
          .join("") +
        "\\X0\\",
    ) +
    "'"
  );
}
const real = (n: number) => (Number.isInteger(n) ? n + "." : String(n));
export function ifc(model: BuildingModel, parts: Part[]) {
  const lines: string[] = [];
  function add(expr: string) {
    const ref = "#" + (lines.length + 1);
    lines.push(ref + "=" + expr + ";");
    return ref;
  }
  function axis(z: number) {
    const pt = add(`IFCCARTESIANPOINT((0.,0.,${real(z)}))`);
    return add(`IFCAXIS2PLACEMENT3D(${pt},$,$)`);
  }
  const origin = axis(0);
  const context = add(
    `IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,0.001,${origin},$)`,
  );
  const length = add("IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)");
  const units = add(`IFCUNITASSIGNMENT((${length}))`);
  const name = label(model.name || "Fraaime");
  const project = add(
    `IFCPROJECT(${guid()},$,${name},$,$,$,$,(${context}),${units})`,
  );
  const placement = add(`IFCLOCALPLACEMENT($,${origin})`);
  const building = add(
    `IFCBUILDING(${guid()},$,${name},$,$,${placement},$,$,.ELEMENT.,$,$,$)`,
  );
  add(`IFCRELAGGREGATES(${guid()},$,$,$,${project},(${building}))`);
  const storeys: string[] = [];
  for (const level of model.levels) {
    const elevation = Math.round(level.elevation * 1000) / 1000;
    const base = add(`IFCLOCALPLACEMENT(${placement},${axis(elevation)})`);
    const storey = add(
      `IFCBUILDINGSTOREY(${guid()},$,${label(level.label)},$,$,${base},$,$,.ELEMENT.,${real(elevation)})`,
    );
    storeys.push(storey);
    const local = add(`IFCLOCALPLACEMENT(${base},${origin})`);
    const elements: string[] = [];
    for (const part of parts.filter((p) => p.levelId === level.id)) {
      const points = part.points.map(
        ([x, y, z]) =>
          "(" +
          [x, y, Math.round((z - elevation) * 1000) / 1000]
            .map(real)
            .join(",") +
          ")",
      );
      const vertices = add(`IFCCARTESIANPOINTLIST3D((${points.join(",")}))`);
      const faces = part.faces.map(
        ([a, b, c]) => `(${a + 1},${b + 1},${c + 1})`,
      );
      const tessellation = add(
        `IFCTRIANGULATEDFACESET(${vertices},$,$,(${faces.join(",")}),$)`,
      );
      const body = add(
        `IFCSHAPEREPRESENTATION(${context},'Body','Tessellation',(${tessellation}))`,
      );
      const shape = add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${body}))`);
      const type =
        part.category === "Wall"
          ? "IFCWALL"
          : part.category === "Floor"
            ? "IFCSLAB"
            : part.category === "Roof"
              ? "IFCROOF"
              : "IFCBUILDINGELEMENTPROXY";
      elements.push(
        add(
          `${type}(${guid()},$,${label(part.name)},$,${label(part.category)},${local},${shape},$,.NOTDEFINED.)`,
        ),
      );
    }
    if (elements.length)
      add(
        `IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid()},$,$,$,(${elements.join(",")}),${storey})`,
      );
  }
  add(`IFCRELAGGREGATES(${guid()},$,$,$,${building},(${storeys.join(",")}))`);
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Fraaime coordination geometry'),'2;1');
FILE_NAME('fraaime.ifc','${new Date().toISOString().slice(0, 19)}',('Fraaime'),('Fraaime'),'Fraaime','Fraaime','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
${lines.join("\n")}
ENDSEC;
END-ISO-10303-21;
`;
}
