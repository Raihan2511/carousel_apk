// Which page of a pager is showing. Decorative: the pages carry their own labels.

export function Dots({ count, current }: { count: number; current: number }) {
  return (
    <div className="page-dots" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <span key={i} className={i === current ? "page-dot active" : "page-dot"} />
      ))}
    </div>
  );
}
