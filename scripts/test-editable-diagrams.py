"""Impress save/reopen checks for the synthetic files from test-editable-diagrams.cjs."""
import subprocess
import sys
import time
import uuid
from pathlib import Path

import uno
from com.sun.star.beans import PropertyValue
from com.sun.star.awt import Point


def props(**kw):
    return tuple(PropertyValue(k, 0, v, 0) for k, v in kw.items())


def items(container):
    return [container.getByIndex(i) for i in range(container.Count)]


def groups(page):
    return [g for g in items(page) if g.ShapeType.endswith('.GroupShape')]


def text(obj):
    return getattr(obj, 'String', '').replace('\n', ' ')


def label(page, value):
    return next(x for x in items(page) + [x for g in groups(page) for x in items(g)]
                if text(x) == value)


def rename(page, value, replacement):
    cursor = label(page, value).createTextCursor()
    cursor.gotoStart(False)
    cursor.gotoEnd(True)
    cursor.String = replacement


def connections(page):
    wires = [o for o in items(page) if o.ShapeType.endswith('.ConnectorShape')]
    result = {(w.StartShape.Name, w.EndShape.Name): (w.StartPosition.Y, w.EndPosition.Y)
              for w in wires}
    assert len(result) == len(wires), 'Duplicate connections'
    return result


def verify(desktop, root, name):
    def load(file):
        return desktop.loadComponentFromURL(
            (root / file).as_uri(), '_blank', 0,
            props(Hidden=True, ReadOnly=False, MacroExecutionMode=0, UpdateDocMode=0))

    sample = name == 'sample'
    delta = 520 if sample else 240  # UNO units are hundredths of a millimetre.
    expected = {('Step 1', 'Step 2'), ('Step 2', 'Step 3'), ('Step 3', 'Step 4')}
    if not sample:
        expected.add(('Step 2', 'Step 1'))
    output = name + '-edit'
    doc = load(name + '.pptx')
    page = doc.DrawPages.getByIndex(1 if sample else 0)
    if sample:
        first = doc.DrawPages.getByIndex(0)
        assert len(groups(first)) == 4
        rename(first, 'Feb 2027', '15 Feb 2027')
        rename(first, 'Run a pilot', 'Pilot launch')
        rename(page, 'Triage', 'Prioritize')
    else:
        rename(page, 'Review request', 'Check\nform')
        rename(page, 'Manager', 'Team lead')
        rename(page, 'Revise', 'Redo')
    assert len(groups(page)) == 4
    before = connections(page)
    assert before.keys() == expected
    step = next(g for g in groups(page) if g.Name == 'Step 2')
    old = step.Position
    step.Position = Point(old.X, old.Y + delta)
    doc.storeToURL((root / (output + '.pptx')).as_uri(),
                   props(FilterName='Impress MS PowerPoint 2007 XML', Overwrite=True))
    # Release UNO shape proxies before closing the document.
    first = page = step = None
    time.sleep(0.35)  # Give the asynchronous UNO bridge time to drop references.
    doc.close(True)
    doc = load(output + '.pptx')
    page = doc.DrawPages.getByIndex(1 if sample else 0)
    if sample:
        first = doc.DrawPages.getByIndex(0)
        assert len(groups(first)) == 4
        label(first, '15 Feb 2027')
        label(first, 'Pilot launch')
        label(page, 'Prioritize')
    else:
        for value in ('Check form', 'Team lead', 'Redo', 'Approved'):
            label(page, value)
    assert len(groups(page)) == 4
    step = next(g for g in groups(page) if g.Name == 'Step 2')
    assert abs(step.Position.Y - old.Y - delta) < 20
    after = connections(page)
    assert after.keys() == expected
    for pair, positions in after.items():
        for i, owner in enumerate(pair):
            if owner == 'Step 2':
                assert abs(positions[i] - before[pair][i] - delta) < 20, (pair, before, after)
    doc.storeToURL((root / (output + '.pdf')).as_uri(),
                   props(FilterName='impress_pdf_Export', Overwrite=True))
    first = page = step = None
    time.sleep(0.35)  # Give the asynchronous UNO bridge time to drop references.
    doc.close(True)
    print(name, 'verified edits after reopen', len(after), 'attached connectors', flush=True)


