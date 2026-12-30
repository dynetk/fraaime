"""Bounded PDF-native dimensions and stroked runs in displayed crop coordinates."""
from collections import defaultdict
from math import isfinite
import re

# Keep the space before a fractional numerator. "11 1/4" and "111/4"
# cannot safely be distinguished after dropping all spaces.
_DIM = re.compile(r"""(?<![\d./])([0-9]{1,3})\s*['′]\s*[-–]?\s*([0-9]{1,2})(?:\s+([1-9]\d?)/(2|4|8|16))?\s*["″](?![\d/])""")


def dimension_marks(chars, width, height):
    groups = defaultdict(list)
    for char in chars[:60000]:
        a, b, _, _, _, _ = char.get('matrix', [0]*6)
        if max(abs(a), abs(b)) < .01 or min(abs(a), abs(b)) > .001:
            continue
        axis = int(abs(b) > abs(a))
        sign = 1 if (a > 0 if axis==0 else b < 0) else -1
        x, y = char['x0'], char['top']
        u, v = char['x1'], char['bottom']
        if not (0 <= x <= u <= width and 0 <= y <= v <= height):
            continue
        center = ((x+u)/2, (y+v)/2)
        key = (axis, sign, round(center[1-axis]*2))
        groups[key].append((center[axis]*sign, char['text'], x, y, u, v))
    result = []
    for (axis, _, _), row in groups.items():
        group = []
        for c in sorted(row) + [None]:
            size = max(group[-1][4]-group[-1][2], group[-1][5]-group[-1][3]) if group else 0
            if group and (c is None or c[0]-group[-1][0] > 1.3*size):
                text = ''.join(ch[1] for ch in group)
                if len(text)==len(group):
                    for m in _DIM.finditer(text):
                        feet, inches, num, den = map(int, m.groups('0'))
                        if den:
                            if num >= den:
                                continue
                            inches += num / den
                        if inches >= 12 or feet*12+inches < 6:
                            continue
                        digits = group[m.start():m.end()]
                        region = [min(p[2] for p in digits)/width, min(p[3] for p in digits)/height,
                                  max(p[4] for p in digits)/width, max(p[5] for p in digits)/height]
                        result.append(dict(axis=axis, inches=feet*12+inches,
                                           region=[round(v, 6) for v in region]))
                        if len(result) >= 1500:
                            return result
                group = []
            if c:
                group.append(c)
    return result


def drawing_geometry(page, width, height):
    # A flat segment is stored as axis of travel, perpendicular location,
    # start, end, pen width. Skip Beziers, hatches and filled polygons.
    marks = dimension_marks(page.chars, width, height)
    runs = set()
    # Some CAD exports draw the entire hatch layer before dimension strings.
    # Avoid interpreting a truncated prefix of the sheet as complete geometry.
    if any(len(items) > 200000 for items in (page.lines, page.curves, page.rects)):
        return dict(version=1, marks=[], runs=[], ticks=[], chainTicks=[], boxedTags=[], limited=True)
    ticks = defaultdict(set)
    if marks or page.curves:
        for objects in (page.lines, page.curves, page.rects):
            for obj in objects:
                pen = obj.get('linewidth') or 0
                if not obj.get('stroke') or not .08 <= pen <= 6:
                    continue
                points = obj.get('pts', [])
                if len(points)>128 or any(op[0] in ('c','v','y') for op in obj.get('path',[])):
                    continue
                for (x,y),(u,v) in zip(points,points[1:]):
                    if not (0<=x<=width and 0<=u<=width and 0<=y<=height and 0<=v<=height):
                        continue
                    # A diagonal slash can consist of two strokes meeting at
                    # the dimension line. Require both halves at the same point.
                    if .7 <= pen <= 2 and 3 <= abs(u-x) <= 7 and abs(abs(u-x)-abs(v-y)) <= .2:
                        for a, b, c, d in ((x,y,u,v), (u,v,x,y)):
                            ticks[round(a,2),round(b,2)].add((c>a,d>b))
                    if abs(x-u)<.05 and abs(y-v)>15:
                        run = (1,x,min(y,v),max(y,v),pen)
                    elif abs(y-v)<.05 and abs(x-u)>15:
                        run = (0,y,min(x,u),max(x,u),pen)
                    else:
                        continue
                    if all(isfinite(q) for q in run):
                        runs.add(tuple(round(q,3) for q in run))
                    if len(runs)>12000:
                        return dict(version=1, marks=[], runs=[], ticks=[], chainTicks=[], boxedTags=[], limited=True)
    # Only trim overshoots on fine lines with a unique slash at each end.
    # Retain the original runs for wall and arrow detection.
    centers = {(x,y) for (x,y), signs in ticks.items()
               if len(signs)==2 and all((not a,not b) in signs for a,b in signs)}
    by_axis = defaultdict(list)
    for x,y in centers:
        by_axis[0,y].append(x)
        by_axis[1,x].append(y)
    spans, chains = set(), set()
    for k, at, lo, hi, pen in runs:
        ts = by_axis.get((k,round(at,2)), ())
        if pen > .5 or not 2 <= len(ts) <= 100:
            continue
        tips = sorted(t for t in ts if lo-.05 <= t <= hi+.05)
        if len(tips)==2 and tips[0]-lo <= 8 and hi-tips[1] <= 8:
            spans.add((k,at,*tips))
        elif len(tips)>2:
            # Additional ticks can lie inside an extension at the end of a
            # chain. Keep only the single pair with matching overshoots.
            pairs=[(a,b) for a in tips if 2<=a-lo<=8 for b in tips
                   if a<b and 2<=hi-b<=8 and abs(a-lo-(hi-b))<=.15]
            if len(pairs)==1:
                chains.add((k,at,*pairs[0]))
    return dict(version=1, marks=marks, runs=sorted(runs), boxedTags=boxed_tags(page,width,height),
                chainTicks=sorted(chains) if len(chains)<=1500 else [],
                ticks=sorted(spans) if len(spans)<=1500 else [],
                arrows=arrow_dimensions(page.curves, runs, width, height))


