import { PDFDocument, StandardFonts, degrees, rgb } from "pdf-lib";
import { length, type BuildingModel } from "../model";
import { concreteSlabLevels } from "../concrete-slab";

const ink = rgb(0.12, 0.13, 0.14),
  grey = rgb(0.33, 0.31, 0.3),
  light = rgb(0.81, 0.81, 0.8);
const door = rgb(0.72, 0.34, 0.12),
  windowColor = rgb(0.06, 0.43, 0.53);
function dimension(mm: number) {
  const eighths = Math.round((Math.abs(mm) / 25.4) * 8);
  return (
    (mm < 0 ? "-" : "") +
    Math.floor(eighths / 96) +
    "' " +
    (eighths % 96) / 8 +
    '"'
  );
}

// Tabloid landscape. Coordinates in the model plane increase down the page.
export async function planPDF(model: BuildingModel) {
  if (!model.levels.length)
    throw Error("Add a floor before downloading floor plans.");
  const doc = await PDFDocument.create();
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const printable = new Set(regular.getCharacterSet());
  const clean = (s: string) =>
    Array.from(s, (c) => (printable.has(c.codePointAt(0)!) ? c : " "))
      .join("")
      .trim();
  doc.setTitle(model.name + " - Floor plans");
  doc.setCreator("Fraaime");
  const slabs = concreteSlabLevels(model);
  const levels = [...model.levels].sort((a, b) => a.elevation - b.elevation);
  for (const [i, l] of levels.entries()) {
    const page = doc.addPage([1224, 792]);
    function text(
      value: string,
      x: number,
      y: number,
      size: number,
      strong = false,
      color = ink,
      max = 1000,
    ) {
      const font = strong ? bold : regular;
      let s = clean(value);
      while (s.length && font.widthOfTextAtSize(s, size) > max)
        s = s.slice(0, -1);
      if (s) page.drawText(s, { x, y, size, font, color });
    }
    // Preserve project and level names outside the PDF standard font's
    // character set using the browser's local fonts for that label alone.
    async function title(
      value: string,
      x: number,
      y: number,
      size: number,
      max: number,
    ) {
      const name = value.replace(/\s+/g, " ").trim();
      if (clean(name) === name || typeof document === "undefined") {
        text(name, x, y, size, true, ink, max);
        return;
      }
      const canvas = document.createElement("canvas");
      canvas.width = max * 3;
      canvas.height = size * 5;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw Error("Unable to render the project title.");
      ctx.font = "bold " + size * 3 + "px sans-serif";
      ctx.fillStyle = "#1f2124";
      let display = name;
      while (
        ctx.measureText(display).width > canvas.width &&
        display.length > 1
      ) {
        display = Array.from(display).slice(0, -2).join("") + "…";
      }
      ctx.fillText(display, 0, size * 3.6);
      const image = await doc.embedPng(canvas.toDataURL());
      page.drawImage(image, {
        x,
        y: y - (size * 1.4) / 3,
        width: max,
        height: canvas.height / 3,
      });
    }
    function line(
      x: number,
      y: number,
      u: number,
      v: number,
      thickness = 1,
      color = light,
    ) {
      page.drawLine({ start: { x, y }, end: { x: u, y: v }, thickness, color });
    }
    const walls = model.walls.filter((w) => w.levelId === l.id);
    const wallIds = new Set(walls.map((w) => w.id));
    const openings = model.openings.filter(
      (o) => o.wallId && wallIds.has(o.wallId),
    );
    const doors = openings.filter((o) => o.kind === "door").length;
    const pts = [
      ...l.outline,
      ...l.voids.flat(),
      ...walls.flatMap((w) => [w.start, w.end]),
    ];
    const x = pts.map((p) => p[0]),
      z = pts.map((p) => p[1]);
    const minX = Math.min(...x),
      minZ = Math.min(...z);
    const width = Math.max(...x) - minX,
      depth = Math.max(...z) - minZ;
    const margin = Math.max(0, ...walls.map((w) => w.thickness));
    const fit = Math.min(738 / (width + margin), 490 / (depth + margin));
    const ratio = [12, 16, 24, 32, 48, 64, 96, 128, 192, 256, 384, 512].find(
      (n) => 72 / 25.4 / n <= fit,
    );
    const scale = ratio ? 72 / 25.4 / ratio : fit;
    const left = 462 - (width * scale) / 2,
      top = 399 + (depth * scale) / 2;
    const X = (n: number) => left + (n - minX) * scale;
    const Y = (n: number) => top - (n - minZ) * scale;
    page.drawRectangle({
      x: 36,
      y: 709,
      width: 104,
      height: 44,
      color: rgb(1, 0.97, 0.58),
    });
    text("Fraaime", 48, 725, 20, true);
    text("FLOOR PLAN    /    MODEL REVIEW", 162, 741, 10, true, grey);
    await title(model.name || "Untitled model", 161, 711, 24, 720);
    text("SHEET", 935, 741, 10, true, grey);
    text("A-" + String(i + 1).padStart(2, "0"), 934, 711, 25, true);
    text(i + 1 + " of " + levels.length, 1134, 714, 12);
    line(36, 690, 1188, 690, 1.5, ink);
    line(909, 690, 909, 83);
    text("LEVEL", 935, 650, 10, true, grey);
    await title(l.label || "Level " + (i + 1), 934, 619, 21, 254);
    const items = [
      ["Elevation", dimension(l.elevation)],
      ["Story height", dimension(l.height)],
      ["Floor", slabs.has(l.id) ? "Concrete slab" : "Framed"],
      ["Walls", String(walls.length)],
      ["Doors", String(doors)],
      ["Windows", String(openings.length - doors)],
      ["Scale on 17 x 11 in", ratio ? "1 : " + ratio : "Fit to page"],
    ];
    for (const [k, [key, value]] of items.entries()) {
      const y = 570 - k * 38;
      line(935, y + 23, 1188, y + 23);
      text(key, 935, y, 12, false, grey);
      text(value, 1068, y, 12, true);
    }
    text("PLAN KEY", 935, 281, 10, true, grey);
    for (const [k, [name, color]] of (
      [
        ["Wall", ink],
        ["Door opening", door],
        ["Window opening", windowColor],
      ] as const
    ).entries()) {
      const y = 247 - k * 28;
      line(935, y + 4, 960, y + 4, 5, color);
      text(name, 974, y, 12);
    }
    text("Dimensions show overall plan extents.", 935, 135, 11, false, grey);
    text("Only wall-linked openings are shown.", 935, 117, 11, false, grey);
    if (pts.length >= 2 && (width > 0 || depth > 0)) {
      const ring = (points: number[][]) =>
        points
          .map(([x, z], k) => (k ? "L" : "M") + X(x) + " " + (792 - Y(z)))
          .join(" ") + " Z";
      if (l.outline.length >= 3)
        page.drawSvgPath(ring(l.outline), {
          x: 0,
          y: 792,
          color: rgb(0.96, 0.96, 0.95),
          borderColor: grey,
          borderWidth: 1,
        });
      for (const hole of l.voids)
        if (hole.length >= 3)
          page.drawSvgPath(ring(hole), {
            x: 0,
            y: 792,
            color: rgb(1, 1, 1),
            borderColor: grey,
            borderWidth: 1,
          });
      for (const w of walls) {
        const [a, b] = w.start,
          [c, d] = w.end;
        const thickness = Math.max(1.2, w.thickness * scale);
        const span = length(w);
        if (span < 0.001) continue;
        line(X(a), Y(b), X(c), Y(d), thickness, ink);
        for (const o of openings) {
          if (o.wallId !== w.id || o.offset >= span) continue;
          const at = (t: number) => [
            X(a + ((c - a) * t) / span),
            Y(b + ((d - b) * t) / span),
          ];
          const [sx, sy] = at(o.offset),
            [ex, ey] = at(Math.min(span, o.offset + o.width));
          line(sx, sy, ex, ey, thickness + 0.4, rgb(1, 1, 1));
          line(
            sx,
            sy,
            ex,
            ey,
            Math.max(1.5, thickness * 0.55),
            o.kind === "door" ? door : windowColor,
          );
        }
      }
      if (width > 0) {
        const bottom = top - depth * scale - 24;
        line(left, bottom, left + width * scale, bottom, 0.7, grey);
        for (const xx of [left, left + width * scale])
          line(xx, bottom - 5, xx, bottom + 5, 0.7, grey);
        const label = dimension(width);
        text(
          label,
          462 - regular.widthOfTextAtSize(label, 11) / 2,
          bottom - 17,
          11,
        );
      }
      if (depth > 0) {
        line(left - 24, top, left - 24, top - depth * scale, 0.7, grey);
        for (const yy of [top, top - depth * scale])
          line(left - 29, yy, left - 19, yy, 0.7, grey);
        const label = dimension(depth);
        page.drawText(label, {
          x: left - 32,
          y: 399 - regular.widthOfTextAtSize(label, 11) / 2,
          size: 11,
          font: regular,
          rotate: degrees(90),
          color: ink,
        });
      }
    } else text("No floor outline or walls on this level.", 300, 400, 14);
    line(36, 83, 1188, 83, 1.5, ink);
    text("PRELIMINARY", 36, 49, 11, true);
    text(
      "For coordination only. Verify dimensions against the source drawings before construction.",
      151,
      49,
      11,
      false,
      grey,
    );
    text(new Date().toISOString().slice(0, 10), 1120, 49, 11);
  }
  return doc.save();
}
