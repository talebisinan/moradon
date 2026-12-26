/** How to serve an app. All of it can be sent to another process. */
export interface ServeSettings {
  /** By default the variable `PORT`, or 3000. With 0 the system picks one. */
  readonly port?: number;
  readonly hostname?: string;
  /** Certificates have to be text here, such as from `await Bun.file(path).text()`. */
  readonly tls?: { readonly cert: string; readonly key: string; readonly passphrase?: string };
  /** The longest body of a request, 10 MiB by default. */
  readonly maxBodyBytes?: number;
  /** Also serves the app over shared memory, at this path. */
  readonly shm?: string;
  /**
   * How long a request may take until it is answered, 30 seconds by default. 0 allows any time. The middleware
   * `timeout` changes it for some routes. Events and sockets may go on for as long as they like.
   */
  readonly requestSeconds?: number;
  /**
   * How many proxies are in front of the app, such as 1 for a Caddy on the same server. The address of a client
   * then comes from `X-Forwarded-For`. Don't set it without a proxy, or clients can make up their address.
   */
  readonly proxies?: number;
  /** Whether to log each request over HTTP, which is so by default. */
  readonly logRequests?: boolean;
  /** How long requests that are under way may take once the server stops, 10 seconds by default. */
  readonly stopSeconds?: number;
}

export const DEFAULT_STOP_SECONDS = 10;
