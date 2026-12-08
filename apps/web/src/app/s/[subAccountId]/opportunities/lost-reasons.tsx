/** Suggestions for "Why was it lost?": the account's past lost reasons, most used first (docs/CONTACTS.md "Lost reasons"). */
export function LostReasonList({ id, reasons }: { id: string; reasons: string[] }) {
  if (!reasons.length) return null;
  return (
    <datalist id={id}>
      {reasons.map((r) => (
        <option key={r} value={r} />
      ))}
    </datalist>
  );
}
