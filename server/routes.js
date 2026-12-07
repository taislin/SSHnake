/* eslint-disable no-console */
// ssh.js
const validator = require("validator");
const path = require("path");

const publicPath = path.join(__dirname, "..", "client", "public");
const clientFile = path.join(publicPath, "client.html");
const config = require("./config");

// RFC 1123 hostname (single labels such as "localhost" are allowed).
const HOSTNAME_RE =
	/^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)(?:\.(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?))*$/;
const TERM_RE = /^[a-zA-Z0-9._-]{1,32}$/;
const COLOR_RE = /^(?:[a-zA-Z]{3,32}|#[0-9a-fA-F]{3,8}|(?:rgb|rgba|hsl|hsla)\(\s*[0-9.,%\s]+\))$/;
const FONT_RE = /^[a-zA-Z0-9 ,.'"-]{1,100}$/;

function asString(value, maxLength) {
	if (typeof value !== "string") return null;
	if (value.length === 0 || value.length > maxLength) return null;
	return value;
}

function sanitizeText(value, maxLength) {
	if (typeof value !== "string") return null;
	const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, maxLength);
	return cleaned.length > 0 ? cleaned : null;
}

function normalizeHost(value) {
	const host = asString(value, 253);
	if (!host) return null;
	const trimmed = host.trim();
	if (!trimmed) return null;
	if (validator.isIP(trimmed)) return trimmed;
	if (HOSTNAME_RE.test(trimmed)) return trimmed;
	return null;
}

function sanitizeColor(value) {
	if (typeof value !== "string") return null;
	const color = value.trim();
	return COLOR_RE.test(color) ? color : null;
}

function sanitizeFontFamily(value) {
	if (typeof value !== "string") return null;
	const font = value.trim();
	return FONT_RE.test(font) ? font : null;
}

function parseIntInRange(value, min, max, fallback) {
	if (typeof value === "number" && Number.isInteger(value) && value >= min && value <= max) return value;
	if (typeof value === "string" && validator.isInt(value, { min, max })) return Number(value);
	return fallback;
}

function parseNumberInRange(value, min, max, fallback) {
	if (typeof value === "number" && Number.isFinite(value) && value >= min && value <= max) return value;
	if (typeof value === "string" && validator.isNumeric(value)) {
		const number = Number(value);
		if (Number.isFinite(number) && number >= min && number <= max) return number;
	}
	return fallback;
}

function parseBoolean(value, fallback) {
	if (typeof value === "boolean") return value;
	if (typeof value === "string" && validator.isBoolean(value)) return value.toLowerCase() === "true";
	return fallback;
}

exports.connect = function connect(req, res, next) {
	const body = req.method === "POST" && req.body && typeof req.body === "object" ? req.body : {};
	const query = req.query && typeof req.query === "object" ? req.query : {};
	const providedUsername = asString(body.username, 128);
	const providedPassword = asString(body.userpassword, 4096);
	const hasCredentials = providedUsername !== null && providedPassword !== null;

	// Reuse credentials already stored in the session when the request does not
	// carry new ones (for example a GET to /host/:host).
	const username = hasCredentials
		? providedUsername
		: typeof req.session.username === "string"
			? req.session.username
			: null;
	const userpassword = hasCredentials
		? providedPassword
		: typeof req.session.userpassword === "string"
			? req.session.userpassword
			: null;

	// Host: route parameter wins, then POST body, then query string, then config.
	const host =
		normalizeHost(req.params && req.params.host) ||
		normalizeHost(body.host) ||
		normalizeHost(query.host) ||
		normalizeHost(config.ssh.host);

	const sshterm =
		(asString(body.sshterm, 32) && TERM_RE.test(body.sshterm) && body.sshterm) ||
		(asString(query.sshterm, 32) && TERM_RE.test(query.sshterm) && query.sshterm) ||
		config.ssh.term;

	const header =
		sanitizeText(body.header, 200) ||
		sanitizeText(query.header, 200) ||
		sanitizeText(config.header.text, 200);

	const headerBackground =
		sanitizeColor(body.headerBackground) ||
		sanitizeColor(query.headerBackground) ||
		sanitizeColor(config.header.background) ||
		"green";

	const terminal = {
		cursorBlink: parseBoolean(body.cursorBlink ?? query.cursorBlink, config.terminal.cursorBlink),
		scrollback: parseIntInRange(body.scrollback ?? query.scrollback, 1, 200000, config.terminal.scrollback),
		tabStopWidth: parseIntInRange(body.tabStopWidth ?? query.tabStopWidth, 1, 100, config.terminal.tabStopWidth),
		bellStyle:
			["sound", "none"].indexOf(body.bellStyle ?? query.bellStyle) > -1
				? body.bellStyle ?? query.bellStyle
				: config.terminal.bellStyle,
	};

	const fontSize = parseNumberInRange(body.fontSize ?? query.fontSize, 1, 100, null);
	const fontFamily = sanitizeFontFamily(body.fontFamily ?? query.fontFamily);
	const letterSpacing = parseNumberInRange(body.letterSpacing ?? query.letterSpacing, -10, 10, null);
	const lineHeight = parseNumberInRange(body.lineHeight ?? query.lineHeight, 0.5, 5, null);
	if (fontSize !== null) terminal.fontSize = fontSize;
	if (fontFamily !== null) terminal.fontFamily = fontFamily;
	if (letterSpacing !== null) terminal.letterSpacing = letterSpacing;
	if (lineHeight !== null) terminal.lineHeight = lineHeight;

	const port = parseIntInRange(body.port ?? query.port, 1, 65535, config.ssh.port);
	const readyTimeout = parseIntInRange(
		body.readyTimeout ?? query.readyTimeout,
		1,
		300000,
		config.ssh.readyTimeout
	);

	// "mrhsession" is a webssh2 compatibility header. Keep it strictly
	// alphanumeric so it cannot be used to smuggle content into the UI.
	const mrhsession =
		asString(req.headers && req.headers.mrhsession, 64) &&
		validator.isAlphanumeric(req.headers.mrhsession)
			? req.headers.mrhsession
			: "none";

	const sshConfig = {
		host,
		port,
		localAddress: typeof config.ssh.localAddress === "string" ? config.ssh.localAddress : undefined,
		localPort: parseIntInRange(config.ssh.localPort, 1, 65535, undefined),
		header: {
			name: header,
			background: headerBackground,
		},
		algorithms: config.algorithms,
		keepaliveInterval: config.ssh.keepaliveInterval,
		keepaliveCountMax: config.ssh.keepaliveCountMax,
		allowedSubnets: Array.isArray(config.ssh.allowedSubnets)
			? config.ssh.allowedSubnets.filter((subnet) => typeof subnet === "string")
			: [],
		term: sshterm,
		terminal,
		mrhsession,
		serverlog: {
			client: config.serverlog.client || false,
			server: config.serverlog.server || false,
		},
		readyTimeout,
	};

	// Preserve the Basic-auth marker across session regeneration.
	const authenticated = req.session.authenticated === true;

	const commit = () => {
		req.session.authenticated = authenticated;
		req.session.username = username;
		req.session.userpassword = userpassword;
		req.session.ssh = sshConfig;
		req.session.save((err) => {
			if (err) return next(err);
			res.set("Cache-Control", "no-store");
			return res.sendFile(clientFile);
		});
	};

	if (hasCredentials) {
		// Regenerate the session ID on login to prevent session fixation.
		req.session.regenerate((err) => {
			if (err) return next(err);
			return commit();
		});
	} else {
		commit();
	}
};

exports.notfound = function notfound(_req, res) {
	res.status(404).send("Sorry, can't find that!");
};

// Express only treats a middleware as an error handler when it declares four
// arguments, so _next must stay in the signature.
exports.handleErrors = function handleErrors(err, _req, res, _next) {
	console.error(err && err.stack ? err.stack : err);
	if (res.headersSent) return;
	res.status(500).send("Something broke!");
};
