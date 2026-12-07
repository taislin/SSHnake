# SSHnake

A web-based SSH client based on [webssh2](https://github.com/billchurch/webssh2), using xterm.js, Socket.IO, ssh2, and Express.

SSHnake is a **gateway**: the browser sends the target host and credentials to this server, and the server opens the SSH connection on the user's behalf. That makes deployment hardening important — see [Security](#security).

## Requirements

- Node.js 18 or newer
- npm

## Quick start

```sh
npm ci
npm start
```

The server listens on `http://127.0.0.1:2222` by default. Open that URL and enter the SSH server, username, and password.

To rebuild the browser bundle after changing `client/src`:

```sh
npm run build
```

## Configuration

Defaults live in [`server/config.js`](server/config.js). The most useful settings can be overridden with environment variables:

| Variable         | Default     | Description                                                                 |
| ---------------- | ----------- | --------------------------------------------------------------------------- |
| `LISTEN`         | `127.0.0.1` | Bind address. Use `0.0.0.0` only when the service must be reachable remotely. |
| `PORT`           | `2222`      | Listen port.                                                                |
| `SESSION_SECRET` | random      | Secret used to sign session cookies. Set this to keep sessions across restarts. |
| `AUTH_USER`      | –           | Enables HTTP Basic authentication for the gateway when set with `AUTH_PASSWORD`. |
| `AUTH_PASSWORD`  | –           | Password for the gateway's HTTP Basic authentication.                        |
| `COOKIE_SECURE`  | `false`     | Set to `true` when serving over HTTPS.                                       |
| `TRUST_PROXY`    | `false`     | Set to `true` behind a reverse proxy (Render, nginx, etc.).                  |
| `ALLOWED_SUBNETS` | empty      | Comma-separated CIDRs the gateway may connect to, e.g. `10.0.0.0/8,192.168.0.0/16`. |

Other options (target host, terminal preferences, `ssh.allowedSubnets`, SSH algorithms) are configured in `server/config.js`.

### Render

A [`render.yaml`](render.yaml) Blueprint is included. When creating the Blueprint, enter `AUTH_USER` and `AUTH_PASSWORD`; Render generates `SESSION_SECRET` and terminates TLS in front of the app.

## Security

SSHnake is not an authentication-free toy: anyone who can reach the web UI can use it to open SSH connections. Before exposing it beyond localhost:

1. **Put authentication in front of it.** Set `AUTH_USER` and `AUTH_PASSWORD`, or place it behind an authenticating reverse proxy. Never run it as an open proxy on the public internet.
2. **Serve it over HTTPS.** Use a reverse proxy with TLS, set `TRUST_PROXY=true` and `COOKIE_SECURE=true`. The SSH password passes through the server and must not travel over plain HTTP.
3. **Restrict target hosts.** Set `ssh.allowedSubnets` to the CIDR ranges the gateway may connect to. An empty list permits any reachable host.
4. **Keep the default loopback bind** unless remote access is required.

Implemented protections include:

- Session regeneration on login (session-fixation prevention), `HttpOnly` + `SameSite=Strict` cookies, and optional `Secure` cookies.
- Origin checks for state-changing HTTP requests and Socket.IO connections (CSRF and cross-site WebSocket hijacking prevention).
- Hostname resolution pinned to the checked IP, preventing DNS-rebinding bypasses of `ssh.allowedSubnets`.
- Strict input validation for hosts, ports, terminal options, and header values; no credential or terminal data is rendered as HTML.
- Security headers (CSP, `X-Frame-Options`, `nosniff`, restrictive `Referrer-Policy`).
- Weak SSH algorithms (SHA-1 key exchange, CBC ciphers, SHA-1 HMAC) removed from the defaults.

Known limitation: SSH host-key verification is not enabled by default (ssh2 accepts the server key). On untrusted networks this leaves connections open to man-in-the-middle attacks. For sensitive hosts, set an [`ssh.hostVerifier`](https://github.com/mscdex/ssh2#client-methods) callback in `server/config.js` to pin the expected host key, or deploy only on a trusted network.

## License

AGPL-3.0. See [LICENSE](LICENSE).
