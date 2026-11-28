type Cell = string;
type Row = { what: string; home: Cell; others: Cell[] };

const LABEL: Record<string, string> = { Yes: 'Yes', No: 'No', Partial: 'Partly', TBD: 'Not confirmed', Preview: 'Preview', Planned: 'Planned', 'Not matched': 'Not matched' };

function Mark({ v }: { v: Cell }) {
  const kind = v === 'Yes' ? 'yes' : v === 'No' || v === 'Not matched' ? 'no' : v === 'Partial' ? 'part' : v === 'TBD' ? 'tbd' : 'soon';
  const glyph = kind === 'yes' ? '✓' : kind === 'no' ? '✕' : kind === 'part' ? '◐' : kind === 'tbd' ? '?' : '…';
  return (
    <span className={`cmp-mark cmp-${kind}`} title={LABEL[v] ?? v}>
      <i aria-hidden>{glyph}</i>
      <span className="cmp-sr">{LABEL[v] ?? v}</span>
    </span>
  );
}

// A comparison table with one mark per cell. The mark's shape differs (check, cross, half, question), and the word is kept for screen readers and the hover title.
export function CompareTable({ columns, rows, fair }: { columns: string[]; rows: Row[]; fair: { what: string; home: Cell; others: Cell[] } }) {
  const all = [...rows, fair];
  return (
    <div className="cmp-wrap">
      <table className="cmp">
        <thead>
          <tr>
            <th>What matters</th>
            <th className="cmp-home">MaiPai Home</th>
            {columns.map((c) => <th key={c}>{c}</th>)}
          </tr>
        </thead>
        <tbody>
          {all.map((r, i) => (
            <tr key={r.what} className={i === all.length - 1 ? 'cmp-fair' : undefined}>
              <td>{r.what}</td>
              <td className="cmp-home"><Mark v={r.home} /></td>
              {r.others.map((o, j) => <td key={j}><Mark v={o} /></td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
