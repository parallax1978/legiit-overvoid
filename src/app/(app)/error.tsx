"use client";
export default function Failed({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="page page-narrow">
      <section className="card card-pad" role="alert">
        <h1>This screen could not be read</h1>
        <p>Overvoid keeps working while a screen fails. Try again; if it fails again, open Settings, Diagnostics to see what stopped.</p>
        {error.digest && <p className="muted small">Reference for your developers: {error.digest}</p>}
        <div className="row">
          <button type="button" className="btn btn-primary" onClick={reset}>
            Try again
          </button>
          <a className="btn" href="/settings/diagnostics">
            Open Diagnostics
          </a>
        </div>
      </section>
    </div>
  );
}