def arrow_dimensions(curves, runs, width, height):
    """Opposed filled triangular arrowheads joined by one fine dimension line."""
    bases = defaultdict(list)
    for c in curves[:100000]:
        pts = c.get('pts', [])
        if not c.get('fill') or not 3 <= len(pts) <= 6:
            continue
        tri = list(dict.fromkeys(tuple(p) for p in pts))
        if len(tri) != 3 or not all(0 <= x <= width and 0 <= y <= height for x,y in tri):
            continue
        for k in (0, 1):
            for i, tip in enumerate(tri):
                a,b = tri[i-1],tri[i-2]
                depth = tip[k]-a[k]
                span = abs(a[1-k]-b[1-k])
                if (abs(a[k]-b[k]) > .05 or not 2 <= abs(depth) <= 12 or
                        not 0.15 <= span/abs(depth) <= .65 or
                        abs((a[1-k]+b[1-k])/2-tip[1-k]) > .12):
                    continue
                bases[k,round(tip[1-k],2),round(a[k],2),depth>0].append(tip[k])
    arrows = []
    for k,at,lo,hi,pen in runs:
        if pen > .6:
            continue
        start = bases.get((k,round(at,2),round(lo,2),False), [])
        end = bases.get((k,round(at,2),round(hi,2),True), [])
        if len(start)==len(end)==1 and abs((lo-start[0])-(end[0]-hi))<.15:
            arrows.append((k,at,round(start[0],3),round(end[0],3)))
    return sorted(arrows) if len(arrows)<=1500 else []


def boxed_tags(page, width, height):
    """Return numeric labels in four-sided boxes. Never read dimensions as room IDs."""
    if len(page.chars) > 60000 or len(page.lines) > 60000:
        return []
    horizontal, vertical = defaultdict(set), set()
    for line in page.lines:
        pts = line.get("pts", [])
        if not line.get("stroke") or len(pts) != 2:
            continue
        (x, y), (u, v) = [(round(a, 2), round(b, 2)) for a, b in pts]
        if y == v and 9 <= abs(u-x) <= 80:
            horizontal[min(x,u),max(x,u)].add(y)
        elif x == u and 5 <= abs(v-y) <= 36:
            vertical.add((x,min(y,v),max(y,v)))
    if not vertical:
        return []
    cells = defaultdict(list)
    for ch in page.chars:
        x, y = (ch['x0']+ch['x1'])/2, (ch['top']+ch['bottom'])/2
        cells[int(x//40),int(y//40)].append((x,y,ch['text']))
    tags = []
    for (a,b), ys in horizontal.items():
        if len(ys) > 32:
            continue
        for top in sorted(ys):
            for bottom in sorted(ys):
                if not (0 <= a < b <= width and 0 <= top < bottom <= height
                        and (a,top,bottom) in vertical and (b,top,bottom) in vertical):
                    continue
                points = [ch for i in range(int(a//40), int(b//40)+1)
                          for j in range(int(top//40), int(bottom//40)+1)
                          for ch in cells.get((i,j), ()) if a<ch[0]<b and top<ch[1]<bottom]
                text = ''.join(p[2] for p in sorted(points)).strip()
                if re.fullmatch(r'[0-9]{2,4}[a-zA-Z]?', text):
                    tags.append(dict(text=text, x=(a+b)/2, y=(top+bottom)/2))
                    if len(tags)>500:
                        return []
    return tags

def skylight_tags(page, width, height):
    """Only native tag text inside the same displayed crop as the preview."""
    if len(page.chars) > 60000:
        return []
    tags = []
    for word in page.extract_words():
        tag = word["text"].upper()
        if not re.fullmatch(r"SK(?:[.-][A-Z0-9]{1,12}|[0-9]{1,6}[A-Z]?)", tag):
            continue
        left, top, right, bottom = (word[k] for k in ("x0", "top", "x1", "bottom"))
        if 0 <= left < right <= width and 0 <= top < bottom <= height:
            tags.append(dict(text=tag, region=[left/width, top/height, right/width, bottom/height]))
            if len(tags) > 500:
                return []
    return tags
