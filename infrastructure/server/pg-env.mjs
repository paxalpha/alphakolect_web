// A database address as the variables PostgreSQL's own programs read, so that the password is in no program's
// arguments, where anyone on the machine could read it.
export function libpqEnvironment(address) {
  let url;
  try {
    url = new URL(address);
  } catch {
    // The value is not repeated: it holds a password.
    throw new Error('the database address is not a database address');
  }
  const given = {
    PGHOST: url.hostname,
    PGPORT: url.port || '5432',
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: url.pathname.slice(1),
    PGSSLMODE: url.searchParams.get('sslmode') ?? undefined,
    PGSSLROOTCERT: url.searchParams.get('sslrootcert') ?? undefined,
  };
  return Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined && value !== ''));
}
