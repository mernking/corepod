import { createFileRoute } from "@tanstack/react-router";
import { useEffect } from "react";

export const Route = createFileRoute("/")({ component: Home });

type WasmStudio = { default: () => Promise<void> };

let started = false;

function Home() {
  useEffect(() => {
    if (started) return;
    started = true;
    const open = async () => {
      // Public studio files are copied as-is. A static import() makes Vite try
      // to bundle them and the route 500s.
      const load = new Function("src", "return import(src)") as (
        src: string,
      ) => Promise<WasmStudio>;
      await load("/studio/audio.js");
      const mod = await load("/studio/booth.js");
      await mod.default();
    };
    void open().catch((err: unknown) => {
      const el = document.getElementById("booth-status");
      if (el) el.textContent = "Could not open the studio.";
      console.error(err);
    });
  }, []);

  return (
    <main className="studio-shell">
      <canvas id="booth_canvas" aria-label="Booth studio" />
      <div id="booth-loading" className="loading">
        <div className="loading-copy">
          <p className="eyebrow">Local studio</p>
          <h1>Booth</h1>
          <p className="lede">Opening the room. Streams and separate tracks live here.</p>
          <p id="booth-status" className="status" />
        </div>
      </div>
    </main>
  );
}