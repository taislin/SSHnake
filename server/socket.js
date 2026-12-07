// private
const SSH = require("ssh2").Client;
const CIDRMatcher = require("cidr-matcher");
const validator = require("validator");
const dnsPromises = require("dns").promises;
const { StringDecoder } = require("string_decoder");
const util = require("util");
const config = require("./config");

function getSession(socket) {
	return socket.request && socket.request.session;
}

function reject(socket, message) {
	try {
		socket.emit("ssherror", message);
	} catch (_err) {
		// socket may already be closed
	}
	try {
		socket.disconnect(true);
	} catch (_err) {
		// ignore
	}
}

/**
 * parse conn errors
 * @param {object} socket Socket object
 * @param {object} err    Error object
 */
function connError(socket, err) {
	const session = getSession(socket) || {};
	let msg = "SSH connection error";
	if (err?.level === "client-authentication") {
		msg = `Authentication failure user=${session.username || "unknown"} from=${socket.handshake.address}`;
	} else if (err?.code === "ENOTFOUND") {
		msg = "Host not found";
	} else if (err?.level === "client-timeout") {
		msg = "Connection timeout";
	} else {
		console.error("SSH error:", util.inspect(err));
	}
	reject(socket, msg);
}

/**
 * Resolve the target hostname to concrete addresses.
 * @param {string} host hostname or IP address
 * @returns {Promise<string[]>}
 */
async function resolveAddresses(host) {
	if (validator.isIP(host)) return [host];
	const results = await dnsPromises.lookup(host, { all: true, verbatim: true });
	return results.map((result) => result.address).filter((address) => validator.isIP(address));
}

/**
 * Pick an address that is permitted by the configured subnets. Resolving once
 * and connecting to the resulting IP prevents DNS-rebinding between the check
 * and the actual SSH connection.
 * @param {string[]} addresses resolved addresses
 * @param {string[]} allowedSubnets configured CIDR ranges
 * @returns {string|null}
 */
function pickAllowedAddress(addresses, allowedSubnets) {
	if (!Array.isArray(allowedSubnets) || allowedSubnets.length === 0) return addresses[0];

	let matcher;
	try {
		matcher = new CIDRMatcher(allowedSubnets);
	} catch (err) {
		console.error("Invalid ssh.allowedSubnets configuration:", err.message);
		return null;
	}

	return (
		addresses.find((address) => {
			try {
				return matcher.contains(address);
			} catch (_err) {
				return false;
			}
		}) || null
	);
}

async function authorize(socket, ssh) {
	if (!ssh || typeof ssh.host !== "string") return null;
	let addresses;
	try {
		addresses = await resolveAddresses(ssh.host);
	} catch (_err) {
		return null;
	}
	if (addresses.length === 0) return null;
	return pickAllowedAddress(addresses, ssh.allowedSubnets);
}

function clampDimension(value, fallback) {
	const number = Number(value);
	if (!Number.isInteger(number) || number < 1 || number > 1000) return fallback;
	return number;
}

