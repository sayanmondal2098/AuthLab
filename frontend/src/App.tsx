export function App() {
  return (
    <main className="min-h-screen bg-slate-950 px-6 py-16 text-slate-100">
      <div className="mx-auto max-w-3xl">
        <p className="text-sm font-semibold uppercase tracking-widest text-cyan-300">
          AuthLab
        </p>
        <h1 className="mt-4 text-4xl font-bold tracking-tight sm:text-5xl">
          Identity infrastructure, in progress.
        </h1>
        <p className="mt-6 max-w-2xl text-lg leading-8 text-slate-300">
          This is an early foundation for a multi-tenant identity and access
          management project.
        </p>
        <section
          aria-labelledby="status-heading"
          className="mt-10 rounded-xl border border-amber-400/40 bg-amber-400/10 p-6"
        >
          <h2 id="status-heading" className="text-lg font-semibold text-amber-200">
            Interactive authentication is not implemented
          </h2>
          <p className="mt-2 text-slate-200">
            The administrative API requires an operator session. This page
            does not sign users in. Do not use this application to protect data or services.
          </p>
        </section>
      </div>
    </main>
  );
}
