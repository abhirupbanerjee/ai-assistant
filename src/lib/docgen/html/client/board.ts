import { readBoard } from '../../../diagram-gen/board';

// Runs only inside the offline HTML viewer. Never write changes back to
// the stored artifact, and keep the last good drawing if rendering fails.
function installBoard(
  parse: typeof readBoard,
  viewer: HTMLElement,
  source: HTMLPreElement,
  update: (code: string) => Promise<void>,
) {
  const original = source.textContent || '';
  const initial = parse(original);
  if (!initial || initial.length < 2) return;
  type Board = NonNullable<ReturnType<typeof readBoard>>;
  let board: Board = initial;
  const editor = document.createElement('details');
  editor.className = 'board-editor';
  const summary = document.createElement('summary');
  summary.textContent = 'Move cards';
  const note = document.createElement('p');
  note.textContent = 'Drag a card or choose its status. Changes last until you reload this page.';
  const grid = document.createElement('div');
  grid.className = 'board-columns';
  const reset = document.createElement('button');
  reset.type = 'button';
  reset.textContent = 'Reset board';
  const status = document.createElement('span');
  status.setAttribute('role', 'status');
  editor.append(summary, note, grid, reset, status);
  viewer.append(editor);
  let drag: [number, number] | undefined;
  async function commit(next: Board, code: string, message: string, focus?: [number, number]) {
    if (reset.disabled) return;
    reset.disabled = true;
    grid.inert = true;
    status.textContent = 'Updating…';
    try {
      await update(code);
      source.textContent = code;
      board = next;
      status.textContent = message;
    } catch {
      status.textContent = 'Could not apply the move. The board is unchanged.';
    } finally {
      grid.inert = false;
      reset.disabled = false;
      render();
      if (focus) grid.children[focus[0]]?.querySelectorAll('select')[focus[1]]?.focus();
      else reset.focus();
    }
  }
  function move(from: number, index: number, to: number) {
    if (from === to || !board[from]?.cards[index] || !board[to]) return;
    const next = board.map((c) => ({ ...c, cards: c.cards.slice() }));
    const [card] = next[from].cards.splice(index, 1);
    next[to].cards.push(card);
    const code = ['kanban', ...next.flatMap((c) => [c.raw, ...c.cards.map((t) => t.raw)])].join('\n');
    void commit(next, code, card.title + ' moved to ' + next[to].title, [to, next[to].cards.length - 1]);
  }
  reset.onclick = () => commit(initial, original, 'Original board restored.');
  function render() {
    grid.replaceChildren();
    board.forEach((column, i) => {
      const group = document.createElement('section');
      const heading = document.createElement('strong');
      heading.textContent = column.title;
      group.append(heading);
      group.ondragover = (e) => {
        if (drag) e.preventDefault();
      };
      group.ondrop = (e) => {
        if (!drag) return;
        e.preventDefault();
        move(drag[0], drag[1], i);
        drag = undefined;
      };
      column.cards.forEach((card, j) => {
        const item = document.createElement('div');
        item.draggable = true;
        item.ondragstart = (e) => {
          drag = [i, j];
          e.dataTransfer?.setData('text/plain', card.title);
        };
        item.ondragend = () => {
          drag = undefined;
        };
        item.textContent = card.title;
        const detail = document.createElement('small');
        detail.textContent = card.detail;
        const select = document.createElement('select');
        select.setAttribute('aria-label', 'Status for ' + card.title);
        board.forEach((c, k) => select.add(new Option(c.title, String(k), false, k === i)));
        select.onchange = () => move(i, j, select.selectedIndex);
        item.append(detail, select);
        group.append(item);
      });
      grid.append(group);
    });
  }
  render();
}

export function boardScript() {
  return (
    '((__name)=>(...args)=>(' + installBoard.toString() + ')(' + readBoard.toString() + ',...args))((f)=>f)'
  );
}