// public
module.exports = function appSocket(socket) {
	const session = getSession(socket);

	// if websocket connection arrives without an express session, kill it
	if (!session) {
		reject(socket, "401 UNAUTHORIZED");
		return;
	}

	const auth = (config.server && config.server.auth) || {};
	if (auth.username && auth.password && session.authenticated !== true) {
		reject(socket, "401 UNAUTHORIZED");
		return;
	}

	const ssh = session.ssh;
	if (!ssh || typeof ssh !== "object") {
		reject(socket, "WEBSOCKET ERROR - Refresh the browser and try again");
		return;
	}

	if (!session.username || !(session.userpassword || session.privatekey)) {
		reject(socket, "WEBSOCKET ERROR - Refresh the browser and try again");
		try {
			session.destroy(() => {});
		} catch (_err) {
			// ignore
		}
		return;
	}

	let conn = null;
	let closed = false;

	const cleanup = () => {
		if (closed) return;
		closed = true;
		if (conn) {
			try {
				conn.end();
			} catch (_err) {
				// ignore
			}
		}
		try {
			session.destroy(() => {});
		} catch (_err) {
			// ignore
		}
	};

	async function setupConnection() {
		const address = await authorize(socket, ssh);
		if (!socket.connected || closed) return;
		if (!address) {
			reject(socket, "401 UNAUTHORIZED");
			return;
		}

		conn = new SSH();

		conn.on("banner", (data) => {
			// need to convert to cr/lf for proper formatting
			if (socket.connected) socket.emit("data", data.toString("utf8").replace(/\r?\n/g, "\r\n"));
		});

		conn.on("handshake", () => {
			if (!socket.connected) return;
			socket.emit("setTerminalOpts", ssh.terminal);
			socket.emit("title", `ssh://${ssh.host}`);
			if (ssh.header && ssh.header.background) socket.emit("headerBackground", ssh.header.background);
			if (ssh.header && ssh.header.name) socket.emit("header", ssh.header.name);
			socket.emit("footer", `ssh://${session.username}@${ssh.host}:${ssh.port}`);
		});

		conn.on("ready", () => {
			if (!socket.connected || closed) {
				try {
					conn.end();
				} catch (_err) {
					// ignore
				}
				return;
			}

			socket.emit("status", "SSH CONNECTION ESTABLISHED");
			socket.emit("statusBackground", "green");

			const terminfo = ssh.terminfo || {};
			const cols = clampDimension(terminfo.cols, 80);
			const rows = clampDimension(terminfo.rows, 24);

			conn.shell({ term: ssh.term, cols, rows }, (err, stream) => {
				if (err) {
					connError(socket, err);
					return;
				}

				socket.on("error", () => {
					try {
						conn.end();
					} catch (_err) {
						// ignore
					}
					socket.disconnect(true);
				});

				socket.on("resize", (data) => {
					if (!data || typeof data !== "object") return;
					const width = Number(data.cols);
					const height = Number(data.rows);
					if (!Number.isInteger(width) || !Number.isInteger(height)) return;
					if (width < 1 || width > 1000 || height < 1 || height > 1000) return;
					stream.setWindow(height, width);
				});

				socket.on("data", (data) => {
					if (typeof data === "string" && data.length <= 1e6 && socket.connected) stream.write(data);
				});

				const decoder = new StringDecoder("utf8");
				stream.on("data", (data) => {
					const text = decoder.write(data);
					if (text && socket.connected) socket.emit("data", text);
				});

				stream.on("close", (code) => {
					const tail = decoder.end();
					if (tail && socket.connected) socket.emit("data", tail);
					if (code !== 0 && typeof code !== "undefined") socket.disconnect(true);
					try {
						conn.end();
					} catch (_err) {
						// ignore
					}
				});

				stream.stderr.on("data", (data) => {
					console.error(`STDERR: ${data.toString("utf8").slice(0, 2048)}`);
				});
			});
		});

		conn.on("end", () => {
			if (socket.connected) socket.disconnect(true);
		});
		conn.on("close", () => {
			if (socket.connected) socket.disconnect(true);
		});
		conn.on("error", (err) => connError(socket, err));

		conn.on("keyboard-interactive", (_name, _instructions, _instructionsLang, _prompts, finish) => {
			finish([typeof session.userpassword === "string" ? session.userpassword : ""]);
		});

		const connectionOptions = {
			host: address,
			port: Number(ssh.port) || 22,
			username: session.username,
			password: session.userpassword || undefined,
			tryKeyboard: true,
			readyTimeout: Number(ssh.readyTimeout) || 20000,
			keepaliveInterval: Number(ssh.keepaliveInterval) || 0,
			keepaliveCountMax: Number(ssh.keepaliveCountMax) || 10,
			algorithms: ssh.algorithms,
			term: ssh.term,
		};
		if (typeof ssh.localAddress === "string" && ssh.localAddress.length > 0) {
			connectionOptions.localAddress = ssh.localAddress;
		}
		if (Number.isInteger(ssh.localPort)) connectionOptions.localPort = ssh.localPort;
		if (typeof config.ssh.hostVerifier === "function") {
			connectionOptions.hostVerifier = config.ssh.hostVerifier;
		}

		conn.connect(connectionOptions);
	}

	socket.once("disconnect", cleanup);

	setupConnection().catch((err) => {
		console.error("SSH setup error:", util.inspect(err));
		if (socket.connected) reject(socket, "SSH connection error");
	});
};
