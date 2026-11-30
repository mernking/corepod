import { i as __toESM } from "../_runtime.mjs";
import { K as require_react, b as require_jsx_runtime } from "../_libs/@tanstack/react-router+[...].mjs";
//#region node_modules/.nitro/vite/services/ssr/assets/routes-B-cycQVu.js
var import_react = /* @__PURE__ */ __toESM(require_react());
var import_jsx_runtime = require_jsx_runtime();
var started = false;
function Home() {
	(0, import_react.useEffect)(() => {
		if (started) return;
		started = true;
		const open = async () => {
			const load = new Function("src", "return import(src)");
			await load("/studio/audio.js");
			await (await load("/studio/booth.js")).default();
		};
		open().catch((err) => {
			const el = document.getElementById("booth-status");
			if (el) el.textContent = "Could not open the studio.";
			console.error(err);
		});
	}, []);
	return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("main", {
		className: "studio-shell",
		children: [/* @__PURE__ */ (0, import_jsx_runtime.jsx)("canvas", {
			id: "booth_canvas",
			"aria-label": "Booth studio"
		}), /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", {
			id: "booth-loading",
			className: "loading",
			children: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", {
				className: "loading-copy",
				children: [
					/* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", {
						className: "eyebrow",
						children: "Local studio"
					}),
					/* @__PURE__ */ (0, import_jsx_runtime.jsx)("h1", { children: "Booth" }),
					/* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", {
						className: "lede",
						children: "Opening the room. Streams and separate tracks live here."
					}),
					/* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", {
						id: "booth-status",
						className: "status"
					})
				]
			})
		})]
	});
}
//#endregion
export { Home as component };
