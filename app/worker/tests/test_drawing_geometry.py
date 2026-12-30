from types import SimpleNamespace

from drawing_geometry import dimension_marks, drawing_geometry


def text(s, vertical=False):
    for i, char in enumerate(s):
        x, y = (55, 97-i*5) if vertical else (30+i*5, 70)
        yield dict(x0=x, x1=x+(8 if vertical else 5), top=y,
                   bottom=y+(5 if vertical else 8), text=char,
                   matrix=(0, 1, -1, 0, x, y) if vertical else (1, 0, 0, 1, x, y))


def test_rotated_dimension_over_room_number():
    chars = list(text('18\' - 8"', True)) + list(text('221'))
    marks = dimension_marks(chars, 200, 200)
    assert len(marks) == 1
    assert marks[0]['axis'] == 1
    assert marks[0]['inches'] == 224
    assert marks[0]['region'][0] == .275


def test_dimension_marks_reject_ambiguous_fraction_and_bad_inches():
    assert not dimension_marks(list(text('10\' - 12"')), 200, 200)
    assert not dimension_marks(list(text('10\' - 41/2"')), 200, 200)
    assert not dimension_marks(list(text('4,682 sf')), 200, 200)


def test_segments_are_bounded_and_skip_unstroked_paths():
    line = {'stroke':True,'pts':[(25,35),(170,35)],'linewidth':1.5}
    page = SimpleNamespace(chars=list(text('5\' - 0"')),rects=[],curves=[],
        lines=[line, line, {**line,'stroke':False,'pts':[(20,5),(20,80)]},
               {**line,'pts':[(-2,53),(170,53)]}, {**line,'path':[('c',)],'pts':[(7,1),(7,55)]}])
    assert drawing_geometry(page,200,200)['runs'] == [(0,35,25,170,1.5)]


def test_vector_only_dimensions_need_both_opposed_tips_and_connected_shaft():
    from drawing_geometry import arrow_dimensions
    tips = [{'fill':True,'pts':[(10,10),(16,9),(16,11),(10,10)]},
            {'fill':True,'pts':[(110,10),(104,9),(104,11),(110,10)]}]
    shaft = [(0,10,16,104,.54)]
    assert arrow_dimensions(tips,shaft,200,200) == [(0,10,10,110)]
    assert not arrow_dimensions(tips[:1],shaft,200,200)
    assert not arrow_dimensions(tips,[(0,10,16,100,.54)],200,200)
    assert not arrow_dimensions(tips+tips,shaft,200,200)


def test_fractional_inches_and_diagonal_ticks():
    chars = list(text("10' - 11 1/4\""))
    assert dimension_marks(chars, 200, 200)[0]['inches'] == 131.25
    assert dimension_marks(list(text("7' - 0 1/2\"", True)), 200, 200)[0]['inches'] == 84.5
    for fraction in ('1/0', '2/2', '1/3', '3/12'):
        assert not dimension_marks(list(text(f"7' - 0 {fraction}\"")), 200, 200)
    lines = [dict(stroke=True, linewidth=.24, pts=[(20,90),(120,90)])]
    for x in (26,114):
        for d in (-4,4):
            lines.append(dict(stroke=True,linewidth=1.2,pts=[(x,90),(x+d,90+d)]))
    page = SimpleNamespace(chars=chars,rects=[],curves=[],lines=lines)
    assert drawing_geometry(page,200,200)['ticks']==[(0,90,26,114)]
    lines.pop()
    assert not drawing_geometry(page,200,200)['ticks']


def test_dimension_chain_requires_a_unique_pair_of_matching_extensions():
    def chain(xs):
        lines = [dict(stroke=True, linewidth=.24, pts=[(20,90),(120,90)])]
        for x in xs:
            for d in (-4,4):
                lines.append(dict(stroke=True,linewidth=1.2,pts=[(x,90),(x+d,90+d)]))
        page = SimpleNamespace(chars=list(text("5' - 0\"")),rects=[],curves=[],lines=lines)
        return drawing_geometry(page,200,200)['chainTicks']
    assert chain([26, 60, 114]) == [(0,90,26,114)]
    assert not chain([26, 60, 116])
    assert not chain([24, 26, 114, 116])


def test_room_numbers_require_closed_boxes():
    from drawing_geometry import boxed_tags
    sides = [((25,68),(50,68)), ((25,80),(50,80)), ((25,68),(25,80)), ((50,68),(50,80))]
    page = SimpleNamespace(chars=list(text('108')), lines=[dict(pts=p,stroke=True) for p in sides])
    assert boxed_tags(page, 200, 200) == [dict(text='108', x=37.5, y=74)]
    page.chars = list(text('1-8'))
    assert not boxed_tags(page, 200, 200)
    page.chars = list(text('108'))
    page.lines.pop()
    assert not boxed_tags(page, 200, 200)


