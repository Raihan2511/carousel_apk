import React from "react";
import ReactDOM from "react-dom/client";

import App from "./App";
import { initGeometry } from "./core/geometry";

const root = ReactDOM.createRoot(document.getElementById("root") as HTMLElement);

// Every transform comes from the wasm core, so nothing renders before it loads.
initGeometry()
  .then(() =>
    root.render(
      <React.StrictMode>
        <App />
      </React.StrictMode>,
    ),
  )
  .catch((e: unknown) => {
    root.render(
      <pre style={{ padding: 16, whiteSpace: "pre-wrap", color: "#f2f3f5" }}>
        Could not load the geometry engine: {String(e)}
      </pre>,
    );
  });
