/* eslint no-unused-expressions: ["error", { "allowShortCircuit": true, "allowTernary": true }],
   no-console: ["error", { allow: ["warn", "error", "info"] }] */

// Defaults for a secure deployment. Every value can be overridden here or via
// the environment variables documented in README.md.
const configDefault = {
	listen: {
		// Binding to loopback by default prevents accidentally exposing an
		// unauthenticated SSH gateway to the network. Set LISTEN=0.0.0.0 when
		// you really need remote access, and then configure server.auth and
		// ssh.allowedSubnets.
		ip: "127.0.0.1",
		port: 2222,
	},
	ssh: {
		host: null,
		port: 22,
		term: "xterm-color",
		readyTimeout: 20000,
		keepaliveInterval: 120000,
		keepaliveCountMax: 10,
		// Empty means "any host". When the gateway is reachable by other
		// people, restrict it to the networks you actually need.
		allowedSubnets: [],
		// Optional ssh2 hostVerifier(key) callback for host-key pinning:
		// hostVerifier: (key) => key.toString("hex") === "expected-key-hex"
		hostVerifier: null,
	},
	terminal: {
		cursorBlink: true,
		scrollback: 10000,
		tabStopWidth: 8,
		bellStyle: "sound",
	},
	header: {
		text: null,
		background: "green",
	},
	algorithms: {
		kex: ["ecdh-sha2-nistp256", "ecdh-sha2-nistp384", "ecdh-sha2-nistp521", "diffie-hellman-group-exchange-sha256"],
		cipher: [
			"aes128-ctr",
			"aes192-ctr",
			"aes256-ctr",
			"aes128-gcm",
			"aes128-gcm@openssh.com",
			"aes256-gcm",
			"aes256-gcm@openssh.com",
		],
		hmac: ["hmac-sha2-256", "hmac-sha2-512"],
		compress: ["none", "zlib@openssh.com", "zlib"],
	},
	serverlog: {
		client: false,
		server: false,
	},
	server: {
		// Persistent session secret. If unset, a random secret is generated at
		// boot and sessions are invalidated on every restart.
		sessionSecret: process.env.SESSION_SECRET || null,
		// Set COOKIE_SECURE=true when serving over HTTPS.
		cookieSecure: process.env.COOKIE_SECURE === "true",
		// Set TRUST_PROXY=true when running behind a reverse proxy so the
		// client IP and secure-cookie detection are correct.
		trustProxy: process.env.TRUST_PROXY === "true",
		// Optional HTTP Basic authentication in front of the whole gateway.
		// Strongly recommended whenever the service is not loopback-only.
		auth: {
			username: process.env.AUTH_USER || null,
			password: process.env.AUTH_PASSWORD || null,
		},
		// Extra origins allowed to open the WebSocket / submit forms, for
		// example ["https://ssh.example.com"]. Leave empty to only allow the
		// origin the request was sent to.
		allowedOrigins: [],
	},
};

if (process.env.LISTEN) configDefault.listen.ip = process.env.LISTEN;

if (process.env.ALLOWED_SUBNETS) {
	configDefault.ssh.allowedSubnets = process.env.ALLOWED_SUBNETS.split(",")
		.map((subnet) => subnet.trim())
		.filter(Boolean);
}

if (process.env.PORT) {
	const port = Number(process.env.PORT);
	if (Number.isInteger(port) && port > 0 && port <= 65535) {
		configDefault.listen.port = port;
	} else {
		console.warn(`Ignoring invalid PORT value: ${process.env.PORT}`);
	}
}

module.exports = configDefault;
