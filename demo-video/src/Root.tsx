import React from "react";
import { AbsoluteFill, Audio, Composition, Sequence, staticFile, useCurrentFrame, interpolate } from "remotion";
import { C } from "./theme";
import { useBrandFonts } from "./theme";
import { DUR, FPS, SEG, TOTAL_FRAMES, f } from "./timing";
import { Scene1, Scene2 } from "./scenes1";
import { Scene3 } from "./scenes2";
import { Scene4 } from "./scenes3";
import { Scene5, Scene6 } from "./scenes4";

const Film: React.FC = () => {
  useBrandFonts();
  const frame = useCurrentFrame();
  const fadeOut = interpolate(frame, [TOTAL_FRAMES - 60, TOTAL_FRAMES - 8], [1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  const scenes: [keyof typeof SEG, React.FC, number][] = [["v1", Scene1, DUR.v1], ["v2", Scene2, DUR.v2], ["v3", Scene3, DUR.v3], ["v4", Scene4, DUR.v4], ["v5", Scene5, DUR.v5], ["v6", Scene6, DUR.v6 + 2.4]];
  return (
    <AbsoluteFill style={{ background: C.bg, opacity: fadeOut }}>
      {scenes.map(([k, S, d], i) => {
        // each scene runs until the next narration begins, so the cut never drops to black
        const end = i < 5 ? SEG[scenes[i + 1][0]] : SEG[k] + d;
        return (
          <Sequence key={k} from={f(SEG[k])} durationInFrames={f(end) - f(SEG[k])}>
            <S />
            <Audio src={staticFile(`audio/${k}.mp3`)} volume={1} />
          </Sequence>
        );
      })}
    </AbsoluteFill>
  );
};

export const Root: React.FC = () => <Composition id="MoopitLaunch" component={Film} durationInFrames={TOTAL_FRAMES} fps={FPS} width={1920} height={1080} />;
