const path = require("path");
const crypto = require("crypto");
const express = require("express");

const config = require("./config");
const serverConfig = config.server || {};

const publicPath = path.join(__dirname, "..", "client", "public");
const loginFile = path.join(publicPath, "login.html");

const app = express();
const server = require("http").Server(app);
const io = require("socket.io")(server, {
	serveClient: false,
	path: "/socket.io",
	maxHttpBufferSize: 1e6,
});

const sessionSecret = serverConfig.sessionSecret || crypto.randomBytes(32).toString("hex");
if (!serverConfig.sessionSecret) {
	console.warn(
		"SSHnake: SESSION_SECRET is not set, using a random secret. Sessions will not survive a restart."
	);
}
if (Boolean(serverConfig.auth?.username) !== Boolean(serverConfig.auth?.password)) {
	console.warn("SSHnake: both AUTH_USER and AUTH_PASSWORD must be set to enable Basic authentication.");
}

const session = require("express-session")({
	secret: sessionSecret,
	name: "sshnake.sid",
	resave: false,
	saveUninitialized: false,
	rolling: true,
	unset: "destroy",
	cookie: {
		httpOnly: true,
		sameSite: "strict",
		secure: Boolean(serverConfig.cookieSecure),
		maxAge: 8 * 60 * 60 * 1000,
	},
});

const appSocket = require("./socket");
const { connect, notfound, handleErrors } = require("./routes");

app.disable("x-powered-by");
if (serverConfig.trustProxy) app.set("trust proxy", 1);

// Security headers. Scripts are same-origin only; the terminal needs inline
// styles for xterm.js, hence style-src 'unsafe-inline'.
function securityHeaders(_req, res, next) {
	res.set({
		"Content-Security-Policy": [
			"default-src 'self'",
			"script-src 'self'",
			"style-src 'self' 'unsafe-inline'",
			"img-src 'self' data:",
			"font-src 'self'",
			"connect-src 'self' ws: wss:",
			"object-src 'none'",
			"base-uri 'none'",
			"form-action 'self'",
			"frame-ancestors 'none'",
		].join("; "),
		"X-Content-Type-Options": "nosniff",
		"X-Frame-Options": "DENY",
		"Referrer-Policy": "no-referrer",
		"Permissions-Policy": "geolocation=(), microphone=(), camera=()",
		"Cross-Origin-Opener-Policy": "same-origin",
		"Cross-Origin-Resource-Policy": "same-origin",
	});
	if (serverConfig.cookieSecure) {
		res.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
	}
	next();
}

function originAllowed(origin, requestHost) {
	// Non-browser clients (curl, ssh, CLI tools) do not send Origin. Browser
	// requests always do, which is what protects against CSRF / cross-site
	// WebSocket hijacking.
	if (typeof origin !== "string" || origin.length === 0) return true;
	if (origin === "null") return false;

	let parsed;
	try {
		parsed = new URL(origin);
	} catch (_err) {
		return false;
	}

	const allowed = Array.isArray(serverConfig.allowedOrigins) ? serverConfig.allowedOrigins : [];
	if (allowed.length > 0) return allowed.includes(origin);

	if (!requestHost) return false;
	const stripDefaultPort = (hostname) => {
		const lower = String(hostname).toLowerCase();
		if (parsed.protocol === "https:" && lower.endsWith(":443")) return lower.slice(0, -4);
		if (parsed.protocol === "http:" && lower.endsWith(":80")) return lower.slice(0, -3);
		return lower;
	};
	return stripDefaultPort(parsed.host) === stripDefaultPort(requestHost);
}

function sameOriginGuard(req, res, next) {
	if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) return next();
	const source = req.get("origin") || req.get("referer");
	if (!source || originAllowed(source, req.get("host"))) return next();
	return res.status(403).send("Forbidden");
}

function safeEqual(a, b) {
	const left = Buffer.from(String(a));
	const right = Buffer.from(String(b));
	if (left.length !== right.length) return false;
	return crypto.timingSafeEqual(left, right);
}

function parseBasicAuth(header) {
	if (typeof header !== "string" || !header.startsWith("Basic ")) return null;
	const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
	const separator = decoded.indexOf(":");
	if (separator < 0) return null;
	return { username: decoded.slice(0, separator), password: decoded.slice(separator + 1) };
}

