import { createRoot, type Root } from "react-dom/client";
import { Page } from "./page.tsx";

// While you develop, a change to this file finds the root that it has made before.
let root: Root | undefined = import.meta.hot.data.root;
if (!root) {
  root = createRoot(document.getElementById("root")!);
  import.meta.hot.data.root = root;
}
root.render(<Page />);
