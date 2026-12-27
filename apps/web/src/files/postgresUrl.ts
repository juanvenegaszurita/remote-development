export interface PostgresUrl {
  host: string;
  port: number;
  database: string;
  username: string;
  password: string;
}

/**
 * The parts of a connection URL as Coolify shows it (`postgres://user:pass@host:5432/db`).
 * It only reads: the URL is not kept, and the password is not sent anywhere from here.
 */
export function parsePostgresUrl(text: string): PostgresUrl | null {
  const trimmed = text.trim();
  if (!/^postgres(?:ql)?:\/\//i.test(trimmed)) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.hostname === '') return null;
  const port = url.port === '' ? 5432 : Number(url.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const decode = (value: string): string => {
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  };
  return {
    host: url.hostname.replace(/^\[|\]$/g, ''),
    port,
    database: decode(url.pathname.replace(/^\//, '')),
    username: decode(url.username),
    password: decode(url.password),
  };
}