// Optional gateway authentication, independent from the target SSH server.
function basicAuth(req, res, next) {
	const username = serverConfig.auth?.username;
	const password = serverConfig.auth?.password;
	if (!username || !password) return next();

	const credentials = parseBasicAuth(req.get("authorization"));
	if (credentials && safeEqual(credentials.username, username) && safeEqual(credentials.password, password)) {
		if (req.session.authenticated !== true) req.session.authenticated = true;
		return next();
	}

	res.set("WWW-Authenticate", 'Basic realm="SSHnake", charset="UTF-8"');
	return res.status(401).send("Authentication required");
}

// safe shutdown
let remainingSeconds = 30;
let shutdownMode = false;
let stopping = false;
let shutdownInterval = null;
let connectionCount = 0;

// eslint-disable-next-line consistent-return
function safeShutdownGuard(req, res, next) {
	if (!shutdownMode) return next();
	res.status(503).end("Service unavailable: Server shutting down");
}

app.use(safeShutdownGuard);
app.use(securityHeaders);
app.use(session);
app.use(basicAuth);
app.use(sameOriginGuard);
// extended:false avoids qs prototype-pollution style payloads; the login form
// only ever sends flat fields.
app.use(express.urlencoded({ extended: false, limit: "10kb", parameterLimit: 20 }));

const staticOptions = {
	dotfiles: "ignore",
	etag: true,
	extensions: false,
	index: false,
	maxAge: 0,
	redirect: false,
};
app.use("/", express.static(publicPath, staticOptions));

app.get(["/", "/login"], (_req, res) => {
	res.set("Cache-Control", "no-store");
	res.sendFile(loginFile);
});
app.get("/host", connect);
app.get("/host/:host", connect);
app.post("/host", connect);
app.post("/host/:host", connect);
app.post("/submit", connect);

app.use(notfound);
app.use(handleErrors);

// clean stop
function stopApp(reason) {
	if (stopping) return;
	stopping = true;
	if (reason) console.info(`Stopping: ${reason}`);
	clearInterval(shutdownInterval);
	shutdownInterval = null;
	io.close();
	server.close(() => process.exit(0));
	// Never hang forever waiting for a stuck connection.
	setTimeout(() => process.exit(0), 5000).unref();
}

function countdownTimer() {
	remainingSeconds -= 1;
	if (remainingSeconds <= 0) {
		stopApp("Countdown is over");
	} else {
		io.emit("shutdownCountdownUpdate", remainingSeconds);
	}
}

const signals = ["SIGTERM", "SIGINT"];
signals.forEach((signal) =>
	process.on(signal, () => {
		if (stopping) return;
		if (shutdownMode) {
			stopApp("Safe shutdown aborted, force quitting");
			return;
		}
		shutdownMode = true;
		if (connectionCount <= 0) {
			stopApp("All connections ended");
			return;
		}
		console.error(
			`\r\n${connectionCount} client(s) are still connected.\r\nStarting a ${remainingSeconds} seconds countdown.\r\nPress Ctrl+C again to force quit`
		);
		if (!shutdownInterval) shutdownInterval = setInterval(countdownTimer, 1000);
	})
);

// Share the express session with Socket.IO (works for both polling and pure
// WebSocket transports).
io.engine.use(session);

io.use((socket, next) => {
	const origin = socket.handshake.headers.origin;
	const host = socket.handshake.headers.host;
	if (!origin || originAllowed(origin, host)) return next();
	return next(new Error("Forbidden origin"));
});

io.on("connection", (socket) => {
	connectionCount += 1;

	socket.on("disconnect", () => {
		connectionCount = Math.max(0, connectionCount - 1);
		if (connectionCount <= 0 && shutdownMode) stopApp("All clients disconnected");
	});

	socket.on("geometry", (cols, rows) => {
		const requestSession = socket.request && socket.request.session;
		if (!requestSession || !requestSession.ssh) return;
		const width = Number(cols);
		const height = Number(rows);
		if (!Number.isInteger(width) || !Number.isInteger(height)) return;
		if (width < 1 || width > 1000 || height < 1 || height > 1000) return;
		requestSession.ssh.terminfo = { cols: width, rows: height };
	});
});

io.on("connection", appSocket);

module.exports = { server, config };
