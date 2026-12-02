/** Which day the business's week starts on. Values are ISO weekdays: 1 = Monday … 7 = Sunday. */
const DAYS: [number, string][] = [
  [7, 'Sunday'],
  [1, 'Monday'],
  [2, 'Tuesday'],
  [3, 'Wednesday'],
  [4, 'Thursday'],
  [5, 'Friday'],
  [6, 'Saturday'],
];

export function WeekStartSelect({ id, value, onChange }: { id: string; value: number; onChange: (day: number) => void }) {
  return (
    <select id={id} value={value} onChange={(e) => onChange(Number(e.target.value))} style={{ width: '100%' }}>
      {DAYS.map(([d, name]) => (
        <option key={d} value={d}>{name}</option>
      ))}
    </select>
  );
}