def test_skylight_words_are_positioned_in_the_displayed_crop():
    from drawing_geometry import skylight_tags
    def word(text, top=25):
        return dict(text=text, x0=20, top=top, x1=40, bottom=top+10)
    words = [word('sk.h'), word('SK-12'), word('SK8'), word('SK.A', -3),
             word('SKY'), word('2/SK.A'), word('SK.B', 98)]
    page = SimpleNamespace(chars=[], extract_words=lambda: words)
    assert skylight_tags(page, 200, 100) == [
        dict(text=tag, region=[.1, .25, .2, .35]) for tag in ['SK.H','SK-12','SK8']
    ]
    page.chars = [None] * 60001
    assert not skylight_tags(page, 200, 100)


def test_roof_drain_needs_concentric_rings_and_drainage_context():
    from math import cos, sin, pi
    from drawing_geometry import roof_marks

    def circle(d):
        return dict(x0=50-d/2, top=40-d/2, x1=50+d/2, bottom=40+d/2,
                    width=d, height=d, stroke=True, fill=False,
                    pts=[(50+d/2*cos(i*pi/4), 40+d/2*sin(i*pi/4)) for i in range(9)])

    page = SimpleNamespace(chars=[], lines=[], curves=[circle(5), circle(14), circle(16)])
    assert not roof_marks(page, 100, 100, 'DOWNSPOUT', [])
    page.lines = [dict(pts=[(50,40), (50+x,40+y)], width=30, height=30)
                  for x in (-30,30) for y in (-30,30)]
    assert not roof_marks(page, 100, 100, 'ROOF PLAN', [])
    assert roof_marks(page, 100, 100, '4" DOWNSPOUT', []) == [
        dict(kind='drain', region=[.42, .32, .58, .48])]
    page.curves.pop()
    assert not roof_marks(page, 100, 100, '4" DOWNSPOUT', [])


def test_roof_dimensions_match_their_own_axis_and_do_not_infer_chimney_height():
    from drawing_geometry import roof_marks

    def word(text, x, y, horizontal=True):
        return dict(text=text, x0=x, top=y, x1=x+10, bottom=y+10, upright=horizontal)
    words = [word('6"', 10, 10), word('PARAPET', 22, 10), word('CHIMNEY', 30, 40),
             word('GNAHREVO', 60, 60, False), word('OVERHANG', 65, 20),
             word('ROOF', 15, 78), word('DRAIN', 27, 78)]
    page = SimpleNamespace(chars=[], curves=[], lines=[], extract_words=lambda: words)
    dims = [dict(axis=1, inches=20, region=[.45,.61,.55,.68]),
            dict(axis=0, inches=36, region=[.66,.05,.73,.15])]
    def read():
        return roof_marks(page, 100, 100, '6" PARAPET CHIMNEY OVERHANG ROOF DRAIN', dims)
    assert [(m['kind'],m.get('inches')) for m in read()] == [
        ('parapet', 6), ('chimney', None), ('overhang', 20), ('overhang', 36), ('drain-note', None)]
    dims.append(dict(axis=1, inches=60, region=[.65,.61,.7,.68]))
    assert 'inches' not in read()[2]


def test_profile_uses_opposite_grid_labels_and_keeps_elevations_separate():
    from drawing_geometry import roof_profile
    chars = list(text("1369' - 2\""))
    words = [dict(text=name, x0=x-2, x1=x+2, top=y-2, bottom=y+2)
             for name, x, y in [('a', 32, 5), ('A', 32, 195), ('B', 70, 40),
                                ('2', 6, 28), ('2', 180, 28), ('FIREPLACE', 100, 130)]]
    page = SimpleNamespace(chars=chars, extract_words=lambda: words, curves=[
        dict(x0=29, x1=31, top=80, bottom=82, width=2, height=2, fill=True)])
    profile = roof_profile(page, 200, 200, 'ROOF PLAN')
    assert profile['grids'] == [dict(name='A', axis=0, at=32), dict(name='2', axis=1, at=28)]
    assert profile['fireplaces'] == [[.49, .64, .51, .66]]
    assert profile['spots'][0]['inches'] == 1369 * 12 + 2
    assert profile['spots'][0]['anchor'] == [30, 81]
    assert not dimension_marks(chars, 200, 200)
    page.curves.append(dict(page.curves[0]))
    assert 'anchor' not in roof_profile(page, 200, 200, 'ROOF PLAN')['spots'][0]
