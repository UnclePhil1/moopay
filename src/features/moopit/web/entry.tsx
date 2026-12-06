// Pixi's default shader builder uses new Function, which the page's CSP (no unsafe-eval) forbids; this build does not.
import "pixi.js/unsafe-eval";
import { createRoot } from "react-dom/client";
import MooPitPage from "./MooPitPage";

const el = document.getElementById("moopit-root");
if (el) createRoot(el).render(<MooPitPage />);
