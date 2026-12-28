"use client";

import { LiquidMetal } from "@paper-design/shaders-react";

export default function LiquidMetalMark({ size }: { size: number }) {
  return <LiquidMetal width={size} height={size} image="/brand/mark.svg" colorBack="#00000000" colorTint="#ff8a3d" repetition={3} softness={0.2} shiftRed={0.25} shiftBlue={0.2} distortion={0.1} contour={0.5} angle={70} speed={0.7} scale={0.85} maxPixelCount={360_000} suspendWhenProcessingImage={false} />;
}
