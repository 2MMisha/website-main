/** Text with its phone numbers kept in one piece, also inside Hebrew. */
export function PhoneText({ text }: { text: string }) {
  return (
    <>
      {text.split(/(\+?\d[\d-]{7,}\d)/).map((part, i) => (i % 2 ? <bdi dir="ltr" style={{ whiteSpace: 'nowrap' }}>{part}</bdi> : part))}
    </>
  );
}
