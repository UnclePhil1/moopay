import React from "react";
import { continueRender, delayRender, staticFile } from "remotion";
import { loadFont as loadInter } from "@remotion/google-fonts/Inter";
import { loadFont as loadMono } from "@remotion/google-fonts/JetBrainsMono";
import { loadFont as loadSerif } from "@remotion/google-fonts/InstrumentSerif";

export const C = { bg: "#07090D", panel: "#0B0E14", emerald: "#10B981", purple: "#8B5CF6", crimson: "#EF4444", gold: "#F59E0B", cream: "#F4EFE6", text: "#F5F7FA", dim: "#8A94A6" };
export const SPRING = { mass: 0.8, stiffness: 220, damping: 22 };

const inter = loadInter("normal", { weights: ["500", "700"], subsets: ["latin"] });
const mono = loadMono("normal", { weights: ["500", "700"], subsets: ["latin"] });
const serif = loadSerif("italic", { weights: ["400"], subsets: ["latin"] });
export const FONT = { brand: "Xmind, Inter, sans-serif", ui: `${inter.fontFamily}, sans-serif`, mono: `${mono.fontFamily}, monospace`, serif: `${serif.fontFamily}, serif` };

let started = false;
export function useBrandFonts() {
  const [h] = React.useState(() => (started ? null : delayRender("fonts")));
  React.useEffect(() => {
    if (h === null) return;
    started = true;
    Promise.all([
      new FontFace("Xmind", `url(${staticFile("fonts/Xmind-400.ttf")})`, { weight: "400" }).load(),
      new FontFace("Xmind", `url(${staticFile("fonts/Xmind-800.ttf")})`, { weight: "800" }).load(),
    ]).then((fs) => { fs.forEach((x) => document.fonts.add(x)); continueRender(h); }).catch(() => continueRender(h));
  }, [h]);
}