def check_mermaid(desktop, root, name):
    def load(file):
        return desktop.loadComponentFromURL(
            (root / file).as_uri(), '_blank', 0,
            props(Hidden=True, ReadOnly=False, MacroExecutionMode=0, UpdateDocMode=0))

    def chart(page):
        return next(o.Model for o in items(page) if o.ShapeType.endswith('OLE2Shape'))

    workflows = name == 'workflows'
    changes = [(0, 'User request', 'New request', 13),
               (1, 'Display error and terminate', 'Report error', 10)] if workflows else [
               (0, 'Start', 'Begin', 5), (11, 'Jan 2024', 'Jan 2025', 0),
               (19, 'Submit request', 'File request', 4), (20, 'Check budget', 'Set budget', 0)]
    if name == 'native':
        changes = [(0, 'Submit form', 'Send form', 4), (1, 'VPN access', 'VPN review', 0)]
    doc = load(name + '.pptx')
    def check_routes(page):
        floor = next(o for o in items(page) if o.Name == 'Lane 1 header')
        y = floor.Position.Y + floor.Size.Height
        for wire in items(page):
            if wire.ShapeType.endswith('.ConnectorShape'):
                assert wire.BoundRect.Y >= y - 10, (wire.Name, wire.BoundRect.Y, y)

    def picture(page):
        return next((o for o in items(page) if o.ShapeType.endswith('GraphicObjectShape')), None)

    before = {}
    moves = {}
    if name == 'diagrams':
        # Connector endpoints alone missed an elbow crossing the heading
        # after a save with no user edits. Exercise that round trip first.
        check_routes(doc.DrawPages[19])
        control = name + '-resave.pptx'
        doc.storeToURL((root / control).as_uri(), props(FilterName='Impress MS PowerPoint 2007 XML', Overwrite=True))
        # Let pending shape proxies drain before closing the no-edit copy,
        # just as for the edited copy below. Immediate reload can crash Impress.
        time.sleep(.35)
        doc.close(True)
        doc = load(control)
        check_routes(doc.DrawPages[19])
        time.sleep(.35)
        doc.close(True)
        doc = load(name + '.pptx')
        for index in range(doc.DrawPages.Count):
            image = picture(doc.DrawPages[index])
            if image is not None:
                moves[index] = image.Position.Y + 35
                image.Position = Point(image.Position.X, moves[index])
                image = None
        assert len(moves) == 16
    if name == 'native':
        card = label(doc.DrawPages[1], 'Project folder')
        dest_x = label(doc.DrawPages[1], 'Help desk login').Position.X
        assert card.Position.X < dest_x
        card.Position = Point(dest_x, card.Position.Y)
        card = None
    for i, old, new, count in changes:
        page = doc.DrawPages[i]
        attached = connections(page)
        assert len(attached) == count
        rename(page, old, new)
        if count:
            step = next(g for g in groups(page) if g.Name == 'Step 1')
            y = step.Position.Y
            before[i] = (attached, y)
            step.Position = Point(step.Position.X, y + 90)
    if name == 'diagrams':
        model = chart(doc.DrawPages[9])
        values = [list(row) for row in model.Data.Data]
        values[0][0] += 1
        model.Data.Data = tuple(tuple(row) for row in values)
        model = None
    dest = name + '-edit.pptx'
    doc.storeToURL((root / dest).as_uri(), props(FilterName='Impress MS PowerPoint 2007 XML', Overwrite=True))
    page = step = None
    time.sleep(.35)
    doc.close(True)
    doc = load(dest)
    if name == 'diagrams':
        check_routes(doc.DrawPages[19])
        for index, y in moves.items():
            assert abs(picture(doc.DrawPages[index]).Position.Y - y) < 5
        print('Verified 16 graphic moves and swimlane clearance after both saves', flush=True)
    if name == 'native':
        assert abs(label(doc.DrawPages[1], 'Project folder').Position.X - dest_x) < 5
        print('Project folder moved from Queued to Complete', flush=True)
    for i, old, new, count in changes:
        page = doc.DrawPages[i]
        assert label(page, new) is not None
        if count:
            previous, y = before[i]
            after = connections(page)
            # Impress can return the reopened page before it has rebound the
            # connector targets. Wait for the actual pairs, still fail on any change.
            deadline = time.monotonic() + 5
            while previous.keys() != after.keys() and time.monotonic() < deadline:
                time.sleep(.2)
                after = connections(page)
            assert previous.keys() == after.keys(), previous.keys() ^ after.keys()
            step = next(g for g in groups(page) if g.Name == 'Step 1')
            assert abs(step.Position.Y - y - 90) < 20
            for pair in after:
                if pair[0] == 'Step 1':
                    assert abs(after[pair][0] - previous[pair][0] - 90) < 25
        print(name, 'reopened slide', i + 1, new, count, 'attached connectors', flush=True)
    if name == 'diagrams':
        assert chart(doc.DrawPages[9]).Data.Data[0][0] == values[0][0]
        print('Editable chart data round trip passed', flush=True)
    page = step = None
    time.sleep(.35)
    doc.close(True)



def run(root):
    pipe = 'edit' + uuid.uuid4().hex
    process = subprocess.Popen([
        'libreoffice', '-env:UserInstallation=' + (root / pipe).as_uri(), '--headless',
        '--norestore', '--nodefault', '--nofirststartwizard',
        '--accept=pipe,name=' + pipe + ';urp;StarOffice.ComponentContext'])
    desktop = None
    try:
        local = uno.getComponentContext()
        resolver = local.ServiceManager.createInstanceWithContext(
            'com.sun.star.bridge.UnoUrlResolver', local)
        for _ in range(100):
            try:
                ctx = resolver.resolve('uno:pipe,name=' + pipe + ';urp;StarOffice.ComponentContext')
                break
            except Exception:
                time.sleep(.15)
        else:
            raise RuntimeError('Impress failed to open')
        desktop = ctx.ServiceManager.createInstanceWithContext('com.sun.star.frame.Desktop', ctx)
        if '--mermaid' in sys.argv:
            for name in ('workflows', 'diagrams', 'native'):
                check_mermaid(desktop, root, name)
            return
        for name in ('sample', 'swimlane', 'graph'):
            verify(desktop, root, name)
    finally:
        if desktop:
            for doc in desktop.Components:
                doc.close(True)
            desktop.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.terminate()


if __name__ == '__main__':
    run(Path(sys.argv[1]).resolve())
