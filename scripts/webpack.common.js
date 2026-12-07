/* eslint-disable import/no-extraneous-dependencies */
const path = require("path");
const TerserPlugin = require("terser-webpack-plugin");

module.exports = {
	mode: "production",
	context: path.resolve(__dirname, ".."),
	entry: {
		sshnake: "./client/src/index.js",
	},
	output: {
		filename: "[name].bundle.js",
		path: path.resolve(__dirname, "../client/public"),
	},
	resolve: {
		extensions: [".js", ".json"],
	},
	optimization: {
		minimize: true,
		minimizer: [
			new TerserPlugin({
				terserOptions: {
					compress: {
						// "unsafe" rewrites can change behaviour; keep the output
						// reliable rather than marginally smaller.
						unsafe: false,
					},
					mangle: true,
					keep_fnames: true,
					keep_classnames: true,
				},
			}),
		],
	},
	performance: {
		hints: false,
	},
	devtool: false,
};
