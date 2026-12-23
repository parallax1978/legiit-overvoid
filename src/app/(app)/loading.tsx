export default function Loading() {
  return (
    <div className="page" role="status" aria-label="Loading">
      <div className="skeleton" style={{ height: 38, width: 260 }} />
      <div className="skeleton" style={{ height: 130 }} />
      <div className="skeleton" style={{ height: 320 }} />
    </div>
  );
}
