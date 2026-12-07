#!/usr/bin/env node
const { server, config } = require("./server/app");

let attempts = 0;
const maxAttempts = 20;

function listen() {
	server.listen({ host: config.listen.ip, port: config.listen.port });
}

server.on("listening", () => {
	// eslint-disable-next-line no-console
	console.log(`SSHnake service listening on ${config.listen.ip}:${config.listen.port}`);

	const loopback = ["127.0.0.1", "::1", "localhost"].includes(config.listen.ip);
	if (!loopback) {
		const auth = (config.server && config.server.auth) || {};
		if (!auth.username || !auth.password) {
			console.warn(
				"WARNING: SSHnake is reachable from the network without gateway authentication. Set AUTH_USER and AUTH_PASSWORD."
			);
		}
		if (!Array.isArray(config.ssh.allowedSubnets) || config.ssh.allowedSubnets.length === 0) {
			console.warn(
				"WARNING: no ssh.allowedSubnets configured, so any reachable SSH host can be used through this gateway."
			);
		}
		if (!(config.server && config.server.cookieSecure)) {
			console.warn("WARNING: cookies are not marked Secure. Serve SSHnake over HTTPS and set COOKIE_SECURE=true.");
		}
	}
});

server.on("error", (err) => {
	if (err.code === "EADDRINUSE" && attempts < maxAttempts) {
		attempts += 1;
		config.listen.port += 1;
		console.warn(`SSHnake address in use, retrying on port ${config.listen.port}`);
		setTimeout(listen, 250);
		return;
	}
	// eslint-disable-next-line no-console
	console.error(`SSHnake server error: ${err.code || err.message}`);
	process.exit(1);
});

listen();
